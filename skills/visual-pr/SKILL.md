---
name: visual-pr
description: Creates or updates a concise pull request description with useful structural views. Use only when the user explicitly invokes visual-pr by name.
disable-model-invocation: true
compatibility: Requires Git and GitHub CLI authentication for the target repository. Optional hosted media needs an available attachment service; no HumanLayer hooks are assumed.
---

# Describe a Pull Request

Create or update the pull request for the current task with a concise description that helps a reviewer understand why the change exists and the shape of the implementation.

Use this skill only when explicitly invoked by name. Agents that ignore `disable-model-invocation`, such as Amp, must follow this rule themselves. Loading the skill does not itself authorize commits, pushes, or remote PR changes. Prepare a local draft and ask for any authorization the current request does not provide.

Resolve bundled `references/` paths relative to the base directory your agent reports when this skill loads, not the working directory or a placeholder variable.

## Workflow

1. Read `references/pr_description_template.md` from this skill's base directory. Read the applicable repository and user guidance for PR descriptions; that guidance takes precedence over the template.

2. Identify or create the pull request:
   - Check that `git` and `gh` are installed and `gh auth status` succeeds in the current execution environment. A cloud sandbox does not inherit the Mac's authentication. Report missing prerequisites rather than copying credentials or bypassing permissions.
   - Check `gh api graphql -f query='{viewer{login}}'`. `gh pr view` and `gh pr edit` use GraphQL, and some cloud sandboxes block it: Claude Code cloud's GitHub proxy answers it with a 403. If the check fails, or the environment cannot push, write the description as a local draft. Give its full text in the final reply so the user can paste it, and say which GitHub step they still need to do.
   - Check the current branch for a PR with `gh pr view --json url,number,title,state,baseRefName,headRefName,body`. Distinguish a missing PR from authentication, permission, or network failure; do not treat every command failure as permission to create a PR.
   - If no PR exists, inspect `git status --short --branch` and the commits on the current branch.
   - Commit, push, and create or update PRs only when those actions are authorized, and leave unrelated changes alone. Use ordinary Git to commit task-related changes. Prefer `gh` for GitHub operations and native GitHub stacks through `gh stack` from `github/gh-stack` for dependent branches. For an unstacked branch, push with an upstream and use `gh pr create`. For a tracked GitHub stack, use `gh stack submit --auto` only when creating or updating PRs for the affected layers is authorized. Preserve the intended PR base and follow the repository's git safety protocol.
   - Use Graphite only when the user explicitly requests it, the repository requires it, or `gh` and `gh stack` cannot safely handle the existing stack. State the concrete reason before using it. Graphite configuration alone does not select it. If native GitHub stacks are unavailable, prefer ordinary PRs through `gh` where the branch chain can be preserved safely.
   - Ask the user to select a PR only when the current branch has no relevant work and there is no safe current-branch PR to create.

3. Gather only the context needed to explain the change:
   - Read the ticket and any relevant task artifacts.
   - Read the complete PR diff and enough surrounding code to understand behavior and ownership.
   - Use `gh pr view` to collect PR metadata and changed files.
   - Read `references/show-me.md` from this skill's base directory for the visual-outline conventions used in the PR body.

4. Write the PR description using the template:
   - Keep **Why the change** to exactly one sentence.
   - Keep **Special things to note** to 1-3 bullets. Prioritize reviewer warnings, migrations, compatibility constraints, deliberate omissions, or surprising decisions. Write `- None.` when there are no special considerations.
   - Make **Change outline** a compact, `/show-me`-inspired structural view rather than prose or a file-by-file changelog.
   - Include only the views that help explain this PR:
     - SQL table and endpoint contract changes, plus pseudocode for business logic.
     - key data structure / type changes
     - A shallow file tree showing changed responsibilities.
     - React component tree changes, including important hooks, state, and package boundaries.
     - Call-tree, call-stack, control-flow, or data-flow changes.
   - Prefer `diff` blocks when showing changes to an existing shape. Show the complete target shape when most of it is new or diff notation would obscure ownership or order.
   - Keep each view focused on what a reviewer needs. Omit categories that did not change.
   - Include known ticket or related document links when useful. Do not invent task URLs, attachment URLs, or hosting hooks.

5. Save the description and publish only when authorized:
   - Save the draft with a PR- or task-specific filename, and do not overwrite another task's draft. Pick the location in this order:
     - When a `.humanlayer/tasks/{task-slug}/` directory exists, use `pr-description.md` in it.
     - In an Amp orb (`AMP_ORB` is set), use `.amp/in/artifacts/visual-pr/`. Before writing, ensure `/.amp/in/` is in the repository-local exclude file returned by `git rev-parse --git-path info/exclude`; preserve existing rules and do not change tracked ignore files.
     - Otherwise, use a directory from `mktemp -d`.
   - Immediately before an authorized update, read the current PR body again. Preserve other people's edits and merge the draft into the latest body rather than replacing it from an old snapshot.
   - Update with `gh pr edit {number} --body-file {output-path}` only when authorized. Read the body back to confirm the intended content was saved. If publishing is not authorized or fails, report the local draft as unpublished.
   - Use only attachment or document links actually returned by available tools. A local draft is not a hosted URL. Check hosted media before removing temporary local captures, following the `test-assets` skill loaded by name.

6. Report completion:
   - Read `references/describe_pr_final_answer.md` from this skill's base directory.
   - Report whether the description is a local draft or a confirmed PR update. Include the PR URL only when known, and a saved description link only when it works for the reader.

Keep the template's section order unless applicable guidance requires another format. Choose only the structural views that explain the change.

Write as one human talking to another: avoid jargon and slang, and use simple, coherent, concise language.
