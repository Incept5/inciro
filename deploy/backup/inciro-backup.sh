#!/bin/bash
# Hourly backup of Inciro to S3 (runs on the server under systemd: inciro-backup.timer).
#  - boards: one tar.gz of /var/lib/inciro (boards, deleted boards, the session secret), without images
#  - images: copied one by one; they never change after upload, so only new ones are sent
# The bucket has versioning and Object Lock: this server can add backups but cannot delete or change them.
set -euo pipefail
. /etc/inciro-backup.env   # BUCKET, BACKUP_REGION
DATA=${DATA_DIR:-/var/lib/inciro}
export AWS_REGION=$BACKUP_REGION AWS_DEFAULT_REGION=$BACKUP_REGION
TS=$(date -u +%Y-%m-%dT%H%M%SZ)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# The app saves each board as a temp file, then renames it, so every file tar reads is complete.
tar -C "$DATA" --exclude='*.tmp' --exclude='uploads' -czf "$TMP/data.tar.gz" .
tar -tzf "$TMP/data.tar.gz" >/dev/null
SHA=$(sha256sum "$TMP/data.tar.gz" | cut -d' ' -f1)
BOARDS=$(find "$DATA/boards" -maxdepth 1 -name '*.json' | wc -l)

aws s3 cp "$TMP/data.tar.gz" "s3://$BUCKET/boards/$TS.tar.gz" --only-show-errors \
  --metadata "sha256=$SHA,boards=$BOARDS"
aws s3 sync "$DATA/uploads" "s3://$BUCKET/uploads/" --only-show-errors --size-only

echo "backup ok: boards/$TS.tar.gz boards=$BOARDS sha256=$SHA"
