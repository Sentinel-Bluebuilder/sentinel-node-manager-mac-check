#!/bin/bash
# app.sh start|stop|restart : the packaged app with its CLI server on. Stops only the pid it started.
set -euo pipefail
PIDF="$RUNNER_TEMP/app.pid"
SOCK="$HOME/.sentinel-node-manager-solana/cli.sock"
APP=$(find "$SRC/release" -maxdepth 2 -name '*.app' | head -1)
start() {
  BIN="$APP/Contents/MacOS/$(defaults read "$APP/Contents/Info" CFBundleExecutable)"
  SNM_AUTO_START_CLI=1 SNM_AUTO_START_CLI_TOKEN=i-understand-this-opens-a-local-control-channel \
    nohup "$BIN" >> "$RUNNER_TEMP/app-stdout.log" 2>&1 &
  echo $! > "$PIDF"
  for i in $(seq 1 60); do
    if [ -S "$SOCK" ]; then echo "app pid $(cat "$PIDF"), socket after $i s"; ls -l "$SOCK"; return 0; fi
    kill -0 "$(cat "$PIDF")" 2>/dev/null || { echo "app exited early"; tail -40 "$RUNNER_TEMP/app-stdout.log"; return 1; }
    sleep 1
  done
  echo "no socket after 60 s"; tail -40 "$RUNNER_TEMP/app-stdout.log"; return 1
}
stop() {
  P=$(cat "$PIDF"); kill -TERM "$P" || true
  for i in $(seq 1 30); do
    kill -0 "$P" 2>/dev/null || { echo "app stopped after $i s"; ls -l "$SOCK" 2>/dev/null && echo "socket file left behind"; return 0; }
    sleep 1
  done
  echo "app ignored TERM for 30 s; killing pid $P"; kill -KILL "$P"
}
case "$1" in
  start) start ;;
  stop) stop ;;
  restart) stop; rm -f "$SOCK"; sleep 2; start ;;
  *) exit 2 ;;
esac
