#!/usr/bin/env bash
# test-land.sh
# Behavior tests for scripts/land.sh — the opt-in fast-forward landing path for
# `Tier: light` plans. Every case builds a throwaway repo with a LOCAL BARE
# remote, copies land.sh and its dependencies in, runs it, and asserts on the
# exit code, the remote's ref and the branch's state.
#
# check-approval-integrity.sh is replaced by a STUB in the temp repo: the real
# one needs the harness CLI and a signed event log (covered by its own
# test-check-approval-integrity.sh). The stub fails iff the file
# `.approval-fails` exists, which lets a case drive both outcomes.
#
# Cases (exit codes: 0 landed, 1 mechanical failure, 3 not eligible):
#   E1 flag off (RAD_LAND=false)           → 3, remote untouched
#   E2 flag unresolvable (no env, no CLI)  → 3
#   E3 no Tier line (⇒ standard)           → 3
#   E4 Tier: standard                      → 3
#   E5 malformed / empty Tier              → 3
#   E6 unreadable plan                     → 3
#   E7 zero declared paths                 → 3
#   E8 declared path under harness/, scripts/, .rad/ → 3 each
#   V1 verify fails                        → 1, nothing pushed
#   V2 verify times out                    → 1, nothing pushed
#   F1 base unmoved                        → fast-forward, `landed` line
#   M1 base moved                          → merge, re-verify, push
#   M2 merge conflict                      → 1, merge aborted, nothing pushed
#   M3 re-verify fails after the merge     → 1, nothing pushed, its output replayed
#   A1 approval integrity fails            → 1, nothing pushed
#   A2 approval integrity fails on a merged tip → 1, nothing pushed
#   P1 push rejected (base moved again)    → 1, no force, remote untouched
#
# Usage: scripts/test-land.sh   (exit 0 = all assertions pass)

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

readonly EXIT_LANDED=0
readonly EXIT_FAILED=1
readonly EXIT_NOT_ELIGIBLE=3
readonly BASE_BRANCH="main"
readonly WORK_BRANCH="rad/feat"
readonly FEATURE_FILE="src/feature.txt"
readonly VERIFY_OK="true"
# Short ceiling so the timeout case finishes quickly (check-verify.sh honors it).
readonly SHORT_TIMEOUT_SECONDS=2

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "  ok   - $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL - $1"; }

assert_eq() { # <label> <expected> <actual>
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 (expected '$2', got '$3')"; fi
}
assert_contains() { # <label> <needle> <haystack>
  if [[ "$3" == *"$2"* ]]; then pass "$1"; else fail "$1 (missing '$2' in: $3)"; fi
}

# ── Fixture builders ──────────────────────────────────────────────────────────

# write_plan <path> <tier-line-or-empty> <scope-path>...
# A minimal plan: header block (optional Tier line), then a Files-in-Scope table.
write_plan() {
  local plan="$1" tier_line="$2" p
  shift 2
  {
    echo "# Plan: feat"
    [[ -n "$tier_line" ]] && echo "$tier_line"
    echo
    echo "## Files in Scope"
    echo "| File | Lines | Change |"
    echo "|------|-------|--------|"
    for p in "$@"; do echo "| $p | 1-5 | change |"; done
  } > "$plan"
}

