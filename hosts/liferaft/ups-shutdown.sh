#!/usr/bin/env bash
# Ordered Two-Stage UniFi UPS 2U Graceful Shutdown Script (runs on Liferaft Pis via nut-client)
#
# Stage 1 (<=45% battery or >=3m on battery):
#   Phase 1: Gracefully shut down ALL 4 Talos K8s nodes (t4, t3, t2, t1) + app VMs (claw, forge)
#            and WAIT until all NFS clients are stopped (prevents hung NFS & hard-kills!)
#   Phase 2: Gracefully shut down TrueNAS VMs (s1.truenas VM 100, s3.truenas VM 106) via QGA
#            so ZFS flushes TXGs & cleanly exports pools before hypervisor poweroff
#   Phase 3: Power off Proxmox hosts s1, s2, s3
#
# Stage 2 (<=15% battery or NUT LB flag):
#   Cleanly poweroff both PoE Liferaft Pis before PoE switch drops.
set -euo pipefail

source /etc/liferaft/secrets.env
STAGE="${1:-stage1}"
DRY_RUN="${2:-}"

notify_discord() {
  local msg="$1"
  if [[ "$DRY_RUN" == "--dry-run" ]]; then
    echo "[DRY-RUN] Discord alert (${STAGE}): ${msg}"
    return 0
  fi
  curl -fsSL -m 10 -H "Content-Type: application/json" \
    -d "{\"content\":\"⚡ **UPS POWER ALERT (${STAGE})**: ${msg}\"}" \
    "${DISCORD_CRITICAL_WEBHOOK}" || true
}

pve_api() {
  local method="$1" ip="$2" endpoint="$3"
  shift 3
  curl -k -sS -m 10 -X "${method}" \
    -H "Authorization: PVEAPIToken=${PVE_UPS_SHUTDOWN_TOKEN}" \
    "https://${ip}:8006/api2/json${endpoint}" "$@"
}

pve_vm_status() {
  local ip="$1" node="$2" vmid="$3"
  pve_api GET "${ip}" "/nodes/${node}/qemu/${vmid}/status/current" 2>/dev/null \
    | sed -n 's/.*"status":"\([^"]*\)".*/\1/p' | head -n1
}

wait_vms_stopped() {
  local timeout="$1"
  shift
  local start
  start=$(date +%s)
  while true; do
    local remaining=0
    for spec in "$@"; do
      IFS=':' read -r ip node vmid label <<< "${spec}"
      local st
      st=$(pve_vm_status "${ip}" "${node}" "${vmid}" || echo "unknown")
      if [[ "${st}" != "stopped" && -n "${st}" ]]; then
        remaining=$((remaining + 1))
      fi
    done
    if (( remaining == 0 )); then
      echo "$(date -Is) All target VMs cleanly stopped."
      return 0
    fi
    if (( $(date +%s) - start >= timeout )); then
      echo "$(date -Is) WARN: Timeout (${timeout}s) waiting for ${remaining} VM(s) to stop; proceeding."
      return 0
    fi
    sleep 5
  done
}

