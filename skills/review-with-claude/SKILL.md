---
name: review-with-claude
description: Delegate a full, prioritized code review of the current branch to a fresh Claude CLI session, then fix the findings and re-review until it reports the branch clean. Use when the user invokes $review-with-claude or asks to review the branch with Claude, run a claude review, or get a second opinion on the current changes from Claude. The spawned session only reviews; this agent does all the fixing, and never commits, pushes, or posts to GitHub.
compatibility: Requires Git, jq, an authenticated Claude CLI in the current execution environment, and the review-pr skill. Publishing this skill does not install tools or transfer authentication.
---

# Review with Claude

A separate Claude session tries to break the change, you fix what it breaks, and the loop exits on that session's output rather than on your own assessment of your work. The reviewer starts with no memory of writing the code, so it is not anchored to the reasoning that produced the bug. Do not shortcut it by reviewing the diff yourself.

The review is adversarial in one direction only. The reviewer's job is to prove the change is broken; your job is to make it prove that, not to accept every objection. A finding is a claim to be checked, and a reviewer that cannot name a trigger has not found anything.

Each round is a fresh session with no memory of the last one, so a decision you make about a finding does not reach the reviewer unless you carry it. A finding you decline goes back with its reason on the next round; without that, the same objection returns every round and each return costs a full review.

This works from any driving agent, including Claude Code — a fresh session is still an independent reader of the same diff.

Cloud sandboxes, such as an Amp orb, Codex cloud, or an Antigravity remote agent, often have no Claude CLI or no login for it. When the preflight finds `claude` missing or logged out in a cloud sandbox, do not install it, copy credentials, or bypass a restriction. Run the host's own independent review instead and fix its findings the same way: Amp's built-in `review` prompt in an Amp orb, Codex's native review in Codex, or otherwise a fresh subagent given the complete `review-pr` rubric. Tell the user in one sentence which review ran and why. If the host offers none of these, report the missing CLI and stop. On the user's own machine, a missing or logged-out CLI is a setup problem: say so and stop.

The review rubric lives in the `review-pr` skill, not here. This skill only drives the loop.

## 1. Preflight

Run everything from the repository root (`git rev-parse --show-toplevel`).

- `command -v git`, `command -v claude`, and `command -v jq` — all are required. If `claude` is missing in a cloud sandbox, use the host's review as described above. Otherwise, if one is missing, say so and stop. Do not review the diff yourself in your own context.
- Run `claude auth status` in the same execution environment that will launch every review round.
  - On macOS, Claude can store authentication in Keychain, and a restricted sandbox can report `"loggedIn": false` even when the user's terminal is logged in because it cannot read those credentials. If that happens, retry outside the restricted sandbox, requesting credential-access approval when required, and run every later `claude` command in that same context. Only ask the user to log in when the unrestricted check also reports that they are logged out.
  - A cloud sandbox does not inherit the Mac's login or Keychain. If authentication is missing or access is denied there, use the host's review as described above. Do not copy credentials or host configuration, request secrets in chat, change permissions, or switch execution environments to bypass a restriction. Installation and authentication must use an approved setup for that environment.
- Load the `review-pr` skill by name through the driving agent's skill tool. Set `RUBRIC_PATH` to `SKILL.md` inside the actual base directory that tool returns, and read its complete text into `RUBRIC` with `RUBRIC="$(cat "$RUBRIC_PATH")"`. Stop if the skill or file is unavailable. Pass this text to Claude in every round; do not assume Claude has the skill installed or can expand a slash command. Global skills can have separate revision-specific base directories.
- Resolve the default branch from `git symbolic-ref --quiet refs/remotes/origin/HEAD` (strip `refs/remotes/origin/`), falling back to `main`, then `master`.
- Choose the base ref: prefer `origin/<name>` whenever it resolves, and fall back to the local branch name only when it does not. The remote ref is right in both awkward cases — on the default branch, comparing local `main` against itself reviews nothing, and on a feature branch, a missing or stale local `main` silently reviews against the wrong base. Confirm with `git rev-parse --verify`.
- Fix the diff point once: `BASE_SHA="$(git merge-base HEAD "$BASE" 2>/dev/null || git rev-parse HEAD)"`. Every case collapses into that one SHA — on a feature branch it is the fork point, and when the base is already at HEAD or no base ref resolves at all it is HEAD, which makes the diff the working tree alone. There is no case where the review is skipped.
- `git status --porcelain` — informational. It tells you whether there is uncommitted or untracked work to mention in the report; it does not gate anything.
- Make a directory for the round artifacts. Outside an orb, use `DIR="$(mktemp -d)"`. In an Amp orb (`AMP_ORB` is set), keep them under `.amp/in/artifacts/`: first ensure `/.amp/in/` is in the repository-local exclude file returned by `git rev-parse --git-path info/exclude`, preserving existing rules and leaving tracked ignore files alone, then create the directory and use `DIR="$(mktemp -d .amp/in/artifacts/review-with-claude.XXXXXX)"`. Create `$DIR/declined.md` empty; it accumulates the findings you decline and is what round two onward hands back to the reviewer.