# new_case <name> <tier-line> <scope-path>...
# Builds $TMP/<name>/{origin.git,work}; leaves cwd-independent paths in CASE_*.
new_case() {
  local name="$1" tier_line="$2"
  shift 2
  CASE_DIR="$TMP/$name"
  CASE_ORIGIN="$CASE_DIR/origin.git"
  CASE_WORK="$CASE_DIR/work"
  mkdir -p "$CASE_DIR"
  git init -q --bare -b "$BASE_BRANCH" "$CASE_ORIGIN"
  git clone -q "$CASE_ORIGIN" "$CASE_WORK" 2>/dev/null
  (
    cd "$CASE_WORK"
    git config user.email "t@example.com"; git config user.name "t"
    git checkout -q -b "$BASE_BRANCH"
    mkdir -p scripts/lib src .agents/plans
    cp "$HERE/lib/plan-paths.sh" scripts/lib/plan-paths.sh
    cp "$HERE/check-verify.sh" scripts/check-verify.sh
    # Stub (see header): real check-approval-integrity.sh needs the harness.
    cat > scripts/check-approval-integrity.sh <<'STUB'
#!/usr/bin/env bash
[[ -f .approval-fails ]] && { echo "FAIL: stub approval integrity"; exit 1; }
exit 0
STUB
    [[ -f "$HERE/land.sh" ]] && cp "$HERE/land.sh" scripts/land.sh
    chmod +x scripts/*.sh
    echo "base" > src/base.txt
    printf '.approval-fails\n' > .gitignore
    git add -A && git commit -q -m "base"
    git push -q origin "$BASE_BRANCH"
    git checkout -q -b "$WORK_BRANCH"
    write_plan ".agents/plans/feat.md" "$tier_line" "$@"
    echo "feature" > "$FEATURE_FILE"
    git add -A && git commit -q -m "feature"
  )
}

# run_land <extra land.sh args...> — runs from the work repo; sets RC and OUT.
run_land() {
  set +e
  OUT=$(cd "$CASE_WORK" && bash scripts/land.sh --plan .agents/plans/feat.md --base "$BASE_BRANCH" "$@" 2>&1)
  RC=$?
  set -e
}

remote_base_sha() { git --git-dir="$CASE_ORIGIN" rev-parse "$BASE_BRANCH"; }
work_head_sha()   { git -C "$CASE_WORK" rev-parse HEAD; }

# advance_remote_base <file> <content> — a concurrent push to origin/<base> from a second clone.
advance_remote_base() {
  local other="$CASE_DIR/other"
  rm -rf "$other"
  git clone -q "$CASE_ORIGIN" "$other" 2>/dev/null
  (
    cd "$other"
    git config user.email "o@example.com"; git config user.name "o"
    echo "$2" > "$1"
    git add -A && git commit -q -m "concurrent"
    git push -q origin "$BASE_BRANCH"
  )
}

# assert_refused <label> — exit 3, remote base unchanged.
assert_refused() {
  local label="$1" before="$2"
  assert_eq "$label: exits 3" "$EXIT_NOT_ELIGIBLE" "$RC"
  assert_eq "$label: remote base untouched" "$before" "$(remote_base_sha)"
}

export RAD_VERIFY_TIMEOUT_SECONDS=60

# ── E: eligibility refusals ───────────────────────────────────────────────────
echo "E: eligibility"

new_case e1 "Tier: light" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_LAND=false run_land --verify "$VERIFY_OK"
assert_refused "E1 flag off" "$before"

new_case e2 "Tier: light" "$FEATURE_FILE"
before=$(remote_base_sha)
(unset RAD_LAND; run_land --verify "$VERIFY_OK"; echo "$RC" > "$CASE_DIR/rc")
assert_eq "E2 flag unresolvable (no CLI): exits 3" "$EXIT_NOT_ELIGIBLE" "$(cat "$CASE_DIR/rc")"
assert_eq "E2 remote base untouched" "$before" "$(remote_base_sha)"

new_case e3 "" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_refused "E3 no Tier line" "$before"

new_case e4 "Tier: standard" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_refused "E4 Tier: standard" "$before"

new_case e5a "Tier: lite" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_refused "E5 malformed Tier" "$before"

new_case e5b "Tier:" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_refused "E5 empty Tier" "$before"

new_case e6 "Tier: light" "$FEATURE_FILE"
before=$(remote_base_sha)
(cd "$CASE_WORK" && chmod 000 .agents/plans/feat.md)
RAD_LAND=true run_land --verify "$VERIFY_OK"
(cd "$CASE_WORK" && chmod 644 .agents/plans/feat.md)
# Running as root can read a mode-000 file; only assert when the read really failed.
if [[ "$(id -u)" -ne 0 ]]; then assert_refused "E6 unreadable plan" "$before"; fi
RAD_LAND=true run_land --verify "$VERIFY_OK" --plan .agents/plans/does-not-exist.md
assert_refused "E6 missing plan" "$before"

new_case e7 "Tier: light"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_refused "E7 zero declared paths" "$before"

for excluded in harness/x.js scripts/x.sh .rad/config.yml; do
  new_case "e8-$(echo "$excluded" | tr '/.' '__')" "Tier: light" "$FEATURE_FILE" "$excluded"
  before=$(remote_base_sha)
  RAD_LAND=true run_land --verify "$VERIFY_OK"
  assert_refused "E8 declared $excluded" "$before"
done

# ── V: verify gate ────────────────────────────────────────────────────────────
echo "V: verify"

new_case v1 "Tier: light" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "exit 7"
assert_eq "V1 verify fails: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "V1 nothing pushed" "$before" "$(remote_base_sha)"

new_case v2 "Tier: light" "$FEATURE_FILE"
before=$(remote_base_sha)
RAD_VERIFY_TIMEOUT_SECONDS=$SHORT_TIMEOUT_SECONDS RAD_LAND=true run_land --verify "sleep 30"
assert_eq "V2 verify times out: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "V2 nothing pushed" "$before" "$(remote_base_sha)"

# ── F: fast-forward ───────────────────────────────────────────────────────────
echo "F: fast-forward"

new_case f1 "Tier: light" "$FEATURE_FILE"
before=$(remote_base_sha)
head=$(work_head_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_eq "F1 exits 0" "$EXIT_LANDED" "$RC"
assert_eq "F1 remote base is the branch tip" "$head" "$(remote_base_sha)"
assert_eq "F1 final line" "landed base=$before head=$head" "$(printf '%s\n' "$OUT" | tail -n 1)"

# ── M: merge-sync ─────────────────────────────────────────────────────────────
echo "M: merge-sync"

new_case m1 "Tier: light" "$FEATURE_FILE"
advance_remote_base src/other.txt "other"
before=$(remote_base_sha)
orig_head=$(work_head_sha)
count_file="$CASE_DIR/verify-count"
RAD_LAND=true run_land --verify "echo x >> '$count_file'"
assert_eq "M1 exits 0" "$EXIT_LANDED" "$RC"
assert_eq "M1 verify ran twice (before and after the merge)" "2" "$(wc -l < "$count_file" | tr -d ' ')"
new_head=$(work_head_sha)
assert_eq "M1 remote base is the merged tip" "$new_head" "$(remote_base_sha)"
assert_eq "M1 branch tip is a merge of origin/base" "2" "$(git -C "$CASE_WORK" rev-list --parents -n 1 HEAD | wc -w | tr -d ' ' | awk '{print $1-1}')"
assert_eq "M1 original tip is an ancestor (no rebase)" "0" "$(git -C "$CASE_WORK" merge-base --is-ancestor "$orig_head" HEAD; echo $?)"
assert_eq "M1 final line" "landed base=$before head=$new_head" "$(printf '%s\n' "$OUT" | tail -n 1)"

new_case m2 "Tier: light" "$FEATURE_FILE"
advance_remote_base "$FEATURE_FILE" "conflicting"
before=$(remote_base_sha)
orig_head=$(work_head_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_eq "M2 merge conflict: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "M2 nothing pushed" "$before" "$(remote_base_sha)"
assert_eq "M2 branch tip unchanged" "$orig_head" "$(work_head_sha)"
assert_eq "M2 merge aborted (no MERGE_HEAD)" "1" "$(git -C "$CASE_WORK" rev-parse -q --verify MERGE_HEAD >/dev/null; echo $?)"
assert_eq "M2 working tree clean" "" "$(git -C "$CASE_WORK" status --porcelain)"

new_case m3 "Tier: light" "$FEATURE_FILE"
advance_remote_base src/other.txt "other"
before=$(remote_base_sha)
# Passes the first run, fails the second (the post-merge re-verify).
once_cmd="if [ -f '$CASE_DIR/ran' ]; then echo second-run-failed; exit 1; fi; touch '$CASE_DIR/ran'"
RAD_LAND=true run_land --verify "$once_cmd"
assert_eq "M3 re-verify fails after merge: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "M3 nothing pushed" "$before" "$(remote_base_sha)"
assert_contains "M3 failure output is replayed" "second-run-failed" "$OUT"

# ── A: approval integrity ─────────────────────────────────────────────────────
echo "A: approval integrity"

new_case a1 "Tier: light" "$FEATURE_FILE"
touch "$CASE_WORK/.approval-fails"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_eq "A1 approval fails: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "A1 nothing pushed" "$before" "$(remote_base_sha)"

new_case a2 "Tier: light" "$FEATURE_FILE"
advance_remote_base src/other.txt "other"
touch "$CASE_WORK/.approval-fails"
before=$(remote_base_sha)
RAD_LAND=true run_land --verify "$VERIFY_OK"
assert_eq "A2 approval fails on a merged tip: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "A2 nothing pushed" "$before" "$(remote_base_sha)"

# ── P: push rejected ──────────────────────────────────────────────────────────
echo "P: push rejected"

new_case p1 "Tier: light" "$FEATURE_FILE"
# The verify command itself advances origin/<base>, so the base moves AFTER
# land.sh fetched it and before its push: a genuine race, no force available.
race_clone="$CASE_DIR/race"
git clone -q "$CASE_ORIGIN" "$race_clone" 2>/dev/null
git -C "$race_clone" config user.email "r@example.com"; git -C "$race_clone" config user.name "r"
race_cmd="cd '$race_clone' && echo race > src/race.txt && git add -A && git commit -q -m race && git push -q origin $BASE_BRANCH"
orig_head=$(work_head_sha)
RAD_LAND=true run_land --verify "$race_cmd"
raced=$(remote_base_sha)
assert_eq "P1 push rejected: exits 1" "$EXIT_FAILED" "$RC"
assert_eq "P1 remote base is the racer's commit (landing changed nothing)" "$(git -C "$race_clone" rev-parse HEAD)" "$raced"
assert_eq "P1 branch tip unchanged" "$orig_head" "$(work_head_sha)"
if grep -n -E 'push[^#]*(--force|-f |--force-with-lease|\+HEAD)' "$HERE/land.sh" >/dev/null 2>&1; then
  fail "P1 land.sh must not use a force option"
else
  pass "P1 land.sh uses no force option"
fi

echo
echo "test-land: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
