#!/bin/bash
# yana-job state <id>...: a line for each background job that yana-run left running: its id, how it is (running, done,
# timedout, stopped, toolarge, or lost when nothing is known of it: the computer restarted), its exit code and the size
# of its output. yana-job read <id> <bytes>: that line, then the end of its output. yana-job remove <id>...: deletes
# what is kept of jobs that ended.
runs=/tmp/.yana-runs
op="$1"; shift
state() {
  local how=lost code size
  code=$(cat "$runs/$1.code" 2>/dev/null)
  if [ -z "$code" ] && kill -0 "$(cat "$runs/$1.keeper" 2>/dev/null)" 2>/dev/null; then how=running
  else
    # It may have ended between the two looks.
    code=$(cat "$runs/$1.code" 2>/dev/null)
    [ -n "$code" ] && how=$(cat "$runs/$1.why" 2>/dev/null || echo done)
  fi
  size=$(stat -c %s "$runs/$1.out" 2>/dev/null)
  echo "$1 $how ${code:-0} ${size:-0}"
}
case "$op" in
  state) for id in "$@"; do state "$id"; done ;;
  read) state "$1"; tail -c "$2" "$runs/$1.out" 2>/dev/null ;;
  remove) for id in "$@"; do [ -e "$runs/$id.code" ] && rm -f "$runs/$id".*; done ;;
esac
exit 0
