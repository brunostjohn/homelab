#!/usr/bin/env bash
# Two-Stage UniFi UPS 2U Graceful Shutdown Script (runs on Liferaft Pis via nut-client)
# Stage 1 (<=45% battery or >=3m on battery): Shut down s7 + Proxmox s1/s2/s3 (VMs + TrueNAS)
# Stage 2 (<=15% battery or NUT LB flag):     Cleanly poweroff both PoE Liferaft Pis
set -euo pipefail

source /etc/liferaft/secrets.env
STAGE="${1:-stage1}"

notify_discord() {
  local msg="$1"
  curl -fsSL -H "Content-Type: application/json" \
    -d "{\"content\":\"⚡ **UPS POWER ALERT (${STAGE})**: ${msg}\"}" \
    "${DISCORD_CRITICAL_WEBHOOK}" || true
}

if [[ "$STAGE" == "stage1" ]]; then
  # Only the active VRRP MASTER runs Stage 1 cluster shutdown to avoid duplicate commands
  if ! ip -4 addr show | grep -q "10.0.10.50/"; then
    exit 0
  fi
  notify_discord "On battery threshold reached! Gracefully shutting down bare-metal s7 (t4) and Proxmox hosts s1, s2, s3 (Talos VMs + TrueNAS). Network + Liferaft Pis remain online."

  # 1. Shut down bare-metal Talos GPU node t4 (s7) cleanly
  if command -v talosctl >/dev/null 2>&1 && [[ -f /etc/liferaft/talosconfig ]]; then
    talosctl --talosconfig /etc/liferaft/talosconfig shutdown --nodes 10.0.20.14 || true
  fi

  # 2. Gracefully shut down Proxmox nodes (PVE guest-agent halts Talos VMs & claw first, then TrueNAS, then host)
  for entry in "s1:10.0.0.11" "s2:10.0.0.12" "s3:10.0.0.13"; do
    node="${entry%%:*}"
    ip="${entry#*:}"
    curl -k -fsSL -X POST \
      -H "Authorization: PVEAPIToken=${PVE_UPS_SHUTDOWN_TOKEN}" \
      "https://${ip}:8006/api2/json/nodes/${node}/status" \
      -d "command=shutdown" || true
  done
elif [[ "$STAGE" == "stage2" ]]; then
  notify_discord "UPS battery critical (<=15% / LB)! Gracefully powering off PoE Liferaft host $(hostname) before PoE cut."
  sleep 3
  systemctl poweroff
fi
