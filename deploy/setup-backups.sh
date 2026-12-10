#!/usr/bin/env bash
# Create, or verify, the Inciro backups. Safe to re-run (it also updates the scripts on the server).
#
# usage: ALERT_EMAIL=someone@incept5.com deploy/setup-backups.sh
# needs: the same aws sign-in and SSH key as deploy/setup.sh
#
# What it makes:
#   1. a private S3 bucket in eu-west-2 (London; the server is in eu-west-1, Ireland) with versioning
#      and Object Lock: each backup is kept for at least 30 days and nobody, including the server, can
#      delete or change it in that time. Board backups expire after 90 days; images are kept.
#   2. permission for the server to add backups and read them; it has no permission to delete
#   3. a daily snapshot of the server's disk at 03:00 UTC, 14 kept (Amazon Data Lifecycle Manager)
#   4. on the server, two systemd timers:
#        inciro-backup.timer         every hour: boards to S3, new images to S3
#        inciro-backup-verify.timer  every day 04:30 UTC: download the newest backup, start a second
#                                    Inciro on it, open every board; email ALERT_EMAIL if anything fails
set -euo pipefail
: "${ALERT_EMAIL:?set ALERT_EMAIL to the address that gets an email when a backup test fails}"
REGION=${REGION:-eu-west-1}
BACKUP_REGION=${BACKUP_REGION:-eu-west-2}
KEEP_DAYS=${KEEP_DAYS:-90}
LOCK_DAYS=${LOCK_DAYS:-30}
SNAPSHOTS=${SNAPSHOTS:-14}
KEY=${KEY:-~/.ssh/inciro.pem}
NAME=inciro
HERE="$(cd "$(dirname "$0")" && pwd)"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
BUCKET=${BUCKET:-inciro-backups-$ACCOUNT}

echo "# 1 bucket s3://$BUCKET ($BACKUP_REGION)"
if ! aws s3api head-bucket --bucket "$BUCKET" --region "$BACKUP_REGION" 2>/dev/null; then
  aws s3api create-bucket --bucket "$BUCKET" --region "$BACKUP_REGION" \
    --create-bucket-configuration LocationConstraint="$BACKUP_REGION" --object-lock-enabled-for-bucket >/dev/null
