# `forge` — Dedicated Dev & Agent Runner VM (`10.0.15.20` on Proxmox `s1`)

Declarative, reproducible rebuild tooling for the **Option B ("Trusted Devbox")** VM on Proxmox `s1` (`10.0.0.11`, VMID `110`, 16 host vCPU, 24 GiB RAM, 160 GiB thin `local-lvm` SSD).

## Rebuild from Scratch
```bash
just forge-create       # Creates & boots Ubuntu 24.04 cloud-init VM 110 on s1
just hosts-apply forge  # Converges toolchains, Docker, Bazel, Tailscale, Rex, T3, Capy Dock, Devin, Komodo Periphery & unattended-upgrades via Ansible
```

## One-Time Interactive Auth After Rebuild
```bash
ssh bruno@forge.infra.zefirsroyal.cloud
sudo tailscale up --ssh
t3 up && t3 pair
capy dock && capy dock service install
devin auth login
```

## Devin Outposts Worker Service
Store your outpost ID and token in `~/.config/devin/worker.env` (`chmod 600`):
```bash
cat <<'EOF' > ~/.config/devin/worker.env
DEVIN_OUTPOST_ID=<outpost-id>
DEVIN_OUTPOSTS_TOKEN=<token>
EOF
chmod 600 ~/.config/devin/worker.env
systemctl --user enable --now devin-worker.service
```

## Bazel Remote Cache & Execution (`10.0.30.22:8980`)
`/etc/bazel.bazelrc` is preconfigured for Buildbarn (`--config=remote` and `--config=remote-cache`). Place your Buildbarn JWT in `~/.config/bazel/auth.bazelrc` (`chmod 600`).