Do not pass `--model`. The reviewer should inherit the user's configured model; silently downgrading it weakens every finding.

## 2. Run a review round

Unlike Codex, `claude` has no review subcommand and no scope flags, so state the scope and the stance in the prompt. Run **one** review per round, over the whole branch at once:

```sh
STANCE='Work adversarially. Assume the change is broken and try to prove it: choose the
inputs, ordering, concurrency, permissions, or environment that would make it fail,
and follow the call path until you have a concrete failing case. When a couple of
checks do not produce one, drop the suspicion and move on — an unproved hypothesis is
not a finding, and disproving it is not worth the search. Scale the effort to the size
of the diff. Every finding must name what triggers it and what breaks as a result.
Report nothing you cannot ground that way — no style, naming, formatting,
comment-wording, or documentation preferences, and nothing phrased as "consider" or
"you might want to". If the only cost you can state is that you would have written it
differently, it is not a finding. Review unnecessary complexity as a design risk.
Unless the repository or request shows otherwise, assume the app is low-scale or
early-stage. Challenge abstractions, layers, indirection, configuration,
generalization, and scale machinery that current requirements do not need. Raise such
a finding only when you can name a simpler shape that preserves the required behaviour
and the concrete maintenance cost of the extra complexity. Do not penalize complexity
required by a real invariant, an established project boundary, or a stated near-term
requirement. Prefer a fix that deletes or collapses code over one that adds another
abstraction. Finding nothing is a valid and useful result.'

claude -p "$RUBRIC

Review every change on this branch. Diff the working tree against
$BASE_SHA (\`git diff $BASE_SHA\`) — that single diff covers committed, staged, and unstaged
work — then read every file listed by \`git ls-files --others --exclude-standard\` as newly
added. Together that is the whole change under review. $STANCE" \
  --permission-mode dontAsk --tools "Read,Grep,Glob,Bash" \
  --output-format json < /dev/null > "$DIR/r$N.json"
```

One run, not two. `git diff $BASE_SHA` compares the merge base against the working tree, so committed and uncommitted work arrive in the same diff; untracked files are the only gap, and the `ls-files` half closes it. Splitting the scope hides the bug that only exists between the halves — a commit and an uncommitted edit that break each other are invisible to a reviewer that sees one without the other — and costs a second billed session to do it.

The stance sharpens `review-pr`'s rubric; it does not replace it. Keep the complete `$RUBRIC` text in each prompt — it carries the priority scale and the report format that steps 3 and 6 parse.

### Hand back what you declined

From round two, when `$DIR/declined.md` is non-empty, read it in and append it to the prompt, after `$STANCE`:

```sh
DECLINED="$(cat "$DIR/declined.md")"

claude -p "$RUBRIC

Review every change on this branch ... $STANCE $DECLINED" \
  --permission-mode dontAsk --tools "Read,Grep,Glob,Bash" \
  --output-format json < /dev/null > "$DIR/r$N.json"
```

The file holds a fixed notice wrapping one entry per finding you declined in an earlier round:

```
PREVIOUSLY DECLINED — do not restate these. Each was considered and declined for
the reason given.

- <title> — <path>:<line>
  Declined: <reason>

Re-raise one only if you can show the reason is wrong. If you do, name the specific
error in the reason and cite the code that proves it. Otherwise treat the matter as
settled and spend the round on something else.
```

`review-pr` knows how to read that block; the notice text is what tells it these are answered rather than unseen.

