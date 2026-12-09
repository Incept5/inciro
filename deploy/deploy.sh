#!/usr/bin/env bash
# Build Inciro and ship it to the EC2 instance made by deploy/setup.sh.
# usage: deploy/deploy.sh
set -euo pipefail
HOST=${HOST:-inciro.incept5.dev}
KEY=${KEY:-~/.ssh/inciro.pem}
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
IP=$(aws ec2 describe-addresses --region eu-west-1 --filters Name=tag:Name,Values=inciro --query 'Addresses[0].PublicIp' --output text)
SSH="ssh -i $KEY -o StrictHostKeyChecking=accept-new ec2-user@$IP"

npm run build
until $SSH test -x /opt/node/bin/node; do echo "waiting for first boot to finish..."; sleep 10; done
rsync -az --delete -e "ssh -i $KEY" dist dist-server "ec2-user@$IP:/opt/inciro/"
$SSH sudo systemctl restart inciro
sleep 2
curl -fsS "https://$HOST/healthz" && echo " deployed https://$HOST/" || echo "app restarted; HTTPS may need a minute for the first certificate"
