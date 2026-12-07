#!/usr/bin/env bash
# Prints build=true|false for the build-push job. Only a push to main whose every changed file
# is Markdown skips the image build, and only when the previous main head's own build-push.yml
# run succeeded: a newer main run replaces a pending one, so the previous head's change may
# never have been built. Tags, manual runs, pushes whose base commit is unknown (a force-push,
# a new ref), and any failed or inconclusive run lookup always build.
# Inputs (env): EVENT, REF, BEFORE, SHA, GITHUB_REPOSITORY, GH_TOKEN (for gh);
# GH overrides the gh command (tests use a stub).
set -euo pipefail

# Succeeds when commit $1 has at least one push or manual build-push.yml run on main and every
# such run concluded success. A run that succeeded by skipping the image is fine: it was only
# allowed to skip because its own predecessor's run succeeded.
previous_run_succeeded() {
  local runs
  runs=$("${GH:-gh}" run list --repo "$GITHUB_REPOSITORY" --workflow build-push.yml \
    --commit "$1" --limit 100 --json conclusion,event,headBranch) || return 1
  jq -e '[.[] | select(.headBranch == "main" and (.event == "push" or .event == "workflow_dispatch"))]
    | length > 0 and all(.conclusion == "success")' <<<"$runs" >/dev/null 2>&1
}

build=true
if [ "$EVENT" = push ] && [ "$REF" = refs/heads/main ] && git cat-file -e "${BEFORE}^{commit}" 2>/dev/null; then
  if ! git diff --name-only "$BEFORE" "$SHA" | grep -qv '\.md$' && previous_run_succeeded "$BEFORE"; then
    build=false
  fi
fi
echo "build=$build"