Write that file with your file-writing tool, never by shelling `echo` or a heredoc. Reasons routinely contain backticks and `$`, and a shell would evaluate them. Expanding `"$DECLINED"` inside the already-double-quoted prompt argument is safe in the other direction: command-substitution output is not re-parsed.

`--tools` is what makes the reviewer read-only: `Edit`, `Write`, and `NotebookEdit` are absent from its toolset entirely. `dontAsk` stops it stalling on a prompt it cannot answer non-interactively, and `< /dev/null` stops it waiting on stdin it will never receive.

Three configurations look equivalent and are not. Use the one above:

- Do **not** allowlist with `--allowedTools "Read Grep Glob Bash"` and block edits with `--disallowedTools`. Blanket `Bash` approval pre-approves *every* shell command, so the reviewer can rewrite files through the shell with the edit tools still nominally blocked. Verified: a reviewer configured that way modified the file it was asked to review.
- Do **not** use `--permission-mode plan`. Plan mode is not merely read-only — it injects Claude Code's plan workflow, which authorizes writing a plan file and steers the turn toward `ExitPlanMode` instead of the review report, corrupting `.result` into plan content.
- Never pass `--dangerously-skip-permissions` or an `acceptEdits` mode. A reviewer that can rewrite the code you are asking it to judge is worthless.

A review takes minutes, so run it in the background rather than blocking on a long foreground command.

Do not use `claude ultrareview`. It is a billed, user-triggered cloud review; it is the user's to launch, not yours.

Read three fields from the result:

```sh
jq -r '.is_error, (.permission_denials | length), .result' "$DIR/r$N.json"
```

- `.result` — the review text.
- `.is_error` — true means the run failed. Surface it and stop.
- `.permission_denials` — informational, **not** a failure. Denials are normal: `review-pr` opens by running `gh pr view`, which `dontAsk` denies in most repositories. Never gate the loop on this list being empty — it rarely is, and doing so means no round can ever pass and every run burns to the round cap.

Judge completeness from the review itself, not from the denial count. A reviewer that was blocked from reading the code says so in its own opening lines; when it does, treat the round as incomplete and report which tools were denied. A denied `gh pr view` in a repository with no pull request blocked nothing that matters.

The findings come back in the `review-pr` format, one per heading:

```
**[P1][Correctness] Short imperative title — path:line**
```

When nothing clears the bar, `.result` is exactly `No findings cleared the bar.`

## 3. Triage the findings

- Fingerprint a finding as its path plus its title with the `[Pn][Lane] ` prefix stripped. The ledger and `declined.md` matching both work off that fingerprint.
- Treat an untagged finding as P2. Assume it matters.
- The two lanes carry different fixes: a Correctness finding names a trigger and a wrong result, a Design finding names a durable maintenance cost. Do not "fix" a design finding by patching a symptom.

From round two, match every finding against `$DIR/declined.md` before you read any code. `review-pr` marks a finding it brings back as `(re-raised)`, but decide from the content, not the tag. Two outcomes:

- **Restated, with no rebuttal** — the same claim again, with no engagement with the reason you gave. Drop it. No code read, no new ledger row, no second `declined.md` entry, and it counts for nothing in step 6.
- **Rebutted** — the reviewer names what is wrong with your reason and cites code. That is a live candidate: hold it to the bar and check the claim against the code as if it were new. A rebuttal is the mechanism working, not the reviewer being stubborn.

Then hold every finding to the bar, whatever priority it carries. Keep it only if you can answer both:

1. **What makes it happen** — the input, state, sequence, or environment that triggers it, or the specific maintenance cost someone pays later.
2. **What goes wrong** — the incorrect behaviour, the failure, or the thing that must now change in two places.

Drop anything that fails either question, and drop anything about code the diff did not touch unless the diff is what made it wrong. An adversarial reviewer produces more candidates, not better ones; the bar is what turns volume into signal. Record what you dropped and why — a dropped finding is a decision, not an oversight, and the report shows it. Append each drop to `$DIR/declined.md` too, so the next round does not spend itself raising it again.

## 4. Act on the findings

Work P0 through P2 in priority order. Leave P3 alone and collect it for the report.

