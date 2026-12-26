#!/usr/bin/env bash
# Run on the Mac. Packs data for the server WITHOUT WhatsApp sessions or saved API keys,
# encrypted with a passphrase you type. The server links WhatsApp again by QR.
set -euo pipefail
umask 077
SRC="${APEX_HOME:-$HOME/.apex-opportunity-intelligence}"
OUT="${1:-$HOME/apex-backups/apex-cloud-data.tar.gz.enc}"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/data" "$(dirname "$OUT")"
sqlite3 "$SRC/data/platform.db" "VACUUM INTO '$T/data/platform.db'"
sqlite3 "$T/data/platform.db" <<'SQL'
PRAGMA secure_delete=ON;
DELETE FROM auth_state;
DELETE FROM web_sessions;
DELETE FROM settings WHERE key IN ('aiKey','cfToken');
UPDATE accounts SET state='disconnected', phone=NULL;
UPDATE jobs SET status='cancelled', error='not carried to the cloud' WHERE status IN ('queued','paused','sending');
UPDATE settings SET value=json_set(value,'$.emergencyStop',json('true'),'$.autoPublish',json('false'),'$.aiProvider','none') WHERE key='settings';
VACUUM;
SQL
cp -R "$SRC/media" "$T/media"
tar -C "$T" -czf - . | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt ${APEX_PASS_FILE:+-pass "file:$APEX_PASS_FILE"} -out "$OUT"
echo "Wrote $OUT"