if [[ "$STAGE" == "dry-run" || "$DRY_RUN" == "--dry-run" ]]; then
  echo "=== UPS Ordered Shutdown Dry-Run Verification ==="
  echo "1. VRRP MASTER VIP present: $(ip -4 addr show | grep -q '10.0.10.50/' && echo YES || echo NO)"
  echo "2. NUT upsc telemetry (ups@10.0.69.67):"
  upsc ups@10.0.69.67 2>/dev/null | grep -E '^(ups\.status|battery\.charge|battery\.runtime|ups\.load|ups\.model):'
  echo "3. Talos cluster talosctl auth (t1-t4):"
  for tip in 10.0.20.11 10.0.20.12 10.0.20.13 10.0.20.14; do
    tag=$(talosctl --talosconfig /etc/liferaft/talosconfig -n "${tip}" version --short 2>&1 | awk '/Tag:/{print $2; exit}')
    echo "   ${tip}: ${tag:-UNREACHABLE}"
  done
  echo "4. Proxmox API token auth & VM visibility (GET only — zero shutdowns):"
  for entry in "s1:10.0.0.11:100,201,110" "s2:10.0.0.12:202,109" "s3:10.0.0.13:106,203"; do
    IFS=':' read -r node ip vmids <<< "${entry}"
    code=$(curl -k -s -o /dev/null -w '%{http_code}' \
      -H "Authorization: PVEAPIToken=${PVE_UPS_SHUTDOWN_TOKEN}" \
      "https://${ip}:8006/api2/json/nodes/${node}/status")
    echo -n "   ${node} (${ip}): node=HTTP ${code}"
    IFS=',' read -ra ids <<< "${vmids}"
    for vid in "${ids[@]}"; do
      st=$(pve_vm_status "${ip}" "${node}" "${vid}" || echo "n/a")
      echo -n " vm${vid}=${st:-denied}"
    done
    echo
  done
  exit 0
fi

if [[ "$STAGE" == "stage1" ]]; then
  # Only the active VRRP MASTER runs Stage 1 cluster shutdown to avoid duplicate commands
  if ! ip -4 addr show | grep -q "10.0.10.50/"; then
    exit 0
  fi
  notify_discord "On battery threshold reached! Starting **ordered 3-phase graceful shutdown**: (1) Talos K8s t1–t4 + app VMs → (2) TrueNAS s1/s3 ZFS flush → (3) Proxmox hosts s1–s3."

  # Phase 1: Shut down ALL NFS clients first (Talos t4/t3/t2/t1 + claw + forge)
  if command -v talosctl >/dev/null 2>&1 && [[ -f /etc/liferaft/talosconfig ]]; then
    talosctl --talosconfig /etc/liferaft/talosconfig shutdown --nodes 10.0.20.14,10.0.20.13,10.0.20.12,10.0.20.11 || true
  fi
  for spec in "10.0.0.11:s1:110:forge" "10.0.0.12:s2:109:claw" "10.0.0.11:s1:201:t1" "10.0.0.12:s2:202:t2" "10.0.0.13:s3:203:t3"; do
    IFS=':' read -r ip node vmid label <<< "${spec}"
    pve_api POST "${ip}" "/nodes/${node}/qemu/${vmid}/status/shutdown" -d "timeout=75" >/dev/null || true
  done
  wait_vms_stopped 90 \
    "10.0.0.11:s1:201:t1" "10.0.0.12:s2:202:t2" "10.0.0.13:s3:203:t3" \
    "10.0.0.11:s1:110:forge" "10.0.0.12:s2:109:claw"

  # Phase 2: Now that ZERO NFS clients are mounted, cleanly shut down TrueNAS VMs (ZFS TXG flush + clean export)
  for spec in "10.0.0.11:s1:100:s1.truenas" "10.0.0.13:s3:106:s3.truenas"; do
    IFS=':' read -r ip node vmid label <<< "${spec}"
    pve_api POST "${ip}" "/nodes/${node}/qemu/${vmid}/status/shutdown" -d "timeout=90" >/dev/null || true
  done
  wait_vms_stopped 90 "10.0.0.11:s1:100:s1.truenas" "10.0.0.13:s3:106:s3.truenas"

  # Phase 3: Gracefully power off Proxmox hypervisors
  for entry in "s1:10.0.0.11" "s2:10.0.0.12" "s3:10.0.0.13"; do
    node="${entry%%:*}"
    ip="${entry#*:}"
    pve_api POST "${ip}" "/nodes/${node}/status" -d "command=shutdown" >/dev/null || true
  done
elif [[ "$STAGE" == "stage2" ]]; then
  notify_discord "UPS battery critical (<=15% / LB)! Gracefully powering off PoE Liferaft host $(hostname) before PoE cut."
  sleep 3
  systemctl poweroff
fi
