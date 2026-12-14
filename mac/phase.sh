#!/bin/bash
# phase.sh <name> <latest start, minutes into the job> <command...>
# Runs one phase, keeps its output and exit code, then saves the evidence off the runner.
set -uo pipefail
NAME=$1; LATEST=$2; shift 2
MIN=$(( ($(date +%s) - JOB_T0) / 60 ))
LOG="$RUNNER_TEMP/phase-$NAME.log"
if [ "$MIN" -gt "$LATEST" ]; then
  echo "NOT RUN: $NAME would start at minute $MIN, limit $LATEST" | tee "$LOG"
  rc=99
else
  echo "== $NAME at minute $MIN, $(date -u +%FT%TZ)"
  # STOP_AT (minute of the job): end the command itself, so it lets go of the app's only control socket.
  if [ -n "${STOP_AT:-}" ]; then
    LEFT=$(( STOP_AT * 60 - ($(date +%s) - JOB_T0) )); [ "$LEFT" -gt 5 ] || LEFT=5
    set -- perl -e 'alarm shift; exec @ARGV or die "cannot start: $!\n"' "$LEFT" "$@"
  fi
  "$@" > "$LOG" 2>&1; rc=$?
  grep -oE '(PASS|FAIL|SKIP)  .*' "$LOG" | sed -E 's/  - .*//; s/: .*//' | cut -c1-110 || true
  [ "$rc" -ne 142 ] || echo "STOPPED at minute $STOP_AT: out of time" | tee -a "$LOG"
fi
printf '%s\t%s\tminute %s\t%s\n' "$NAME" "$rc" "$MIN" "$(date -u +%FT%TZ)" >> "$RUNNER_TEMP/phases.txt"
bash mac/save.sh "$NAME"
exit "$rc"
