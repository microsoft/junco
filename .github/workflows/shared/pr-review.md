---
# Shared base of the pull request reviewers: read-only GitHub access, comment-only review
# safe outputs, and the pull request's diff, metadata and existing review comments
# pre-fetched to /tmp/gh-aw/agent before the agent starts.
permissions:
  contents: read
  pull-requests: read
tools:
  cli-proxy: true
  github:
    mode: gh-proxy
    toolsets: [pull_requests, repos]
    min-integrity: approved
safe-outputs:
  create-pull-request-review-comment:
    max: 10
  submit-pull-request-review:
    max: 1
    # Actions may not approve here, and a bot review must not block a merge.
    allowed-events: [COMMENT]
  noop:
    report-as-issue: false
pre-agent-steps:
  - name: Pre-fetch the pull request diff, metadata and review comments
    env:
      GH_TOKEN: ${{ github.token }}
      PR_NUMBER: ${{ github.event.pull_request.number }}
    run: |
      set -euo pipefail
      mkdir -p /tmp/gh-aw/agent
      gh pr view "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" \
        --json number,title,body,headRefName,headRefOid,additions,deletions,changedFiles,files \
        > /tmp/gh-aw/agent/pr-meta.json
      # Per-file patches (the whole-diff endpoint rejects pull requests over 300 files), without lock files.
      gh api --paginate "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER/files?per_page=100" \
        --jq '.[] | select(.filename | test("\\.lock\\.yml$|(^|/)(bun\\.lock|Cargo\\.lock)$") | not) | select(.patch != null) | "diff --git a/\(.previous_filename // .filename) b/\(.filename)\n" + (if .status == "added" then "new file mode 100644\n--- /dev/null\n+++ b/\(.filename)\n" elif .status == "removed" then "deleted file mode 100644\n--- a/\(.filename)\n+++ /dev/null\n" else "--- a/\(.previous_filename // .filename)\n+++ b/\(.filename)\n" end) + .patch + "\n"' \
        > /tmp/gh-aw/agent/pr-diff.full
      head -n 2000 /tmp/gh-aw/agent/pr-diff.full > /tmp/gh-aw/agent/pr-diff.patch
      rm /tmp/gh-aw/agent/pr-diff.full
      gh api --paginate "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER/comments?per_page=100" \
        --jq '.[] | {id, path, line: (.line // .original_line), body: .body[:200], user: .user.login}' \
        | jq -s '.' > /tmp/gh-aw/agent/pr-review-comments.json
---
