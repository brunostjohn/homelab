#!/usr/bin/env bash
# Idempotent provisioning script for `forge` (Option B Trusted Devbox, 10.0.15.20)
# Run locally from the homelab repo root: `./hosts/forge/provision.sh` or `just forge-provision`
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FORGE_HOST="${FORGE_HOST:-bruno@forge.infra.zefirsroyal.cloud}"

echo "==> Waiting for SSH on ${FORGE_HOST}..."
for _ in $(seq 1 30); do
  if ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=3 -o BatchMode=yes "${FORGE_HOST}" "echo ok" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo "==> Syncing declarative config files to ${FORGE_HOST}..."
scp -q "${SCRIPT_DIR}/bazel.bazelrc" "${SCRIPT_DIR}/profile.d-forge" "${SCRIPT_DIR}/devin-worker.service" "${SCRIPT_DIR}/52homelab-unattended" "${FORGE_HOST}:/tmp/"

echo "==> Running idempotent provisioning on ${FORGE_HOST}..."
ssh -o BatchMode=yes "${FORGE_HOST}" 'bash -s' <<'PROVISION_EOF'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

sudo cloud-init status --wait || true
sudo apt-get update -qq
sudo apt-get install -y -qq \
  qemu-guest-agent unattended-upgrades \
  build-essential clang lld lldb cmake ninja-build pkg-config libssl-dev \
  git tmux ripgrep fd-find fzf jq curl wget unzip direnv zstd htop btop \
  ca-certificates gnupg lsb-release apt-transport-https software-properties-common \
  python3 python3-pip python3-venv netcat-openbsd dnsutils iputils-ping

sudo systemctl enable --now qemu-guest-agent
sudo ln -sf /usr/bin/fdfind /usr/local/bin/fd

# Docker CE
if ! command -v docker >/dev/null 2>&1; then
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  sudo chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
sudo usermod -aG docker "$USER"
sudo systemctl enable --now docker

# GitHub CLI
if ! command -v gh >/dev/null 2>&1; then
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg status=none
  sudo chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq gh
fi

# Tailscale & Rex
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sudo sh
fi
sudo systemctl enable --now tailscaled

if ! command -v rex >/dev/null 2>&1; then
  curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sudo sh
fi

# Node.js 22 LTS, Go, Bazelisk, K8s & Homelab CLIs
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null 2>&1
  sudo apt-get install -y -qq nodejs
  sudo corepack enable || true
fi