fi
aws s3api put-public-access-block --bucket "$BUCKET" --region "$BACKUP_REGION" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket "$BUCKET" --region "$BACKUP_REGION" --versioning-configuration Status=Enabled
aws s3api put-bucket-encryption --bucket "$BUCKET" --region "$BACKUP_REGION" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
aws s3api put-object-lock-configuration --bucket "$BUCKET" --region "$BACKUP_REGION" --object-lock-configuration \
  "{\"ObjectLockEnabled\":\"Enabled\",\"Rule\":{\"DefaultRetention\":{\"Mode\":\"GOVERNANCE\",\"Days\":$LOCK_DAYS}}}"
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --region "$BACKUP_REGION" --lifecycle-configuration "{\"Rules\":[
  {\"ID\":\"board-backups\",\"Status\":\"Enabled\",\"Filter\":{\"Prefix\":\"boards/\"},\"Expiration\":{\"Days\":$KEEP_DAYS},\"NoncurrentVersionExpiration\":{\"NoncurrentDays\":1}},
  {\"ID\":\"reports\",\"Status\":\"Enabled\",\"Filter\":{\"Prefix\":\"reports/\"},\"Expiration\":{\"Days\":$KEEP_DAYS},\"NoncurrentVersionExpiration\":{\"NoncurrentDays\":1}},
  {\"ID\":\"old-image-versions\",\"Status\":\"Enabled\",\"Filter\":{\"Prefix\":\"uploads/\"},\"NoncurrentVersionExpiration\":{\"NoncurrentDays\":$KEEP_DAYS}},
  {\"ID\":\"delete-markers\",\"Status\":\"Enabled\",\"Filter\":{},\"Expiration\":{\"ExpiredObjectDeleteMarker\":true}}]}"

echo "# 2 server permission: add and read backups, never delete"
aws iam put-role-policy --role-name "$NAME-ec2" --policy-name backups --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[
  {\"Effect\":\"Allow\",\"Action\":\"s3:PutObject\",\"Resource\":[\"arn:aws:s3:::$BUCKET/boards/*\",\"arn:aws:s3:::$BUCKET/uploads/*\",\"arn:aws:s3:::$BUCKET/reports/*\"]},
  {\"Effect\":\"Allow\",\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::$BUCKET/*\"},
  {\"Effect\":\"Allow\",\"Action\":\"s3:ListBucket\",\"Resource\":\"arn:aws:s3:::$BUCKET\"}]}"

echo "# 3 daily disk snapshots"
export AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION
IID=$(aws ec2 describe-instances --filters Name=tag:Name,Values=$NAME Name=instance-state-name,Values=running \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
VOL=$(aws ec2 describe-instances --instance-ids "$IID" --query 'Reservations[0].Instances[0].BlockDeviceMappings[0].Ebs.VolumeId' --output text)
aws ec2 create-tags --resources "$VOL" --tags Key=inciro-snapshots,Value=daily Key=Name,Value=$NAME
aws iam get-role --role-name AWSDataLifecycleManagerDefaultRole >/dev/null 2>&1 || aws dlm create-default-role --resource-type snapshot >/dev/null
DLM_ROLE=$(aws iam get-role --role-name AWSDataLifecycleManagerDefaultRole --query Role.Arn --output text)
POLICY='{"ResourceTypes":["VOLUME"],"TargetTags":[{"Key":"inciro-snapshots","Value":"daily"}],"Schedules":[{"Name":"daily","CopyTags":true,
  "TagsToAdd":[{"Key":"Name","Value":"inciro-daily"}],"CreateRule":{"Interval":24,"IntervalUnit":"HOURS","Times":["03:00"]},"RetainRule":{"Count":'$SNAPSHOTS'}}]}'
PID=$(aws dlm get-lifecycle-policies --query "Policies[?Description=='inciro daily snapshots'].PolicyId | [0]" --output text)
if [ -z "$PID" ] || [ "$PID" = None ]; then
  aws dlm create-lifecycle-policy --description "inciro daily snapshots" --state ENABLED \
    --execution-role-arn "$DLM_ROLE" --policy-details "$POLICY" >/dev/null
else
  aws dlm update-lifecycle-policy --policy-id "$PID" --state ENABLED --execution-role-arn "$DLM_ROLE" --policy-details "$POLICY"
fi

echo "# 4 install on the server"
IP=$(aws ec2 describe-addresses --filters Name=tag:Name,Values=$NAME --query 'Addresses[0].PublicIp' --output text)
SSH="ssh -i $KEY -o StrictHostKeyChecking=accept-new ec2-user@$IP"
scp -i "$KEY" -q "$HERE"/backup/inciro-backup.sh "$HERE"/backup/inciro-backup-verify.sh "$HERE"/backup/verify-restore.mjs "ec2-user@$IP:/tmp/"
$SSH sudo bash -s <<EOF
set -euo pipefail
install -d -m 755 /opt/inciro-backup
install -m 755 /tmp/inciro-backup.sh /tmp/inciro-backup-verify.sh /opt/inciro-backup/
install -m 644 /tmp/verify-restore.mjs /opt/inciro-backup/
rm -f /tmp/inciro-backup.sh /tmp/inciro-backup-verify.sh /tmp/verify-restore.mjs
cat > /etc/inciro-backup.env <<ENV
BUCKET=$BUCKET
BACKUP_REGION=$BACKUP_REGION
ALERT_EMAIL=$ALERT_EMAIL
SES_REGION=$REGION
MAIL_FROM_ADDR=noreply@incept5.dev
ENV
chmod 600 /etc/inciro-backup.env

cat > /etc/systemd/system/inciro-backup.service <<'UNIT'
[Unit]
Description=Inciro backup to S3
After=network-online.target
[Service]
Type=oneshot
ExecStart=/opt/inciro-backup/inciro-backup.sh
UNIT
cat > /etc/systemd/system/inciro-backup.timer <<'UNIT'
[Unit]
Description=Inciro backup every hour
[Timer]
OnCalendar=hourly
RandomizedDelaySec=120
Persistent=true
[Install]
WantedBy=timers.target
UNIT
cat > /etc/systemd/system/inciro-backup-verify.service <<'UNIT'
[Unit]
Description=Inciro restore test of the newest backup
After=network-online.target
[Service]
Type=oneshot
ExecStart=/opt/inciro-backup/inciro-backup-verify.sh
UNIT
cat > /etc/systemd/system/inciro-backup-verify.timer <<'UNIT'
[Unit]
Description=Inciro restore test every day
[Timer]
OnCalendar=*-*-* 04:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now inciro-backup.timer inciro-backup-verify.timer
echo "## first backup"
systemctl start inciro-backup.service
journalctl -u inciro-backup.service -n 3 --no-pager -o cat
echo "## first restore test"
systemctl start inciro-backup-verify.service || true
journalctl -u inciro-backup-verify.service -n 3 --no-pager -o cat
systemctl is-failed --quiet inciro-backup-verify.service && { echo "RESTORE TEST FAILED"; exit 1; }
systemctl list-timers 'inciro-*' --no-pager
EOF
echo "done: backups go to s3://$BUCKET; the last test report is s3://$BUCKET/reports/latest.json"
