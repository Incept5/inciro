#!/bin/bash
# EC2 user-data: runs once at first boot. Installs Node 22 and Caddy, and starts both under systemd.
set -euxo pipefail
NODE_VERSION=v22.22.3
HOST=inciro.incept5.dev

dnf install -y tar xz rsync
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-arm64.tar.xz" | tar -xJ -C /opt
ln -sfn /opt/node-$NODE_VERSION-linux-arm64 /opt/node
curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=arm64" -o /usr/local/bin/caddy
chmod 755 /usr/local/bin/caddy

useradd --system --home /var/lib/inciro --shell /sbin/nologin inciro || true
useradd --system --home /var/lib/caddy --shell /sbin/nologin caddy || true
mkdir -p /opt/inciro /var/lib/inciro /var/lib/caddy /etc/caddy
chown inciro:inciro /var/lib/inciro && chmod 700 /var/lib/inciro
chown caddy:caddy /var/lib/caddy
chown ec2-user:ec2-user /opt/inciro

cat > /etc/inciro.env <<EOF
PORT=8787
DATA_DIR=/var/lib/inciro
STATIC_DIR=/opt/inciro/dist
PUBLIC_URL=https://$HOST
ALLOWED_DOMAIN=incept5.com
SES_REGION=eu-west-1
MAIL_FROM=Inciro <noreply@incept5.dev>
NODE_ENV=production
EOF

cat > /etc/systemd/system/inciro.service <<'EOF'
[Unit]
Description=Inciro whiteboard
After=network-online.target
[Service]
User=inciro
EnvironmentFile=/etc/inciro.env
ExecStart=/opt/node/bin/node /opt/inciro/dist-server/index.mjs
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$HOST {
  encode gzip
  reverse_proxy 127.0.0.1:8787
}
EOF

cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
Description=Caddy
After=network-online.target
[Service]
User=caddy
Environment=XDG_DATA_HOME=/var/lib/caddy XDG_CONFIG_HOME=/var/lib/caddy
ExecStart=/usr/local/bin/caddy run --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
[Install]
WantedBy=multi-user.target
EOF

# Let ec2-user restart the app during deploys
echo 'ec2-user ALL=(root) NOPASSWD: /usr/bin/systemctl restart inciro, /usr/bin/systemctl status inciro' > /etc/sudoers.d/inciro

systemctl daemon-reload
systemctl enable inciro caddy
systemctl start caddy
