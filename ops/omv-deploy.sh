#!/usr/bin/env bash
# Install a trusted copy outside the repository. Run as OMV root.
set -Eeuo pipefail
umask 077
kind="${1:-}"
case "$kind" in
  preview) echo "Preview deployments are retired; preserve legacy DB for reconciliation." >&2; exit 2;;
  production) branch=main; project=mahjong-production;;
  *) echo "Usage: $0 production" >&2; exit 2;;
esac
root="/var/lib/mahjong-deploy/$kind"
envfile="/etc/mahjong/$kind.env"
remote=https://github.com/konnai36/mahjong.git
mkdir -p "$root/releases"
exec 9>"$root/lock"
flock -n 9 || exit 0
[[ -f "$envfile" ]] || { echo "Missing $envfile" >&2; exit 1; }
# Enforce separate project names, DB volumes and environment markers.
grep -qx "APP_ENV=$kind" "$envfile" || { echo "Incorrect APP_ENV" >&2; exit 1; }
if [[ ! -d "$root/repo.git" ]]; then
  git clone --bare "$remote" "$root/repo.git"
fi
git --git-dir="$root/repo.git" fetch --no-tags "$remote" "refs/heads/$branch:refs/heads/deploy-$branch"
sha=$(git --git-dir="$root/repo.git" rev-parse "refs/heads/deploy-$branch")
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || exit 1
previous=$(cat "$root/deployed" 2>/dev/null || true)
[[ "$sha" != "$previous" ]] || exit 0
if [[ -n "$previous" ]]; then
  git --git-dir="$root/repo.git" merge-base --is-ancestor "$previous" "$sha" || { echo "Not fast-forward; holding current version" >&2; exit 1; }
fi
[[ "$sha" != "$(cat "$root/failed" 2>/dev/null || true)" ]] || { echo "Previous deploy failed; waiting for new commit or reset"; exit 0; }
# Only promote the exact successful, branch-specific push workflow.
if ! curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/konnai36/mahjong/actions/workflows/test.yml/runs?head_sha=$sha&branch=$branch&event=push&status=success&per_page=10" |
  python3 -c 'import json,sys;s,b=sys.argv[1:];r=json.load(sys.stdin);sys.exit(0 if any(x.get("head_sha")==s and x.get("head_branch")==b and x.get("conclusion")=="success" and x.get("event")=="push" for x in r.get("workflow_runs",[])) else 1)' "$sha" "$branch"; then
  echo "CI not yet successful or unavailable for $branch $sha; holding current version."
  exit 0
fi
release="$root/releases/$sha"
if [[ ! -d "$release" ]]; then
  git --git-dir="$root/repo.git" worktree add --detach "$release" "$sha"
fi
[[ -z "$(git -C "$release" status --porcelain)" ]] || { echo "Release directory modified" >&2; exit 1; }
compose() {
  local version=$1; shift
  APP_VERSION="$version" docker compose --env-file "$envfile" --project-name "$project" --project-directory "$root/releases/$version" -f "$root/releases/$version/compose.yml" "$@"
}
# Build first; the currently deployed container is not touched if build fails.
if ! compose "$sha" build; then printf '%s\n' "$sha" > "$root/failed"; exit 1; fi
if compose "$sha" up -d --no-build --wait --wait-timeout 80; then
  printf '%s\n' "$sha" > "$root/deployed.tmp"
  mv "$root/deployed.tmp" "$root/deployed"
  rm -f "$root/failed"
  echo "Deployed $kind $sha"
else
  printf '%s\n' "$sha" > "$root/failed"
  if [[ -n "$previous" ]]; then
    echo "Health check failed; attempting rollback to $previous" >&2
    compose "$previous" up -d --no-build --wait --wait-timeout 80 || echo "Rollback failed: inspect Docker logs" >&2
  fi
  exit 1
fi
