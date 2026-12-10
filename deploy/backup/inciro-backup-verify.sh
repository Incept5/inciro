#!/bin/bash
# Daily restore test of the newest backup (runs on the server under systemd: inciro-backup-verify.timer).
# It downloads the backup from S3 into an empty folder, checks it, starts a second copy of Inciro
# on it, and opens every board. The result goes to s3://$BUCKET/reports/. A failure sends an email.
set -uo pipefail
. /etc/inciro-backup.env   # BUCKET, BACKUP_REGION, ALERT_EMAIL, SES_REGION, MAIL_FROM_ADDR
DATA=${DATA_DIR:-/var/lib/inciro}
NODE=${NODE:-/opt/node/bin/node}
BUNDLE=${BUNDLE:-/opt/inciro/dist-server/index.mjs}
HERE="$(cd "$(dirname "$0")" && pwd)"
MAX_AGE_HOURS=${MAX_AGE_HOURS:-3}
export AWS_REGION=$BACKUP_REGION AWS_DEFAULT_REGION=$BACKUP_REGION
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
DAY=$(date -u +%Y-%m-%d)
KEY=none

report() { # status, detail json
  printf '{"time":"%s","status":"%s","backup":"%s","result":%s}\n' "$(date -u +%FT%TZ)" "$1" "$KEY" "$2" > "$TMP/report.json"
  aws s3 cp "$TMP/report.json" "s3://$BUCKET/reports/$DAY.json" --only-show-errors || true
  aws s3 cp "$TMP/report.json" "s3://$BUCKET/reports/latest.json" --only-show-errors || true
  cat "$TMP/report.json"
}
fail() {
  local msg="$1" detail="${2:-null}"
  report fail "{\"error\":$(printf '%s' "$msg" | "$NODE" -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(0,"utf8")))'),\"detail\":$detail}"
  if [ -n "${ALERT_EMAIL:-}" ]; then
    MSG="$msg" KEY="$KEY" BUCKET="$BUCKET" DAY="$DAY" "$NODE" -e '
      const e = process.env;
      const text = `The daily restore test of the Inciro backup failed on ${e.DAY}.\n\nReason: ${e.MSG}\nBackup: ${e.KEY}\nBucket: ${e.BUCKET}\nReport: s3://${e.BUCKET}/reports/${e.DAY}.json\n\nTo run the test again, on the server: sudo systemctl start inciro-backup-verify\n`;
      console.log(JSON.stringify({ Simple: { Subject: { Data: "Inciro backup test FAILED" }, Body: { Text: { Data: text } } } }));
    ' > "$TMP/mail.json"
    aws sesv2 send-email --region "$SES_REGION" --from-email-address "$MAIL_FROM_ADDR" \
      --destination "ToAddresses=$ALERT_EMAIL" --content "file://$TMP/mail.json" >/dev/null \
      || echo "could not send the alert email" >&2
  fi
  echo "BACKUP TEST FAILED: $msg" >&2
  exit 1
}

# 1. the newest backup exists and is recent
LINE=$(aws s3api list-objects-v2 --bucket "$BUCKET" --prefix boards/ \
  --query 'sort_by(Contents, &LastModified)[-1].[Key, LastModified]' --output text 2>&1) || fail "cannot list backups: $LINE"
KEY=$(echo "$LINE" | cut -f1)
WHEN=$(echo "$LINE" | cut -f2)
[ -n "$KEY" ] && [ "$KEY" != None ] || fail "no backups in the bucket"
AGE_H=$(( ( $(date -u +%s) - $(date -u -d "$WHEN" +%s) ) / 3600 ))
[ "$AGE_H" -lt "$MAX_AGE_HOURS" ] || fail "the newest backup is $AGE_H hours old (the hourly backup is not running)"

# 2. download it and check its fingerprint
aws s3 cp "s3://$BUCKET/$KEY" "$TMP/data.tar.gz" --only-show-errors || fail "cannot download $KEY"
WANT=$(aws s3api head-object --bucket "$BUCKET" --key "$KEY" --query 'Metadata.sha256' --output text)
GOT=$(sha256sum "$TMP/data.tar.gz" | cut -d' ' -f1)
[ "$WANT" = "$GOT" ] || fail "fingerprint does not match (stored $WANT, downloaded $GOT)"

# 3. unpack it into an empty folder
mkdir -p "$TMP/data/uploads"
tar -xzf "$TMP/data.tar.gz" -C "$TMP/data" || fail "the archive does not unpack"
[ -s "$TMP/data/secret" ] || fail "the session secret is missing from the backup"

# 4. every live board that existed at backup time is in the backup
BACKUP_EPOCH=$(date -u -d "$WHEN" +%s)
for f in "$DATA"/boards/*.json; do
  [ -e "$f" ] || continue
  # a board is "new" if its file was created after the backup; created time is not kept, so use the
  # board's own createdAt from its file
  CREATED=$("$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Math.floor(d.meta.createdAt/1000))' "$f" 2>/dev/null || echo 0)
  if [ "$CREATED" -lt "$((BACKUP_EPOCH - 120))" ] && [ ! -e "$TMP/data/boards/$(basename "$f")" ]; then
    fail "live board $(basename "$f") is missing from the backup"
  fi
done

# 5. the list of backed-up images
aws s3 ls "s3://$BUCKET/uploads/" 2>/dev/null | awk '{print $4}' > "$TMP/uploads.txt"

# 6. run Inciro on the restored data and open every board
RESULT=$("$NODE" "$HERE/verify-restore.mjs" "$TMP/data" "$BUNDLE" "$TMP/uploads.txt")
CODE=$?
[ -n "$RESULT" ] || RESULT=null
[ $CODE -eq 0 ] || fail "the restored copy of Inciro did not pass" "$RESULT"
report ok "$RESULT"
