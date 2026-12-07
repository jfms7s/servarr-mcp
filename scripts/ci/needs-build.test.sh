#!/usr/bin/env bash
# Tests for needs-build.sh against a throwaway git repo. Run: bash scripts/ci/needs-build.test.sh
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/needs-build.sh"
repo="$(mktemp -d)"
stubs="$(mktemp -d)"
trap 'rm -rf "$repo" "$stubs"' EXIT

# Stub gh: logs its arguments, then fails when FAKE_RUNS=fail or prints FAKE_RUNS as the run list.
cat > "$stubs/gh" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
[ "$FAKE_RUNS" = fail ] && exit 1
printf '%s\n' "$FAKE_RUNS"
EOF
chmod +x "$stubs/gh"
export GH="$stubs/gh" STUB_LOG="$stubs/calls" GITHUB_REPOSITORY=o/r

cd "$repo"
git init -q && git config user.email t@t && git config user.name t
commit() { echo "$RANDOM" >> "$1"; git add "$1"; git commit -qm "$1"; git rev-parse HEAD; }
base=$(commit README.md)
docs=$(commit docs.md)
code=$(commit src.ts)

run() { printf '{"conclusion":"%s","event":"%s","headBranch":"%s"}' "$1" "$2" "$3"; }
ok="[$(run success push main)]"

fail=0
check() {
  local want=$1; shift
  local got
  got=$(env "$@" bash "$script")
  if [ "$got" != "build=$want" ]; then echo "FAIL: $* -> $got (want $want)"; fail=1; fi
}
# Markdown only: skipped only when the previous head's main runs all succeeded.
check false EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS="$ok"
check false EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" \
  FAKE_RUNS="[$(run success push main),$(run success workflow_dispatch main),$(run failure pull_request feat)]"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS="[$(run cancelled push main)]"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS="[$(run '' push main)]"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" \
  FAKE_RUNS="[$(run success push main),$(run cancelled workflow_dispatch main)]"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS="[$(run success pull_request main)]"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS="[]"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS="not json"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$docs" FAKE_RUNS=fail
if ! grep -q -- "--commit $base" "$STUB_LOG"; then echo "FAIL: lookup not made for --commit $base"; fail=1; fi

# Source changes, tags, manual runs and unknown bases build without any run lookup.
rm -f "$STUB_LOG"
check true  EVENT=push REF=refs/heads/main BEFORE="$docs" SHA="$code" FAKE_RUNS="$ok"
check true  EVENT=push REF=refs/heads/main BEFORE="$base" SHA="$code" FAKE_RUNS="$ok"
check true  EVENT=push REF=refs/tags/v1.0.0 BEFORE="$base" SHA="$docs" FAKE_RUNS="$ok"
check true  EVENT=workflow_dispatch REF=refs/heads/main BEFORE= SHA="$docs" FAKE_RUNS="$ok"
check true  EVENT=push REF=refs/heads/main BEFORE=0000000000000000000000000000000000000000 SHA="$docs" FAKE_RUNS="$ok"
if [ -e "$STUB_LOG" ]; then echo "FAIL: unexpected run lookup: $(cat "$STUB_LOG")"; fail=1; fi
[ "$fail" = 0 ] && echo "needs-build.test: all passed"
exit "$fail"
