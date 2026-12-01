#!/usr/bin/env bash
set -euo pipefail

scenario="$1"
fault="${2:-}"
sandbox="$(mktemp -d)"
trap 'rm -rf -- "$sandbox"' EXIT
export WIKI_ARCANA_BROKER_TEST_ROOT="$sandbox"
# shellcheck source=/dev/null
source deploy/broker/wiki-arcana-deploy

git() {
  case "$*" in
    *" fetch "*|*" ls-remote "*)
      if [[ "$scenario" == rollback* || "${offline:-}" == yes ]]; then
        printf 'unexpected network operation\n' >>"$sandbox/network"
        return 40
      fi
      ;;
  esac
  case "$*" in
    *" ls-remote "*)
      case "$scenario" in
        unavailable) return 41 ;;
        malformed) printf 'malformed fixture reply\n'; return 0 ;;
      esac
      ;;
  esac
  command git "$@"
}

remote="$sandbox/remote"
command git init -q --bare "$remote"
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
tree="$(command git -C "$remote" mktree </dev/null)"
older="$(command git -C "$remote" commit-tree "$tree" -m older)"
current="$(command git -C "$remote" commit-tree "$tree" -p "$older" -m current)"
candidate="$(command git -C "$remote" commit-tree "$tree" -p "$current" -m candidate)"
command git -C "$remote" update-ref refs/heads/main "$candidate"
mkdir -p "${CHECKOUT%/*}" "$RELEASES_DIR"
command git clone -q --no-checkout "$remote" "$CHECKOUT"
for revision in "$older" "$current" "$candidate"; do
  mkdir "$RELEASES_DIR/$revision"
  printf '%s\n' "$revision" >"$RELEASES_DIR/$revision/build-revision.txt"
done
ln -s "$RELEASES_DIR/$current" "$CURRENT_LINK"
if [[ "$scenario" != first-deploy-unverified ]]; then
  printf '%s\n' "$current" >"$VERIFIED_RELEASE"
  chmod 600 "$VERIFIED_RELEASE"
fi

id() { [[ "$*" == -u ]] && echo 0; }
install() { [[ "$*" == "-d -o root -g root -m 0755 $LOCK_DIR" ]]; }
run_bounded() { shift; "$@"; }
query_service_jobs() { :; }
stat() {
  case "$*" in
    "-c %u:%a -- $VERIFIED_RELEASE") echo '0:600' ;;
    "-c %U:%G "$RELEASES_DIR/*) echo 'root:wiki-arcana' ;;
    *) command stat "$@" ;;
  esac
}
ensure_checkout() { :; }
build_release() {
  printf 'built %s\n' "$1" >>"$sandbox/builds"
  case "$scenario" in
    advance-push|advance-manual)
      local newer
      newer="$(command git -C "$remote" commit-tree "$tree" -p "$candidate" -m newer)"
      command git -C "$remote" update-ref refs/heads/main "$newer"
      ;;
  esac
}
systemctl() {
  [[ "$*" == 'restart wiki-arcana.service' ]] || return 42
  local active
  active="$(basename -- "$(readlink -f -- "$CURRENT_LINK")")"
  printf '%s\n' "$active" >>"$sandbox/restarts"
  if [[ "$scenario" == *-unverified && -n "$fault" && "$active" == "$current" ]]; then return 43; fi
}
curl() {
  local endpoint
  for endpoint; do :; done
  case "$endpoint" in
    http://127.0.0.1:4110/health) echo '{"status":"ok"}' ;;
    http://127.0.0.1:4110/version)
      printf '{"service":"wiki-arcana","revision":"%s"}\n' "$(basename -- "$(readlink -f -- "$CURRENT_LINK")")"
      ;;
    *) return 44 ;;
  esac
  printf '\n200'
}
mktemp() {
  if [[ "$*" == "$VERIFIED_RELEASE.XXXXXX" ]]; then
    case "$fault" in
      allocate)
        if [[ "$scenario" != first-deploy-unverified || -e "$RECOVERY_REQUIRED" ]]; then return 45; fi
        ;;
      write) command mktemp -d "$@"; return ;;
    esac
  fi
  command mktemp "$@"
}
mv() {
  if [[ "${!#}" == "$VERIFIED_RELEASE" && "$fault" == replace ]]; then return 46; fi
  command mv "$@"
}

if [[ "$scenario" == advance-* || "$scenario" == unavailable || "$scenario" == malformed ]]; then
  event=push
  expected=1
  if [[ "$scenario" == advance-push ]]; then expected=76; fi
  if [[ "$scenario" == advance-manual ]]; then event=workflow_dispatch; fi
  result=0
  main deploy "$candidate" "$event" || result=$?
  [[ "$result" == "$expected" && -s "$sandbox/builds" && ! -e "$sandbox/restarts" ]]
  [[ "$(readlink -f -- "$CURRENT_LINK")" == "$RELEASES_DIR/$current" ]]
  [[ "$(cat "$VERIFIED_RELEASE")" == "$current" && ! -e "$RECOVERY_REQUIRED" ]]
  printf '%s refused switch with status %s\n' "$scenario" "$result"
  exit 0
fi

case "$scenario" in
  deploy|first-deploy-unverified) verb=(deploy "$candidate" push); target="$candidate" ;;
  rollback|rollback-unverified) verb=(rollback "$older"); target="$older" ;;
  *) exit 47 ;;
esac
if main "${verb[@]}"; then exit 48; fi
[[ "$(readlink -f -- "$CURRENT_LINK")" == "$RELEASES_DIR/$current" ]]
[[ "$(cat "$VERIFIED_RELEASE")" == "$current" ]]
[[ "$(cat "$sandbox/restarts")" == "$(printf '%s\n%s' "$target" "$current")" ]]
if [[ "$scenario" == *-unverified ]]; then
  [[ -d "$RECOVERY_REQUIRED" ]]
  if main health; then exit 49; fi
  result=0
  status="$(main status)" || result=$?
  [[ "$result" == 1 && "$status" == recovery=required ]]
else
  [[ ! -e "$RECOVERY_REQUIRED" ]]
  main health
fi
printf '%s %s fault kept the previous state\n' "$scenario" "$fault"
fault=''
if [[ "$scenario" == first-deploy-unverified ]]; then
  offline=yes
  verb=(rollback "$current")
  target="$current"
fi
main "${verb[@]}"
[[ "$(readlink -f -- "$CURRENT_LINK")" == "$RELEASES_DIR/$target" ]]
[[ "$(cat "$VERIFIED_RELEASE")" == "$target" && ! -e "$RECOVERY_REQUIRED" ]]
[[ ! -e "$sandbox/network" ]]
printf '%s retry verified the selected release\n' "$scenario"
