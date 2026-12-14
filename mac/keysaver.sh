#!/bin/bash
# Every 15 s: when the set of local node keys changes, store it encrypted (private key is not on GitHub).
set -uo pipefail
D="$HOME/Library/Application Support/sentinel-node-manager-solana"
LAST=''
while true; do
  if [ -d "$D/nodes" ]; then
    LIST=$(cd "$D" && find nodes -name '*.json' -path '*/keys/*' 2>/dev/null | sort)
    if [ -n "$LIST" ]; then
      NOW=$(cd "$D" && echo "$LIST" | while IFS= read -r f; do shasum -a 256 "$f"; done | shasum -a 256)
      if [ "$NOW" != "$LAST" ]; then
        F="$RUNNER_TEMP/keys-$(date +%s).cms"
        # Keys are added to earlier ones: a removed node's folder disappears, its key must not.
        mkdir -p "$RUNNER_TEMP/allkeys"; chmod 700 "$RUNNER_TEMP/allkeys"
        (cd "$D" && echo "$LIST" | tar cf - -T -) | tar xf - -C "$RUNNER_TEMP/allkeys"
        if tar czf - -C "$RUNNER_TEMP/allkeys" . | openssl cms -encrypt -binary -aes256 -outform DER -out "$F" mac/backup-cert.pem \
          && gh release upload "run-$GITHUB_RUN_ID" "$F" --clobber > /dev/null; then
          LAST=$NOW; echo "$(date -u +%FT%TZ) saved $(basename "$F"), $(echo "$LIST" | wc -l) key file(s)"
        else
          echo "$(date -u +%FT%TZ) WARNING: key backup failed, trying again"
        fi
        rm -f "$F"
      fi
    fi
  fi
  sleep 15
done
