---
trigger: always_on
description: "Make every change to this repository through a pull request."
---

Make every change to this repository through a pull request. Create a branch, commit to it, and push it. Do not push commits straight to `main`.

Open the pull request with `gh pr create`. Some cloud sandboxes block GitHub's GraphQL API, and `gh pr` commands use it. Claude Code cloud is one of them: there, `gh pr create` fails with a 403. In that case, open the pull request through the REST API with `gh api repos/{owner}/{repo}/pulls -f title='…' -f head="$(git branch --show-current)" -f base=main -f body='…'`. If you cannot push at all, leave the work committed on a branch and tell me to open the pull request from the chat.
