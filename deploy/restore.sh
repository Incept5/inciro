#!/usr/bin/env bash
# Restore Inciro boards from the S3 backup (made by deploy/setup-backups.sh).
#
# usage:
#   deploy/restore.sh                         list the last 48 backups
#   deploy/restore.sh <backup> --board <id>   put back one board from that backup (others are not touched)
#   deploy/restore.sh <backup> --all          put back every board (the current ones are kept on the
#                                             server in /var/lib/inciro/before-restore-<time>/)
# <backup> is a name from the list, for example boards/2026-12-10T1400Z.tar.gz
set -euo pipefail
KEY=${KEY:-~/.ssh/inciro.pem}
IP=$(aws ec2 describe-addresses --region eu-west-1 --filters Name=tag:Name,Values=inciro --query 'Addresses[0].PublicIp' --output text)
SSH="ssh -i $KEY -o StrictHostKeyChecking=accept-new ec2-user@$IP"

if [ $# -eq 0 ]; then
  $SSH 'sudo bash -c ". /etc/inciro-backup.env; aws s3 ls s3://\$BUCKET/boards/ --region \$BACKUP_REGION | tail -48"'
  exit 0
fi
BACKUP=$1; MODE=${2:-}; BOARD=${3:-}
[[ "$BACKUP" =~ ^boards/[0-9TZ:-]+\.tar\.gz$ ]] || { echo "not a backup name: $BACKUP" >&2; exit 1; }
case "$MODE" in
  --board) [[ "$BOARD" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "give a board id after --board" >&2; exit 1; } ;;
  --all) ;;
  *) echo "say --board <id> or --all" >&2; exit 1 ;;
esac
read -r -p "Restore $([ "$MODE" = --all ] && echo 'ALL boards' || echo "board $BOARD") from $BACKUP on the live server? [y/N] " ok
[ "$ok" = y ] || exit 1

$SSH sudo bash -s -- "$BACKUP" "$MODE" "$BOARD" <<'EOF'
set -euo pipefail
. /etc/inciro-backup.env
BACKUP=$1 MODE=$2 BOARD=$3
DATA=/var/lib/inciro
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
aws s3 cp "s3://$BUCKET/$BACKUP" "$TMP/data.tar.gz" --region "$BACKUP_REGION" --only-show-errors
WANT=$(aws s3api head-object --bucket "$BUCKET" --key "$BACKUP" --region "$BACKUP_REGION" --query Metadata.sha256 --output text)
[ "$WANT" = "$(sha256sum "$TMP/data.tar.gz" | cut -d' ' -f1)" ] || { echo "fingerprint does not match: stop"; exit 1; }
mkdir "$TMP/x" && tar -xzf "$TMP/data.tar.gz" -C "$TMP/x"
SAVE="$DATA/before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
systemctl stop inciro   # it saves every open board before it stops
mkdir -p "$SAVE"
if [ "$MODE" = --all ]; then
  mv "$DATA/boards" "$SAVE/boards"
  cp -a "$TMP/x/boards" "$DATA/boards"
else
  F="$TMP/x/boards/$BOARD.json"
  [ -e "$F" ] || F="$TMP/x/boards/$BOARD.json.deleted"
  [ -e "$F" ] || { systemctl start inciro; echo "board $BOARD is not in $BACKUP"; exit 1; }
  cp -a "$DATA/boards/$BOARD.json" "$SAVE/" 2>/dev/null || true
  rm -f "$DATA/boards/$BOARD.json.deleted"
  cp -a "$F" "$DATA/boards/$BOARD.json"
fi
# images the restored boards use
aws s3 sync "s3://$BUCKET/uploads/" "$DATA/uploads/" --region "$BACKUP_REGION" --only-show-errors --size-only
chown -R inciro:inciro "$DATA"
systemctl start inciro
echo "restored; the boards from before are in $SAVE"
EOF
