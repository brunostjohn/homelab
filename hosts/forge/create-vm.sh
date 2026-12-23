#!/usr/bin/env bash
# Declarative Proxmox VE VM creator for `forge` (VMID 110 on s1 / 10.0.0.11)
# Option B "Trusted Devbox": 16 host vCPU, 24 GiB RAM, 160 GiB thin SSD, 10.0.15.20/16
set -euo pipefail

PVE_HOST="${PVE_HOST:-10.0.0.11}"
VMID="${VMID:-110}"
VM_NAME="${VM_NAME:-forge}"
VM_IP="${VM_IP:-10.0.15.20/16}"
VM_GW="${VM_GW:-10.0.0.1}"
VM_DNS="${VM_DNS:-10.0.10.50 10.0.10.52}"
VM_CORES="${VM_CORES:-16}"
VM_MEMORY="${VM_MEMORY:-24576}"
VM_DISK="${VM_DISK:-160G}"
CI_USER="${CI_USER:-bruno}"
SSH_KEY_FILES="${SSH_KEY_FILES:-$HOME/.ssh/id_ed25519.pub $HOME/.ssh/id_rsa.pub}"

SSH_PUBKEYS=""
for f in $SSH_KEY_FILES; do
  if [ -f "$f" ]; then
    SSH_PUBKEYS+="$(cat "$f")"$'\n'
  fi
done
if [ -z "$SSH_PUBKEYS" ]; then
  echo "ERROR: No SSH public keys found in: $SSH_KEY_FILES" >&2
  exit 1
fi

ssh "root@${PVE_HOST}" "bash -s" <<EOF
set -euo pipefail
if qm status ${VMID} >/dev/null 2>&1; then
  echo "VM ${VMID} (${VM_NAME}) already exists on ${PVE_HOST}; skipping creation."
  qm status ${VMID}
  exit 0
fi

IMG_DIR="/var/lib/vz/images"
IMG_FILE="\${IMG_DIR}/noble-server-cloudimg-amd64.img"
mkdir -p "\${IMG_DIR}"
if [ ! -f "\${IMG_FILE}" ]; then
  curl -fL --retry 3 -o "\${IMG_FILE}.tmp" \
    "https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img"
  mv "\${IMG_FILE}.tmp" "\${IMG_FILE}"
fi

qm create ${VMID} \
  --name ${VM_NAME} \
  --description "Dedicated AI agent & build devbox (Option B Trusted Devbox, ${VM_IP%/*})" \
  --ostype l26 \
  --machine q35 \
  --bios ovmf \
  --efidisk0 local-lvm:1,efitype=4m,pre-enrolled-keys=0 \
  --cpu host \
  --sockets 1 \
  --cores ${VM_CORES} \
  --memory ${VM_MEMORY} \
  --balloon 0 \
  --scsihw virtio-scsi-single \
  --net0 virtio,bridge=vmbr0,mtu=1500,queues=4 \
  --serial0 socket \
  --vga serial0 \
  --agent enabled=1,fstrim_cloned_disks=1 \
  --onboot 1

qm importdisk ${VMID} "\${IMG_FILE}" local-lvm --format raw
qm set ${VMID} --scsi0 local-lvm:vm-${VMID}-disk-1,discard=on,iothread=1,ssd=1
qm resize ${VMID} scsi0 ${VM_DISK}
qm set ${VMID} --boot order=scsi0
qm set ${VMID} --ide2 local-lvm:cloudinit

cat <<'KEYS' > /tmp/forge-sshkeys.pub
${SSH_PUBKEYS}
KEYS
qm set ${VMID} \
  --ciuser ${CI_USER} \
  --ciupgrade 0 \
  --sshkeys /tmp/forge-sshkeys.pub \
  --ipconfig0 ip=${VM_IP},gw=${VM_GW} \
  --nameserver "${VM_DNS}" \
  --searchdomain zefirsroyal.cloud
rm -f /tmp/forge-sshkeys.pub

qm start ${VMID}
echo "Started VM ${VMID} (${VM_NAME}) at ${VM_IP%/*}"
EOF
