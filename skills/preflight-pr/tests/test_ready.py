import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest


SKILL = Path(__file__).resolve().parent.parent


class PreflightTests(unittest.TestCase):
    def setUp(self):
        parent = SKILL.parents[1] / ".amp/in/orb-backup"
        parent.mkdir(parents=True, exist_ok=True)
        self.scratch = Path(self.enterContext(tempfile.TemporaryDirectory(dir=parent)))
        self.repo = self.scratch / "repo"
        self.repo.mkdir()
        self.script = SKILL / "scripts/ready.mjs"
        self.git("init", "-q", "-b", "trunk")
        self.git("config", "user.email", "preflight@example.test")
        self.git("config", "user.name", "Preflight Test")
        self.git("config", "commit.gpgSign", "false")
        self.write("README.md", "initial\n")
        self.git("add", "README.md")
        self.git("commit", "-qm", "initial")
        self.git("update-ref", "refs/remotes/origin/trunk", "HEAD")
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
        self.git("switch", "-qc", "feature")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def write(self, file, text):
        path = self.repo / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def profile(self, **steps):
        return json.dumps(dict(generators=[], checks=[], rules=[]) | steps)

    def gate(self, *args, cwd=None):
        return subprocess.run(["node", self.script, *args], cwd=cwd or self.repo,
                              capture_output=True, text=True, timeout=10)

    def test_all_failures_and_the_successful_rerun(self):
        output = "out/deep/CASES.md"
        generator = f"printf 'current\\n' > {output}"
        self.git("switch", "-q", "trunk")
        self.write(output, "stale\n")
        self.write("schema-version", "v1\n")
        for spec in ("schema/committed", "staged", "dirty", "with space", "contract", "direct", "absent"):
            self.write(f"test/{spec}.spec.ts", "// fixture\n")
        self.write("src/dirty.ts", "// clean in the index\n")
        self.write("src/absent.ts", "// spec will be deleted\n")
        self.git("add", ".")
        self.git("commit", "-qm", "add the generated file and test fixtures")
        self.git("branch", "-f", "feature", "HEAD")
        self.write("upstream-only.js", "// upstream file\n")
        self.git("add", "upstream-only.js")
        self.git("commit", "-qm", "advance the default branch")
        self.git("update-ref", "refs/remotes/origin/trunk", "HEAD")
        self.git("switch", "-q", "feature")

        self.write("schema/committed.ts", "// committed\n")
        self.git("add", "schema/committed.ts")
        self.git("commit", "-qm", "change the schema")
        self.write("src/staged/index.ts", "// staged\n")
        self.git("add", "src/staged/index.ts")
        self.write("src/dirty.ts", "// unstaged\n")
        self.write("src/with space.tsx", "// untracked\n")
        self.write("src/no-spec.ts", "// no mapped test exists\n")
        self.write("test/direct.spec.ts", "// edited spec\n")
        self.write("src/absent.ts", "// edited source whose spec was deleted\n")
        (self.repo / "test/absent.spec.ts").unlink()
        (self.repo / output).unlink()

        self.write("test/run.mjs", """import { appendFileSync } from 'node:fs'
appendFileSync('../runs', JSON.stringify(process.argv.slice(2)) + '\\n')
""")
        command = (
            "[ -f fixed ] || { printf '%s\\n' '> noisy banner' "
            "'src/staged/index.ts(18,4): error TS2322: wrong type' "
            "'src/dirty.ts:3: missing export' '    at Object.run (/tmp/node_modules/z.js:3:1)' >&2; exit 1; }"
        )
        self.write(".agents/preflight.json", self.profile(
            generators=[dict(name="case-books", command=generator, when=["schema/**"], writes=["out/**/CASES.md"])],
            checks=[dict(name="typecheck", command=command, when=["src/staged/**"]),
                    dict(name="wrong-base", command="exit 99", when=["upstream-only.js"])],
            rules=[dict(name="schema-version", when=["schema/**"], require="schema-version", message="Bump the version.")],
            specs=dict(name="specs", cwd="test", command="node run.mjs", always=["test/contract.spec.ts", "test/direct.spec.ts"], map=[
                dict(source=r"^schema/(.+)\.ts$", test="test/schema/$1.spec.ts"),
                dict(source=r"^src/(.+)/index\.ts$", test="test/$1.spec.ts"),
                dict(source=r"^src/(.+)\.tsx?$", test="test/$1.spec.ts"),
                dict(source=r"^test/.+\.spec\.ts$", test="$&"),
            ]),
        ))

        text = self.gate(cwd=self.repo / "src")
        self.assertEqual(text.returncode, 1, text.stderr)
        self.assertIn(f"{output}: case-books Run {generator} and commit the result.", text.stdout)
        self.assertIn("src/staged/index.ts:18 TS2322 wrong type", text.stdout)
        self.assertIn("src/dirty.ts:3 typecheck missing export", text.stdout)
        self.assertIn("schema-version: schema-version Bump the version.", text.stdout)
        self.assertNotIn("node_modules", text.stdout)
        self.assertNotIn("noisy banner", text.stdout)
        self.assertNotIn("wrong-base", text.stdout)
        self.assertRegex(text.stdout, r"PASS specs \(\d+ ms\)")
        expected_specs = ["contract.spec.ts", "direct.spec.ts", "dirty.spec.ts", "schema/committed.spec.ts",
                          "staged.spec.ts", "with space.spec.ts"]
        self.assertEqual((self.repo / "runs").read_text().splitlines(), [json.dumps(expected_specs, separators=(",", ":"))])

        self.git("add", output)
        report = self.gate("--json")
        self.assertEqual(report.returncode, 1, report.stderr)
        result = json.loads(report.stdout)
        self.assertFalse(result["ok"])
        self.assertEqual([step["name"] for step in result["steps"]], ["case-books", "typecheck", "schema-version", "specs"])
        self.assertEqual([len(step["failures"]) for step in result["steps"]], [1, 2, 1, 0])
        self.assertEqual(result["steps"][0]["failures"][0]["file"], output)
        self.assertEqual(result["steps"][1]["failures"][0],
                         dict(file="src/staged/index.ts", line=18, rule="TS2322", message="wrong type"))

        self.write("fixed", "")
        self.write("schema-version", "v2-feature\n")
        self.git("add", output, "schema-version")
        self.git("commit", "-qm", "accept generated output and bump the version")
        passed = self.gate()
        self.assertEqual(passed.returncode, 0, passed.stdout + passed.stderr)
        self.assertEqual(len(passed.stdout.splitlines()), 4)
        self.assertTrue(all(line.startswith("PASS ") for line in passed.stdout.splitlines()))

    def test_profile_precedence_and_ssh_and_https_lookup(self):
        self.git("remote", "add", "origin", "https://example.test/team/repo.git")
        skipped = self.gate()
        self.assertEqual(skipped.returncode, 0)
        self.assertEqual(skipped.stdout, "No preflight profile for this repository.\n")
        self.assertEqual(json.loads(self.gate("--json").stdout), dict(profile=None, steps=[], ok=True))

        skill = self.scratch / "skill"
        self.script = skill / "scripts/ready.mjs"
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(SKILL / "scripts/ready.mjs", self.script)
        bundled = skill / "profiles/example.test/team/repo.json"
        bundled.parent.mkdir(parents=True)
        bundled.write_text(self.profile(checks=[dict(name="bundled", command="true")]), encoding="utf-8")
        for origin in ("https://example.test/Team/Repo.git", "git@example.test:team/repo.git"):
            with self.subTest(origin=origin):
                self.git("remote", "set-url", "origin", origin)
                report = self.gate()
                self.assertEqual(report.returncode, 0, report.stderr)
                self.assertIn("PASS bundled", report.stdout)
        self.git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
        self.assertEqual(self.gate().returncode, 1)
        self.write(".agents/preflight.json", self.profile(checks=[dict(name="local", command="true")]))
        report = self.gate("--base", "origin/trunk")
        self.assertEqual(report.returncode, 0, report.stderr)
        self.assertIn("PASS local", report.stdout)
        self.assertNotIn("bundled", report.stdout)

    def test_lint_and_spec_reporters_keep_locations(self):
        lint = "printf '%s\\n' " + shlex.join([
            str(self.repo / "src/app.ts"), "  10:2  error  Fix the order  sort-imports",
            "  25:5  error  Fix another import  sort-imports", "✖ 2 problems (2 errors, 0 warnings)",
        ]) + "; exit 1"
        self.write("test/check.spec.ts", "// spec\n")
        self.write("test/fail.sh", "\n".join([
            "printf '%s\\n' " + shlex.join([
                "  1) contract lists tools:", "     AssertionError: expected a different list",
                "      at verify (node_modules/lib/index.js:99:3)", "      at Context.<anonymous> (test/check.spec.ts:7:9)",
                "", "  2) contract lists fields:", "     Error: expected a different field",
                "      at Context.<anonymous> (test/check.spec.ts:12:9)",
            ]), "exit 1",
        ]))
        self.write(".agents/preflight.json", self.profile(
            checks=[dict(name="lint", command=lint)],
            specs=dict(name="specs", command="sh test/fail.sh", always=["test/check.spec.ts"], map=[]),
        ))
        report = self.gate()
        self.assertEqual(report.returncode, 1, report.stderr)
        self.assertIn("src/app.ts:10 sort-imports Fix the order", report.stdout)
        self.assertIn("src/app.ts:25 sort-imports Fix another import", report.stdout)
        self.assertIn("test/check.spec.ts:7 specs contract lists tools: AssertionError: expected a different list", report.stdout)
        self.assertIn("test/check.spec.ts:12 specs contract lists fields: Error: expected a different field", report.stdout)
        self.assertNotIn("node_modules", report.stdout)
        self.assertNotIn("✖", report.stdout)

    def test_compact_dead_code_reports_each_finding_without_status_lines(self):
        findings = [
            "unused-file:src/other.ts",
            "unused-export:src/shared.ts:2:render",
            "unused-re-export-type:src/public.ts:6:State,caveat=incomplete-import-graph",
            "unused-type:src/shared.ts:13:Result",
            "unused-class-member:src/shared.ts:31:Service.lookup",
            "unlisted-binary:package.json:9:oxfmt",
            "unused-dep:@example/legacy",
            "unused-devdep:old-lint",
            "unused-optionaldep:unchecked",
            "unlisted-dep:@example/missing",
            "stale-suppression:src/guard.ts:7:stale suppression: unused-export",
        ]
        status = ["$ fallow dead-code --format compact --quiet", "type-aware:executed=true backend=tsgo"]
        dead_code = (
            "printf '%s\\n' " + shlex.join(findings) + "; printf '%s\\n' "
            + shlex.join(status + ["[X] Exit code 1: gate error-severity-findings failed."]) + " >&2; exit 1"
        )
        self.write(".agents/preflight.json", self.profile(checks=[dict(name="dead-code", command=dead_code)]))

        report = self.gate()
        self.assertEqual(report.returncode, 1, report.stderr)
        *diagnostics, summary = report.stdout.splitlines()
        self.assertEqual(diagnostics, [
            "src/other.ts: unused-file No entry point reaches this file.",
            "src/shared.ts:2 unused-export render",
            "src/public.ts:6 unused-re-export-type State,caveat=incomplete-import-graph",
            "src/shared.ts:13 unused-type Result",
            "src/shared.ts:31 unused-class-member Service.lookup",
            "package.json:9 unlisted-binary oxfmt",
            "unused-dep @example/legacy",
            "unused-devdep old-lint",
            "unused-optionaldep unchecked",
            "unlisted-dep @example/missing",
            "src/guard.ts:7 stale-suppression stale suppression: unused-export",
        ])
        self.assertRegex(summary, r"^FAIL \(11\) dead-code \(\d+ ms\)$")

        report = self.gate("--json")
        self.assertEqual(report.returncode, 1, report.stderr)
        failures = json.loads(report.stdout)["steps"][0]["failures"]
        self.assertEqual(len(failures), 11)
        self.assertEqual(failures[1], dict(file="src/shared.ts", line=2, rule="unused-export", message="render"))
        self.assertEqual(failures[6], dict(file=None, line=None, rule="unused-dep", message="@example/legacy"))

        dead_code = "printf '%s\\n' " + shlex.join(status + ["Error: type-aware backend failed."]) + " >&2; exit 2"
        self.write(".agents/preflight.json", self.profile(checks=[dict(name="dead-code", command=dead_code)]))
        report = self.gate()
        self.assertEqual(report.returncode, 1, report.stderr)
        self.assertEqual(report.stdout.splitlines()[0], "dead-code Error: type-aware backend failed.")


if __name__ == "__main__":
    unittest.main()