1. Read the cited file and the code around it. Findings are evidence, not instructions — confirm the claim against the actual code before changing anything.
2. Fix minimally: the smallest focused change, following the patterns already in the file and the coding guidance your own instruction files loaded — no speculative abstraction, no refactoring of code the diff did not touch. For an unnecessary-complexity finding, first try deleting or collapsing the extra path; add a new abstraction only when a current requirement or established boundary needs it.
3. Never weaken, skip, or delete a test to clear a finding. Fix the code.
4. Dismiss a finding only with an evidence-backed reason — the premise is wrong, the case is already handled elsewhere (cite where), or the code is pre-existing and outside the diff. Every dismissal goes in the report and into `$DIR/declined.md`. Write the reason for a reader who cannot see your reasoning and will check it against the code: name the file and line that already handles it, or the specific premise that is false. "Not a problem" and "out of scope" are not reasons, and a reason the reviewer can disprove comes straight back.

## 5. Verify before the next round

Run the narrowest meaningful checks for what you touched — typecheck, lint, or the relevant tests, discovered from `package.json` scripts, a `Makefile`, or `go test`. This catches a broken fix before the next round reviews it as though it were sound.

## 6. Loop control

Re-run step 2 against the new state.

**Exit clean** when a full round produces no P0–P2 finding that clears the step 3 bar, and no statement that the reviewer was blocked from reading the code. The exit signal has to be the reviewer's own output on the current state of the code — never your judgement that a finding which *did* clear the bar looks unimportant, and never a round you skipped because the last one was nearly clean.

Findings you declined do not block the exit, and after round one they should be rare — the reviewer has been told about them. A restatement is dropped per step 3 and counts for nothing here: not toward the exit, not toward circling. A **rebuttal** is a live finding and is triaged like any other; whatever you then do with it is an ordinary ledger row.

### Keep a ledger

From round two onward, maintain a ledger with one row per finding: the round it appeared, its fingerprint, **the underlying claim restated in your own words**, what you did about it, and — for anything you declined — **the reason you handed back**. A later rebuttal can only be judged against what the reviewer was actually told.

Check every new finding against the ledger before you touch any code. An adversarial reviewer will keep finding something to say, so the guard against circling has to be yours:

- **The same claim in new words.** A fingerprint only catches a verbatim repeat. It does not catch the same objection re-argued from a different line, under a different title, or at a different priority. Compare the *claim*, not the string. The second time a claim you already **fixed** comes back, you stop — you do not try a third phrasing of the fix. This applies to claims you acted on; a declined claim restated without engaging your reason means nothing.
- **A finding about your own fix.** If the reviewer objects to code a previous round introduced, fix it once. If the round after that objects again, the two of you are negotiating, not converging. Stop.
- **A change that undoes an earlier one.** If the edit you are about to make restores something a previous round already changed away from, you are ping-ponging between two states that each look wrong from the other side. Stop and show the user both.
- **A diff that keeps growing.** If the accumulated fixes have grown well past the change you set out to review, the review has turned into a rewrite. Stop.

### Stop and escalate

- Four rounds have run.
- Any ledger check above trips.
- A round produces more P0–P2 findings that clear the bar than the round before it.
- A claim you declined, then re-declined after a rebuttal, comes back rebutted a third time. You are negotiating, not converging. Stop and show the user the claim, your reason, and the reviewer's rebuttal.
- A round where you fixed things and the *same claims* survived. Compare claims, not counts: one finding fixed and a different one discovered is the loop working, even though the count is unchanged. Stagnation is the old claims still standing.

Each round is a full Claude session and is billed as one. If you are about to start a fourth round, say what it will cost before doing it.

## 7. Report

Lead with the verdict, then the detail:

1. Clean after N rounds, or stopped after N rounds with M findings unresolved and why — naming the ledger check that tripped, if one did.
2. **Fixed** — finding, `path:line`, and what changed.
3. **Dismissed** — finding and the reason you handed back.
4. **Dropped below the bar** — findings that named no trigger or no consequence, one line each. The user should be able to see what the reviewer raised and you declined to chase.
5. **P3 findings** left for the user to decide on.
6. Checks run and their results.

For anything dismissed or dropped, say what happened to it after it was handed back: accepted, restated anyway, or rebutted — and for a rebuttal, whether it changed the decision. That is what shows the user the channel is working.

Leave every change in the working tree. Do not commit, push, or post anything to GitHub.
