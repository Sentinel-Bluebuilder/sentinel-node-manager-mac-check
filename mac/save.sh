#!/bin/bash
# save.sh <label> : the logs, encrypted for the key holder, as a file of this run's release.
set -uo pipefail
rm -rf out; node mac/collect.mjs > /dev/null || { echo "collect failed"; exit 0; }
F="$RUNNER_TEMP/evidence-$(date +%s)-$1.cms"
tar czf - out | openssl cms -encrypt -binary -aes256 -outform DER -out "$F" mac/backup-cert.pem \
  && gh release upload "run-$GITHUB_RUN_ID" "$F" --clobber > /dev/null && echo "saved $(basename "$F")" || echo "WARNING: evidence upload failed"
rm -rf "$F" out
exit 0
