---
name: preflight-pr
description: Runs a repository's local CI gate before each push. Use before git push, force-push, or stack submit in a repository with a preflight profile, or when adding a profile for a new repository.
compatibility: Requires Git, Node.js 22.20 or newer, a POSIX shell, and the tools and local services listed by the repository's profile.
---

# Preflight a push

Before each push, run `node <skill-directory>/scripts/ready.mjs` from the repository you are about to push. Use the directory of this loaded skill, not the repository you are pushing. Run it after the final commit or rebase. If it fails, fix the listed failures, commit any fixes, and run it again before pushing. A no-profile message means this gate has nothing to check; use the repository's normal checks.

Read the diagnostics above each `FAIL` summary. Paths are relative to the repository root. If a tool does not report a location, the gate gives a short error summary; rerun that step's command for full output. Generators can rewrite files. Review and commit their output before rerunning. The gate runs all applicable steps sequentially and exits 1 if any fail. Add `--json` for the same result as structured data.

Some failures come from the machine, not the code: a missing tool or service, no network, or an older Node. Cloud sandboxes hit these often. Claude Code cloud, for example, defaults to Node 22 and keeps Node 24 under `/opt/node24/bin`. Report such a failure as an environment gap, say which step it blocked, and ask before pushing.

The gate compares against the merge base with local `origin/HEAD` and includes committed, staged, unstaged, and untracked paths. It does not fetch. If `origin/HEAD` is missing, fetch and set it with `git remote set-head origin --auto`, or pass `--base <ref>` with the verified default branch ref. Deepen a shallow checkout if it cannot find the merge base.

## Add a profile

Copy [profiles/template.json](profiles/template.json) to `.agents/preflight.json` in the target repository. This file takes precedence over the bundled profile. To keep it personal instead, put it under this skill at `profiles/<origin-host>/<owner>/<repo>.json`. Use lowercase path components and omit `.git`. HTTPS and SSH remotes resolve to the same bundled file. Run only profiles and commands you trust, including changes to a repository-local profile.

- `generators` run when one of their `when` paths matches. The gate uses Git status after the command to report dirty files matching `writes`, including staged and untracked files.
- `checks` run on every invocation unless they declare `when`. Use direct, non-interactive commands that report errors and exit nonzero on failure. Keep caches in ignored paths.
- `rules` require a changed file at `require` when any `when` path matches. Use `message` to say what change is needed.
- `specs` maps changed paths to existing tests. Each `map` entry uses a JavaScript regex in `source` and a replacement in `test`. Include a match for changed test files themselves if they should run too. The gate runs mapped and `always` tests together in one command, without duplicates. Set up dependencies and any local test data before running the gate.

Use `/` in paths. `when` and `writes` use globs; spell out hidden path segments such as `.github` explicitly. Use empty arrays for unused `generators`, `checks`, or `rules`, and omit `specs` when unused. Commands run from the repository root unless they declare a repository-relative `cwd`. Use POSIX shell syntax. Spec paths are passed as separate arguments relative to that command's `cwd`.
