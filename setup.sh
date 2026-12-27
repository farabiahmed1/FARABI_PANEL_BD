#!/bin/sh
# run once as root on the server
apt-get install -y unzip python3 python3-venv
npm install -g n
for v in 20 22 23; do n download $v; done

# keep the panel running: starts on boot and restarts if it stops
DIR=$(cd "$(dirname "$0")" && pwd)
cat > /etc/systemd/system/farabi-panel.service <<EOF
[Unit]
Description=Farabi Panel
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$DIR
ExecStart=$(command -v node) "$DIR/panel.js"
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable farabi-panel
systemctl restart farabi-panel
