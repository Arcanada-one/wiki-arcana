#!/usr/bin/env bash
set -euo pipefail

if [[ "${FIXTURE_WORKER:-}" == yes ]]; then
  # shellcheck source=/dev/null
  source deploy/broker/wiki-arcana-deploy
  export PATH="$WIKI_ARCANA_BROKER_TEST_ROOT/bin:$PATH"
  id() { [[ "$*" == -u ]] && echo 0; }
  install() { [[ "$*" == "-d -o root -g root -m 0755 $LOCK_DIR" ]]; }
  stat() {
    case "$*" in
      "-c %U:%G $CHECKOUT") echo 'root:root' ;;
      "-c %u:%a -- $VERIFIED_RELEASE") echo '0:600' ;;
      "-c %U:%G $RELEASES_DIR/"*) echo 'root:wiki-arcana' ;;
      *) return 42 ;;
    esac
  }
  build_release() { printf '%s\n' "$1" >>"$FIXTURE_STATE/builds"; }
  systemctl() { printf '%s\n' "$*" >>"$FIXTURE_STATE/restarts"; }
  curl() {
    case "${!#}" in
      */health) printf '{"status":"ok"}' ;;
      */version) printf '{"service":"wiki-arcana","revision":"%s"}' "$(basename -- "$(readlink -f -- "$CURRENT_LINK")")" ;;
      *) return 43 ;;
    esac
    printf '\n200'
  }
  main "$@"
  exit
fi

scenario="$1"
sandbox="$(mktemp -d)"
worker=''
reaped=false
cleanup() {
  if [[ -n "$worker" ]]; then
    kill -TERM "$worker" 2>/dev/null || true
    wait "$worker" || true
  fi
  if [[ "$reaped" == false && -s "$sandbox/var/remote-pids" ]]; then
    read -r remote_pid child_pid <"$sandbox/var/remote-pids"
    kill -KILL "$remote_pid" "$child_pid" 2>/dev/null || true
  fi
  rm -rf -- "$sandbox"
}
trap cleanup EXIT
export WIKI_ARCANA_BROKER_TEST_ROOT="$sandbox" FIXTURE_STATE="$sandbox/var"
export WIKI_ARCANA_BROKER_TEST_DEADLINE=2
export FIXTURE_REAL_GIT
FIXTURE_REAL_GIT="$(command -v git)"
export HANG_PHASE=ls-remote
if [[ "$scenario" == fetch ]]; then export HANG_PHASE=fetch; fi
if [[ "$scenario" == interrupted ]]; then export WIKI_ARCANA_BROKER_TEST_DEADLINE=15; fi
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
mkdir -p "$sandbox/bin" "$FIXTURE_STATE"
remote="$sandbox/remote"
command git init --bare -q "$remote"
tree="$(command git -C "$remote" mktree </dev/null)"
older="$(command git -C "$remote" commit-tree "$tree" -m older)"
current="$(command git -C "$remote" commit-tree "$tree" -p "$older" -m current)"
candidate="$(command git -C "$remote" commit-tree "$tree" -p "$current" -m candidate)"
command git -C "$remote" update-ref refs/heads/main "$candidate"
command git clone -q --no-checkout "$remote" "$FIXTURE_STATE/repo"
release_root="$sandbox/apps/wiki-arcana"
for revision in "$older" "$current" "$candidate"; do
  mkdir -p "$release_root/releases/$revision"
  printf '%s\n' "$revision" >"$release_root/releases/$revision/build-revision.txt"
done
ln -s "$release_root/releases/$current" "$release_root/current"
if [[ "$scenario" != tip-unrecorded ]]; then
  printf '%s\n' "$current" >"$FIXTURE_STATE/verified-release"
  chmod 600 "$FIXTURE_STATE/verified-release"
fi
: >"$FIXTURE_STATE/restarts"

cat >"$sandbox/bin/git" <<'GIT'
#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " == *" ${HANG_PHASE} "* ]]; then
  trap '' TERM
  sleep 300 &
  printf '%s %s\n' "$$" "$!" >>"$FIXTURE_STATE/remote-pids"
  wait
fi
exec "$FIXTURE_REAL_GIT" "$@"
GIT
chmod 700 "$sandbox/bin/git"

FIXTURE_WORKER=yes bash "$0" deploy "$candidate" push >"$sandbox/deploy.log" 2>&1 &
worker=$!
for (( tick=0; tick<500; tick++ )); do
  [[ ! -s "$FIXTURE_STATE/remote-pids" ]] || break
  kill -0 "$worker"
  sleep .02
done
[[ -s "$FIXTURE_STATE/remote-pids" ]]
if flock -n "$FIXTURE_STATE" true; then
  echo 'concurrent invocation could take the deployment lock' >&2
  exit 1
fi
if [[ "$scenario" == interrupted ]]; then kill -TERM "$worker"; fi
result=0
wait "$worker" || result=$?
worker=''
cat "$sandbox/deploy.log"
[[ "$result" == 1 ]]
if [[ "$scenario" == interrupted ]]; then
  grep -Fq 'Broker command wait interrupted' "$sandbox/deploy.log"
else
  grep -Fq 'Broker command deadline expired' "$sandbox/deploy.log"
fi
read -r remote_pid child_pid <"$FIXTURE_STATE/remote-pids"
if kill -0 "$remote_pid" 2>/dev/null || kill -0 "$child_pid" 2>/dev/null; then
  echo 'remote process still exists after the broker returned' >&2
  exit 1
fi
reaped=true
[[ "$(readlink -f -- "$release_root/current")" == "$release_root/releases/$current" ]]
[[ ! -s "$FIXTURE_STATE/restarts" && ! -e "$FIXTURE_STATE/recovery-required" ]]
[[ -z "$(compgen -G "$FIXTURE_STATE/.live-tip.*")" && ! -e "$sandbox/lock" ]]
if [[ "$scenario" == tip-unrecorded ]]; then
  [[ ! -e "$FIXTURE_STATE/verified-release" ]]
else
  [[ "$(cat "$FIXTURE_STATE/verified-release")" == "$current" ]]
fi
if [[ "$scenario" == fetch ]]; then
  [[ ! -e "$FIXTURE_STATE/builds" ]]
else
  [[ "$(cat "$FIXTURE_STATE/builds")" == "$candidate" ]]
fi
flock -n "$FIXTURE_STATE" true
echo "$scenario left link, ledger, restart count and fence unchanged and reaped both processes"

# The same Git stub remains ready to hang. Rollback must make no remote call.
FIXTURE_WORKER=yes bash "$0" rollback "$older"
[[ "$(wc -l <"$FIXTURE_STATE/remote-pids")" == 1 ]]
[[ "$(readlink -f -- "$release_root/current")" == "$release_root/releases/$older" ]]
[[ "$(cat "$FIXTURE_STATE/verified-release")" == "$older" ]]
[[ "$(wc -l <"$FIXTURE_STATE/restarts")" == 1 ]]
echo 'offline rollback succeeded while the remote fixture remained unavailable'
