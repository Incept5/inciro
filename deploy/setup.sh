#!/usr/bin/env bash
# Create, or verify, every AWS resource behind https://inciro.incept5.dev
# Safe to re-run: each step is skipped when the resource already exists.
#
# usage: deploy/setup.sh
# needs: aws CLI signed in to the account that owns the incept5.dev Route 53 zone
#
# What it makes (region eu-west-1):
#   1. SES sender identity incept5.dev with DKIM records in Route 53 (sign-in emails come from noreply@incept5.dev)
#   2. IAM role + instance profile "inciro-ec2" that may only send email from noreply@incept5.dev
#   3. an SSH key pair "inciro" (private key saved to ~/.ssh/inciro.pem)
#   4. a security group "inciro": 80 and 443 open, 22 open to this machine's IP only
#   5. one t4g.micro EC2 instance (Amazon Linux 2023, arm64) that installs Node 22 and Caddy at boot
#   6. an Elastic IP for the instance
#   7. an A record inciro.incept5.dev -> that IP (Caddy gets the HTTPS certificate itself)
set -euo pipefail
HOST=${HOST:-inciro.incept5.dev}
ZONE_NAME=${ZONE_NAME:-incept5.dev}
REGION=${REGION:-eu-west-1}
NAME=inciro
HERE="$(cd "$(dirname "$0")" && pwd)"
export AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION
none() { [ -z "$1" ] || [ "$1" = None ]; }

ZONE=$(aws route53 list-hosted-zones --query "HostedZones[?Name=='$ZONE_NAME.'].Id | [0]" --output text)
none "$ZONE" && { echo "no Route 53 zone for $ZONE_NAME" >&2; exit 1; }

echo "# 1 SES sender identity + DKIM"
aws sesv2 get-email-identity --email-identity "$ZONE_NAME" >/dev/null 2>&1 || aws sesv2 create-email-identity --email-identity "$ZONE_NAME" >/dev/null
for T in $(aws sesv2 get-email-identity --email-identity "$ZONE_NAME" --query 'DkimAttributes.Tokens' --output text); do
  aws route53 change-resource-record-sets --hosted-zone-id "$ZONE" --change-batch \
    "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$T._domainkey.$ZONE_NAME.\",\"Type\":\"CNAME\",\"TTL\":300,\"ResourceRecords\":[{\"Value\":\"$T.dkim.amazonses.com\"}]}}]}" >/dev/null
done

echo "# 2 IAM role"
if ! aws iam get-role --role-name "$NAME-ec2" >/dev/null 2>&1; then
  aws iam create-role --role-name "$NAME-ec2" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
fi
aws iam put-role-policy --role-name "$NAME-ec2" --policy-name send-login-email --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"ses:SendEmail\",\"ses:SendRawEmail\"],\"Resource\":\"*\",\"Condition\":{\"StringEquals\":{\"ses:FromAddress\":\"noreply@$ZONE_NAME\"}}}]}"
if ! aws iam get-instance-profile --instance-profile-name "$NAME-ec2" >/dev/null 2>&1; then
  aws iam create-instance-profile --instance-profile-name "$NAME-ec2" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$NAME-ec2" --role-name "$NAME-ec2"
  sleep 10 # IAM is eventually consistent
fi

echo "# 3 key pair"
if ! aws ec2 describe-key-pairs --key-names "$NAME" >/dev/null 2>&1; then
  aws ec2 create-key-pair --key-name "$NAME" --key-type ed25519 --query KeyMaterial --output text > ~/.ssh/inciro.pem
  chmod 600 ~/.ssh/inciro.pem
fi

echo "# 4 security group"
VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=$NAME Name=vpc-id,Values=$VPC --query 'SecurityGroups[0].GroupId' --output text)
if none "$SG"; then
  SG=$(aws ec2 create-security-group --group-name $NAME --description "inciro web" --vpc-id "$VPC" --query GroupId --output text)
  aws ec2 authorize-security-group-ingress --group-id "$SG" --ip-permissions \
    'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]' \
    'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]' >/dev/null
fi
MYIP=$(curl -s https://checkip.amazonaws.com)
aws ec2 authorize-security-group-ingress --group-id "$SG" --protocol tcp --port 22 --cidr "$MYIP/32" >/dev/null 2>&1 || true

echo "# 5 instance"
IID=$(aws ec2 describe-instances --filters Name=tag:Name,Values=$NAME Name=instance-state-name,Values=pending,running,stopped --query 'Reservations[0].Instances[0].InstanceId' --output text)
if none "$IID"; then
  AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
  IID=$(aws ec2 run-instances --image-id "$AMI" --instance-type t4g.micro --key-name $NAME --security-group-ids "$SG" \
    --iam-instance-profile Name=$NAME-ec2 --user-data "file://$HERE/bootstrap.sh" \
    --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=16,VolumeType=gp3,DeleteOnTermination=false}' \
    --metadata-options HttpTokens=required \
    --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME}]" --query 'Instances[0].InstanceId' --output text)
  aws ec2 wait instance-running --instance-ids "$IID"
fi

echo "# 6 elastic IP"
IP=$(aws ec2 describe-addresses --filters Name=tag:Name,Values=$NAME --query 'Addresses[0].PublicIp' --output text)
if none "$IP"; then
  ALLOC=$(aws ec2 allocate-address --domain vpc --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=$NAME}]" --query AllocationId --output text)
  aws ec2 associate-address --instance-id "$IID" --allocation-id "$ALLOC" >/dev/null
  IP=$(aws ec2 describe-addresses --allocation-ids "$ALLOC" --query 'Addresses[0].PublicIp' --output text)
fi

echo "# 7 DNS"
aws route53 change-resource-record-sets --hosted-zone-id "$ZONE" --change-batch \
  "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$HOST.\",\"Type\":\"A\",\"TTL\":300,\"ResourceRecords\":[{\"Value\":\"$IP\"}]}}]}" >/dev/null

cat <<EOF
instance  $IID ($IP)
site      https://$HOST/   (the first boot takes about 2 minutes)
next      deploy/deploy.sh
EOF
