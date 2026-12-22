#!/usr/bin/env bash
# Continuous NUT Watchdog for UniFi UPS 2U (ups@10.0.69.67) on Liferaft Pis
# Polls NUT every 15s over SSL and triggers two-stage graceful shutdown:
#   Stage 1: On Battery AND (battery.charge <= 45% OR on-battery >= 180s) -> shutdown t4 + Proxmox s1/s2/s3
#   Stage 2: (On Battery AND battery.charge <= 15%) OR LB flag           -> poweroff PoE Liferaft Pi
set -euo pipefail

UPS_TARGET="${UPS_TARGET:-ups@10.0.69.67}"
POLL_INTERVAL="${POLL_INTERVAL:-15}"
STAGE1_CHARGE="${STAGE1_CHARGE:-45}"
STAGE1_SECONDS="${STAGE1_SECONDS:-180}"
STAGE2_CHARGE="${STAGE2_CHARGE:-15}"
SHUTDOWN_SCRIPT="/opt/liferaft/ups-shutdown.sh"

source /etc/liferaft/secrets.env

on_batt_since=0
stage1_fired=0
stage2_fired=0
last_status=""

notify_discord() {
  local msg="$1"
  curl -fsSL -m 10 -H "Content-Type: application/json" \
    -d "{\"content\":\"⚡ **UPS STATUS**: ${msg}\"}" \
    "${DISCORD_CRITICAL_WEBHOOK}" >/dev/null 2>&1 || true
}

echo "Starting Liferaft UPS Watchdog for ${UPS_TARGET} (Stage1<=${STAGE1_CHARGE}%/${STAGE1_SECONDS}s, Stage2<=${STAGE2_CHARGE}%/LB)"

while true; do
  if output=$(upsc "${UPS_TARGET}" 2>/dev/null); then
    status=$(echo "$output" | awk -F': ' '/^ups\.status:/ {print $2}')
    charge=$(echo "$output" | awk -F': ' '/^battery\.charge:/ {print int($2)}')
    runtime=$(echo "$output" | awk -F': ' '/^battery\.runtime:/ {print int($2)}')
    load=$(echo "$output" | awk -F': ' '/^ups\.load:/ {print $2}')

    if [[ "$status" != "$last_status" ]]; then
      echo "$(date -Is) UPS status transition: '${last_status:-INIT}' -> '${status}' (charge=${charge}%, load=${load}%, runtime=${runtime}s)"
      if [[ -n "$last_status" ]] && ip -4 addr show | grep -q "10.0.10.50/"; then
        if [[ "$status" == *OB* && "$last_status" != *OB* ]]; then
          notify_discord "Mains power LOST — UPS on battery! Charge: **${charge}%**, Load: **${load}%**, Est. runtime: **${runtime}s**. Stage 1 cluster shutdown triggers at <=${STAGE1_CHARGE}% or ${STAGE1_SECONDS}s."
        elif [[ "$status" == *OL* && "$last_status" == *OB* ]]; then
          notify_discord "Mains power RESTORED — UPS back online (OL)! Charge: **${charge}%**, Load: **${load}%**."
        fi
      fi
      last_status="$status"
    fi

    if [[ "$status" == *OB* ]]; then
      now=$(date +%s)
      if (( on_batt_since == 0 )); then
        on_batt_since=$now
      fi
      elapsed=$(( now - on_batt_since ))

      if (( stage1_fired == 0 )) && { (( charge <= STAGE1_CHARGE )) || (( elapsed >= STAGE1_SECONDS )); }; then
        echo "$(date -Is) TRIGGERING STAGE 1 SHUTDOWN (charge=${charge}%, elapsed=${elapsed}s)"
        stage1_fired=1
        "${SHUTDOWN_SCRIPT}" stage1 || true
      fi

      if (( stage2_fired == 0 )) && { (( charge <= STAGE2_CHARGE )) || [[ "$status" == *LB* ]]; }; then
        echo "$(date -Is) TRIGGERING STAGE 2 SHUTDOWN (charge=${charge}%, status=${status})"
        stage2_fired=1
        "${SHUTDOWN_SCRIPT}" stage2 || true
      fi
    elif [[ "$status" == *OL* ]]; then
      on_batt_since=0
      stage1_fired=0
      stage2_fired=0
    fi
  else
    echo "$(date -Is) WARN: unable to query ${UPS_TARGET}"
  fi

  sleep "${POLL_INTERVAL}"
done
