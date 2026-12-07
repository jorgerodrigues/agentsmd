---
name: test-assets
description: Stores temporary screenshots, recordings, and similar test captures in an execution-local branch and task folder. Use before saving captures to check or show work. Follows workspace capture rules, uses ignored workspace storage in orbs, and deletes each task's captures after inspection and presentation unless the human asks to keep them.
---

# Test assets

Save temporary test assets in a branch and task folder in the current execution environment. Delete each task's captures after inspection and presentation unless the human explicitly asks to keep them. An orb's filesystem is not the Mac's filesystem, and publishing this skill does not sync captures between them.

Test assets are screenshots, screen recordings, video captures and similar files you make to check or show your work. They are not test fixtures. Fixtures that tests read belong in the repo.

## Save

Follow applicable workspace capture rules first. On Jorge's local runner, use `~/Developer/test-assets/<branch>/` when his guidance requires it. In an orb, use ignored workspace storage under `.amp/in/artifacts/test-assets/<branch>/` unless applicable guidance specifies another orb location. Do not create a Mac-style home directory in an orb just to imitate the local runner.

Name the branch folder after the current branch. Replace `/` with `-` so the branch is one folder. With a detached HEAD, use the checkout's folder name. Give each task its own subfolder so concurrent tasks do not overwrite or delete each other's captures.

For the orb default, run this from the repository. It preserves the repository-local exclude file and does not change tracked ignore files:

```sh
root=$(git rev-parse --show-toplevel)
exclude=$(git rev-parse --git-path info/exclude)
if ! grep -Fxq '/.amp/in/' "$exclude"; then
  printf '\n/.amp/in/\n' >> "$exclude"
fi
name=$(git branch --show-current | tr / -)
[ -n "$name" ] || name=$(basename "$root")
branch_dir="$root/.amp/in/artifacts/test-assets/$name"
mkdir -p "$branch_dir"
dir=$(mktemp -d "$branch_dir/task.XXXXXX")
```

On the local runner, skip the exclude step and set `branch_dir="$HOME/Developer/test-assets/$name"` instead.

- Point the tool's output path at `$dir`. If a tool saved a file somewhere else, move it into `$dir`.
- Write only inside this task's `$dir`. Do not touch `readme.md`, other tasks, or the folders of other branches.
- Track the files created by the current task. Use distinct names so that earlier captures are not overwritten.
- Never commit test assets.
- When the human asks to keep captures, give their paths in your final reply. Otherwise, report that the temporary captures were removed. Do not link to deleted files.

## Clean up

Inspect each capture and present useful evidence before deleting its local source. Use an inline attachment, a working preview, or a live demo. Check that the presented evidence does not depend on a local file that will be deleted.

If no such presentation method is available, report that presentation is incomplete and delete the temporary capture. Do not retain it only to keep a local link working.

When the task includes creating or updating a PR, screenshots and videos may go in its description. Check that the hosted attachment works before deleting the local source. PR attachments may remain after local cleanup.

Delete only the temporary captures and intermediate files created by the current task. Keep local files only when the human explicitly asks. An open branch or PR does not require local retention.

Leave files from earlier tasks and files the human asked to keep alone. Remove the current task's folder after cleanup, and the current branch's folder only when it is empty. Never delete the whole `test-assets` directory.

Report any cleanup failure and the remaining path.
