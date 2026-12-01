#!/usr/bin/env bash
set -euo pipefail

fault="$1"
sandbox="$(mktemp -d)"
trap 'rm -rf -- "$sandbox"' EXIT
export WIKI_ARCANA_BROKER_TEST_ROOT="$sandbox"
# shellcheck source=/dev/null
source deploy/broker/wiki-arcana-deploy

candidate=1111111111111111111111111111111111111111
previous=2222222222222222222222222222222222222222
if [[ "$fault" == publish-replacement ]]; then
  # Install an actual approved ancestor in a disposable repository.
  command git init -q "$CHECKOUT"
  tree="$(command git -C "$CHECKOUT" mktree </dev/null)"
  export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
  export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
  candidate="$(command git -C "$CHECKOUT" commit-tree "$tree" -m approved-rollback)"
  previous="$(command git -C "$CHECKOUT" commit-tree "$tree" -p "$candidate" -m current)"
fi
build_path="$BUILD_ROOT/$candidate"
stage_path="$RELEASES_DIR/.staging-$candidate-$$"
release_path="$RELEASES_DIR/$candidate"
mkdir -p "$LOCK_DIR" "$RELEASES_DIR/$previous" "$sandbox/source"
ln -s "$RELEASES_DIR/$previous" "$CURRENT_LINK"
printf '%s\n' "$previous" >"$VERIFIED_RELEASE"
printf 'fixture payload\n' >"$sandbox/source/payload"
case "$fault" in
  current-resolution|publish-replacement|replace)
    mkdir "$release_path"
    printf 'existing release\n' >"$release_path/retained"
    printf '%s\n' "$candidate" >"$release_path/build-revision.txt"
    ;;
esac

fail_at() {
  if [[ "$fault" == "$1" ]]; then
    printf '%s\n' "$1" >>"$sandbox/fault"
    return 74
  fi
}

id() { [[ "$*" == -u ]] && echo 0; }
fetch_commit() { [[ "$1" == "$candidate" ]]; }
last_verified_revision() { [[ "$1" == read-only ]] && cat "$VERIFIED_RELEASE"; }

install() {
  case "${!#}" in
    "$LOCK_DIR") return 0 ;;
    "$BUILD_ROOT") fail_at build-root || return $? ;;
    "$build_path/source") fail_at build-setup || return $? ;;
    "$stage_path") fail_at stage-setup || return $? ;;
    *) return 75 ;;
  esac
  mkdir -p -- "${@:8}"
}

rm() {
  case "${!#}" in
    "$build_path")
      if [[ -f "$build_path/source/build-revision.txt" ]]; then
        fail_at build-cleanup || return $?
      else
        fail_at build-reset || return $?
      fi
      ;;
    "$stage_path") fail_at stage-reset || return $? ;;
  esac
  command rm "$@"
}

git() {
  [[ "$*" == "-C $CHECKOUT archive --format=tar $candidate" ]] || return 75
  tar -cf - -C "$sandbox/source" . || return $?
  # Return failure even though tar received valid bytes.
  fail_at archive
}

runuser() {
  [[ "$*" == "-u $BUILD_USER -- tar -xf - -C $build_path/source" ]] || return 75
  tar "${@:5}" || return $?
  fail_at extract
}

run_bounded() {
  [[ "$1" == "$BUILD_SECONDS" && "${!#}" == "$build_path/source" ]] || return 75
  [[ "$(cat "$build_path/source/payload")" == 'fixture payload' ]] || return 75
  fail_at build || return $?
  printf '%s\n' "$candidate" >"$build_path/source/build-revision.txt"
}

cp() {
  if [[ "$fault" == copy ]]; then
    printf 'partial bytes\n' >"$stage_path/partial" || return $?
    fail_at copy
  else
    command cp "$@"
  fi
}

chown() {
  [[ "$*" == "-R root:wiki-arcana $stage_path" ]] || return 75
  fail_at ownership
}

chmod() {
  [[ "$*" == "-R u=rwX,g=rX,o= $stage_path" ]] || return 75
  fail_at permissions || return $?
  command chmod "$@"
}

readlink() {
  fail_at current-resolution || return $?
  command readlink "$@"
}

mv() {
  [[ "${!#}" == "$release_path" ]] || return 75
  fail_at publish-replacement || return $?
  fail_at publish || return $?
  command mv "$@"
}

python3() {
  if [[ "$fault" == publish-replacement && "${3:-}" == --exchange ]]; then
    [[ -f "$release_path/retained" ]] || return 75
    printf '%s\n' "$fault" >>"$sandbox/fault"
    # Real exchange fails for a missing operand while the approved target exists.
    command python3 "$1" "$2" "$3" "$stage_path.missing" "$5"
  else
    command python3 "$@"
  fi
}

activate_transaction() {
  printf 'reached activation\n' >"$sandbox/activation"
  [[ "$*" == "$candidate push $previous activate_release $release_path" ]]
}

result=0
main deploy "$candidate" push || result=$?
if [[ "$fault" == none || "$fault" == replace ]]; then
  [[ "$result" == 0 && -f "$sandbox/activation" && ! -e "$stage_path" ]]
  [[ "$(cat "$release_path/payload")" == 'fixture payload' ]]
  [[ "$(cat "$release_path/build-revision.txt")" == "$candidate" ]]
  [[ ! -e "$release_path/retained" ]]
  printf 'complete release reached activation\n'
else
  [[ "$(cat "$sandbox/fault")" == "$fault" && "$result" == 1 ]]
  [[ ! -e "$sandbox/activation" && ! -e "$stage_path" && ! -e "$RECOVERY_REQUIRED" ]]
  [[ "$(command readlink -f -- "$CURRENT_LINK")" == "$RELEASES_DIR/$previous" ]]
  [[ "$(cat "$VERIFIED_RELEASE")" == "$previous" ]]
  case "$fault" in
    current-resolution|publish-replacement)
      [[ "$(cat "$release_path/retained")" == 'existing release' ]]
      [[ "$(cat "$release_path/build-revision.txt")" == "$candidate" ]]
      if [[ "$fault" == publish-replacement ]]; then
        command git -C "$CHECKOUT" merge-base --is-ancestor "$candidate" "$previous"
      fi
      ;;
    *) [[ ! -e "$release_path" ]] ;;
  esac
  printf '%s failed before stage publication or activation\n' "$fault"
fi
