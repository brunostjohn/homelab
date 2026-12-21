#!/usr/bin/env zsh
set -euo pipefail
cd "$(dirname "$0")"

TALOS_VERSION="v1.14.8"
K8S_VERSION="v1.37.1"
VM_IMAGE="factory.talos.dev/nocloud-installer/8dbcc18a2fd8e9650261a40bf8f17f94366a35b44354f6f8753a32d5a621f051:${TALOS_VERSION}"
GPU_IMAGE="factory.talos.dev/metal-installer/83ae6d86fa2905ce11acb0ca81de45526b35dea45c192e55a55e92b5ac1d5b39:${TALOS_VERSION}"

mkdir -p clusterconfig
chmod 700 clusterconfig

if [ ! -f secrets.yaml ]; then
  talosctl gen secrets -o secrets.yaml
  chmod 600 secrets.yaml
  echo "[OK] Generated new Talos secrets.yaml (back this up to Infisical /infra/recovery!)"
fi

for node in t1 t2 t3; do
  talosctl gen config homelab https://10.0.20.10:6443 \
    --with-secrets secrets.yaml \
    --kubernetes-version "${K8S_VERSION}" \
    --install-disk /dev/sda \
    --install-image "${VM_IMAGE}" \
    --additional-sans 10.0.20.10,10.0.20.11,10.0.20.12,10.0.20.13,k8s.infra.zefirsroyal.cloud \
    --with-docs=false --with-examples=false \
    --config-patch @patches/common.yaml \
    --config-patch-control-plane @patches/controlplane.yaml \
    --config-patch-control-plane "@patches/${node}.yaml" \
    --output-types controlplane \
    --output "clusterconfig/homelab-${node}.yaml" \
    --force
  talosctl validate --config "clusterconfig/homelab-${node}.yaml" --mode metal --strict
  echo "[VALID] clusterconfig/homelab-${node}.yaml"
done

talosctl gen config homelab https://10.0.20.10:6443 \
  --with-secrets secrets.yaml \
  --kubernetes-version "${K8S_VERSION}" \
  --install-disk /dev/nvme0n1 \
  --install-image "${GPU_IMAGE}" \
  --with-docs=false --with-examples=false \
  --config-patch @patches/common.yaml \
  --config-patch-worker @patches/t4.yaml \
  --output-types worker \
  --output clusterconfig/homelab-t4.yaml \
  --force
talosctl validate --config clusterconfig/homelab-t4.yaml --mode metal --strict
echo "[VALID] clusterconfig/homelab-t4.yaml"

talosctl gen config homelab https://10.0.20.10:6443 \
  --with-secrets secrets.yaml \
  --output-types talosconfig \
  --output clusterconfig/talosconfig \
  --force
talosctl --talosconfig clusterconfig/talosconfig config endpoint 10.0.20.11 10.0.20.12 10.0.20.13
talosctl --talosconfig clusterconfig/talosconfig config node 10.0.20.11
chmod 600 clusterconfig/talosconfig clusterconfig/homelab-*.yaml
echo "[VALID] clusterconfig/talosconfig ready!"
