#!/usr/bin/env bash
# land.sh
# Opt-in landing path for `Tier: light` plans: verify the work branch, sync it
# with the base by MERGE, re-check approval integrity, and push the tip straight
# to the base branch as a fast-forward. No PR is opened.
#
# Usage: scripts/land.sh --plan <path> [--base <branch>] [--remote <name>]
#                        [--verify <command>]
#
#   --plan    the plan doc of the feature being landed (required)
#   --base    branch to land on (default: scripts/get-default-branch.sh)
#   --remote  remote to fetch from and push to (default: origin)
#   --verify  verification command run through scripts/check-verify.sh
#             (default: bash scripts/verify-all.sh); honors
#             RAD_VERIFY_TIMEOUT_SECONDS
#
# Eligibility (all required, else exit 3 with NO git write): the land flag is on
# (RAD_LAND, else `settings.land` via the harness CLI), the plan header has
# `Tier: light`, and the plan declares at least one path, none under `.rad/`,
# `harness/` or `scripts/` (path_is_land_excluded). Any value that cannot be
# resolved is a refusal, never a default.
#
# Exit codes:
#   0 = landed; the LAST stdout line is `landed base=<pre-push base sha> head=<pushed sha>`
#   1 = mechanical failure: verify failed/timed out, merge conflict (merge is
#       aborted, branch untouched), approval integrity failed, or push rejected
#   2 = usage error
#   3 = not eligible to land
#
# Never rebases, never force-pushes: a plain `git push <remote> HEAD:<base>`
# that the remote rejects leaves the remote unchanged.
#
# bash 3.2 compatible: no `mapfile`, no associative arrays.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/plan-paths.sh
source "$SCRIPT_DIR/lib/plan-paths.sh"

readonly EXIT_FAILED=1
readonly EXIT_USAGE=2
readonly EXIT_NOT_ELIGIBLE=3
readonly DEFAULT_REMOTE="origin"
readonly DEFAULT_VERIFY="bash scripts/verify-all.sh"
readonly LAND_TIER="light"
readonly LAND_ENV_VAR="RAD_LAND"
readonly LAND_CONFIG_KEY="settings.land"
readonly LAND_FLAG_ON_VALUES="true 1"
readonly LAND_FLAG_OFF_VALUES="false 0"

PLAN=""
BASE=""
REMOTE="$DEFAULT_REMOTE"
VERIFY="$DEFAULT_VERIFY"

usage_error() {
  echo "land: $1" >&2
  echo "Usage: scripts/land.sh --plan <path> [--base <branch>] [--remote <name>] [--verify <command>]" >&2
  exit "$EXIT_USAGE"
}

refuse() { echo "land: not eligible: $1" >&2; exit "$EXIT_NOT_ELIGIBLE"; }
fail()   { echo "land: FAILED: $1" >&2; exit "$EXIT_FAILED"; }

word_in() { # <word> <space-separated list>
  case " $2 " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    [[ $# -ge 2 ]] || usage_error "option '$1' needs a value"
    case "$1" in
      --plan)   PLAN="$2" ;;
      --base)   BASE="$2" ;;
      --remote) REMOTE="$2" ;;
      --verify) VERIFY="$2" ;;
      *)        usage_error "unknown argument '$1'" ;;
    esac
    shift 2
  done
  [[ -n "$PLAN" ]] || usage_error "--plan is required"
}

# Resolve the land flag; refuse unless it is exactly on. RAD_LAND wins; else ask
# the harness CLI. A CLI failure or an unrecognised value is a refusal.
require_land_flag_on() {
  local raw="${!LAND_ENV_VAR:-}" source_name="$LAND_ENV_VAR"
  if [[ -z "$raw" ]]; then
    source_name="$LAND_CONFIG_KEY"
    raw=$(node "$REPO_ROOT/harness/cli.js" config get "$LAND_CONFIG_KEY" 2>/dev/null) ||
      refuse "cannot resolve $LAND_CONFIG_KEY (set $LAND_ENV_VAR or fix .rad/config.yml)"
  fi
  raw=$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')
  if word_in "$raw" "$LAND_FLAG_ON_VALUES"; then return 0; fi
  if word_in "$raw" "$LAND_FLAG_OFF_VALUES"; then refuse "land flag is off ($source_name)"; fi
  refuse "$source_name is not a boolean: '$raw'"
}

require_light_tier() {
  local tier
  tier=$(plan_tier "$PLAN") || refuse "plan unreadable: '$PLAN'"
  [[ "$tier" == "$LAND_TIER" ]] || refuse "plan Tier is '${tier:-<empty>}', need '$LAND_TIER'"
}

require_landable_paths() {
  local paths path count=0
  paths=$(plan_scope_paths "$PLAN") || refuse "cannot read the plan's declared paths"
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    count=$((count + 1))
    if path_is_land_excluded "$path"; then refuse "plan declares '$path' (.rad/, harness/ and scripts/ need a PR)"; fi
  done <<EOF
$paths
EOF
  [[ "$count" -gt 0 ]] || refuse "plan declares no paths"
}

run_verify() {
  local out rc=0
  out=$(bash "$SCRIPT_DIR/check-verify.sh" "$VERIFY" 2>&1) || rc=$?
  if [[ "$rc" -ne 0 ]]; then
    printf '%s\n' "$out" >&2
    fail "verify exited $rc"
  fi
}

# Merge the remote base into the branch when it has moved. A conflict aborts the
# merge (branch untouched) and fails. Returns 0 if a merge happened, 1 if not.
sync_with_base() {
  local remote_base="$REMOTE/$BASE"
  git merge-base --is-ancestor "$remote_base" HEAD && return 1
  if ! git merge --no-edit "$remote_base" >&2; then
    git merge --abort || echo "land: warning: git merge --abort failed" >&2
    fail "merge of $remote_base conflicted; merge aborted, branch unchanged"
  fi
  return 0
}

check_approval_integrity() {
  local branch
  branch=$(git rev-parse --abbrev-ref HEAD)
  bash "$SCRIPT_DIR/check-approval-integrity.sh" "$branch" "$BASE" >&2 ||
    fail "approval integrity check failed on the tip to land"
}

main() {
  parse_args "$@"
  require_land_flag_on
  require_light_tier
  require_landable_paths

  if [[ -z "$BASE" ]]; then
    BASE=$("$SCRIPT_DIR/get-default-branch.sh") || fail "cannot resolve the default branch; pass --base"
  fi

  git fetch --quiet "$REMOTE" "$BASE" || fail "git fetch $REMOTE $BASE failed"
  local base_before
  base_before=$(git rev-parse "$REMOTE/$BASE") || fail "cannot read ref $REMOTE/$BASE after fetch"

  run_verify
  if sync_with_base; then run_verify; fi
  check_approval_integrity

  git push --quiet "$REMOTE" "HEAD:$BASE" >&2 ||
    fail "push to $REMOTE/$BASE rejected; remote unchanged (re-run to merge the new base)"

  echo "landed base=$base_before head=$(git rev-parse HEAD)"
}

main "$@"