if [ ! -d /usr/local/go ]; then
  GO_VER=$(curl -fsSL https://go.dev/VERSION?m=text | head -n 1)
  curl -fsSL "https://go.dev/dl/${GO_VER}.linux-amd64.tar.gz" | sudo tar -C /usr/local -xzf -
fi

if ! command -v bazel >/dev/null 2>&1; then
  BAZELISK_VER=$(curl -fsSL https://api.github.com/repos/bazelbuild/bazelisk/releases/latest | jq -r .tag_name)
  sudo curl -fsSL -o /usr/local/bin/bazel "https://github.com/bazelbuild/bazelisk/releases/download/${BAZELISK_VER}/bazelisk-linux-amd64"
  sudo chmod +x /usr/local/bin/bazel
  sudo ln -sf /usr/local/bin/bazel /usr/local/bin/bazelisk
fi

if ! command -v kubectl >/dev/null 2>&1; then
  KUBECTL_VER=$(curl -fsSL https://dl.k8s.io/release/stable.txt)
  sudo curl -fsSL -o /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VER}/bin/linux/amd64/kubectl"
  sudo chmod +x /usr/local/bin/kubectl
fi

if ! command -v helm >/dev/null 2>&1; then
  curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | sudo bash >/dev/null
fi

if ! command -v kustomize >/dev/null 2>&1; then
  KUST_URL=$(curl -fsSL https://api.github.com/repos/kubernetes-sigs/kustomize/releases/latest | jq -r '.assets[] | select(.name | test("linux_amd64\\.tar\\.gz$")) | .browser_download_url' | head -n 1)
  curl -fsSL "$KUST_URL" | sudo tar -C /usr/local/bin -xzf - kustomize
fi

if ! command -v talosctl >/dev/null 2>&1; then
  TALOS_VER=$(curl -fsSL https://api.github.com/repos/siderolabs/talos/releases/latest | jq -r .tag_name)
  sudo curl -fsSL -o /usr/local/bin/talosctl "https://github.com/siderolabs/talos/releases/download/${TALOS_VER}/talosctl-linux-amd64"
  sudo chmod +x /usr/local/bin/talosctl
fi

if ! command -v just >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://just.systems/install.sh | sudo bash -s -- --to /usr/local/bin >/dev/null
fi

# User toolchains & agent CLIs
mkdir -p "$HOME/.local/bin" "$HOME/Projects" "$HOME/.config/bazel" "$HOME/.config/devin" "$HOME/.config/systemd/user"

if ! [ -x "$HOME/.cargo/bin/rustc" ]; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --component clippy,rustfmt,rust-analyzer
fi

if ! [ -x "$HOME/.bun/bin/bun" ]; then
  curl -fsSL https://bun.sh/install | bash
fi

if ! [ -x "$HOME/.local/bin/uv" ]; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi

if ! [ -x "$HOME/.local/bin/t3" ] && ! command -v t3 >/dev/null 2>&1; then
  curl -fsSL https://t3.codes/install.sh | sh
fi

if ! [ -x "$HOME/.capy/bin/capy" ]; then
  curl -fsSL https://downloads.capy.ai/stable/dock/install.sh | sh
fi

if ! [ -x "$HOME/.local/bin/devin" ]; then
  curl -fsSL https://cli.devin.ai/install.sh | bash || true
fi

# Install declarative config files
sudo mv /tmp/bazel.bazelrc /etc/bazel.bazelrc
sudo chown root:root /etc/bazel.bazelrc
sudo chmod 0644 /etc/bazel.bazelrc

sudo mv /tmp/52homelab-unattended /etc/apt/apt.conf.d/52homelab-unattended
sudo chown root:root /etc/apt/apt.conf.d/52homelab-unattended
sudo chmod 0644 /etc/apt/apt.conf.d/52homelab-unattended
sudo tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null <<'AUTOUPG'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Download-Upgradeable-Packages "1";
APT::Periodic::AutocleanInterval "7";
APT::Periodic::Unattended-Upgrade "1";
AUTOUPG
sudo systemctl unmask apt-daily.timer apt-daily-upgrade.timer 2>/dev/null || true
sudo systemctl enable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service

mv /tmp/profile.d-forge "$HOME/.profile.d-forge"
grep -q 'profile.d-forge' "$HOME/.bashrc" || echo 'source "$HOME/.profile.d-forge"' >> "$HOME/.bashrc"
grep -q 'profile.d-forge' "$HOME/.profile" || echo 'source "$HOME/.profile.d-forge"' >> "$HOME/.profile"

# Only install template devin-worker.service if not already customized with a live outpost
if [ ! -f "$HOME/.config/systemd/user/devin-worker.service" ]; then
  mv /tmp/devin-worker.service "$HOME/.config/systemd/user/devin-worker.service"
else
  rm -f /tmp/devin-worker.service
fi

sudo loginctl enable-linger "$USER"
export PATH="$HOME/.capy/bin:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:/usr/local/go/bin:$HOME/go/bin:$PATH"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"

systemctl --user daemon-reload
if command -v rex >/dev/null 2>&1 && ! systemctl --user is-enabled rex.socket >/dev/null 2>&1; then
  rex server install || true
fi
if command -v t3 >/dev/null 2>&1 && ! systemctl --user is-enabled t3code.service >/dev/null 2>&1; then
  t3 service install || true
fi
if [ -f "$HOME/.config/devin/worker.env" ] && grep -q '^DEVIN_OUTPOSTS_TOKEN=' "$HOME/.config/devin/worker.env"; then
  systemctl --user enable --now devin-worker.service || true
fi

echo "==> forge provisioning complete."
PROVISION_EOF
