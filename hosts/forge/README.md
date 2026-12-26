# `forge` — Dedicated Dev & Agent Runner VM (`10.0.15.20` on Proxmox `s1`)

Declarative, reproducible rebuild tooling for the **Option B ("Trusted Devbox")** VM on Proxmox `s1` (`10.0.0.11`, VMID `110`, 16 host vCPU, 24 GiB RAM, 160 GiB thin `local-lvm` SSD).

## Rebuild from Scratch
```bash
just forge-create       # Creates & boots Ubuntu 24.04 cloud-init VM 110 on s1
just hosts-apply forge  # Converges toolchains, Docker, Bazel, Tailscale, Rex, T3, Capy, Devin, Claude, Codex, Antigravity (agy), Chrome/Playwright, t3os-space virtual screens + desktop MCP, Komodo Periphery & unattended-upgrades via Ansible
```

## Agent Ergonomics (`t3os`-Inspired, Declarative)
- **Unlocked sandboxes & limits**: `kernel.apparmor_restrict_unprivileged_userns=0` (Chrome/Electron/Playwright/T3 preview browser work without `--no-sandbox`), `inotify=524288`, `vm.max_map_count=1048576`, `nofile=65536/1048576`, `8 GiB` `/swapfile`, sleep disabled, `snapd` & `kdump-tools` purged.
- **Per-session isolated virtual X11 screens (`t3os-space` + `desktop` MCP)**: Registered in Claude Code, Codex, and Antigravity (`~/.gemini/config/mcp_config.json` + `~/.gemini/AGENTS.md`); each agent session gets its own `Xvnc` + `Openbox` display inside a `systemd` slice capped at `6 GiB RAM + 1 GiB swap` (`t3os-space list`). View or take over any screen over Tailscale VNC (`vnc://forge:5999`, password in `~/.config/t3os/vnc-password` on `forge`).
- **Unified CLIProxy routing**: All agent CLIs and daemons (`claude`, `codex`, `agy`, `t3code`, `devin-worker`, `capy-dock`) auto-route through `https://cliproxy.zefirsroyal.cloud` (Anthropic `/v1/messages`, OpenAI `/v1/responses` defaulting to `claude-sonnet-5-6` / `gemini-4-neon`, Gemini `/v1beta` with `gemini-4-neon`/`carbon`/`hydrogen`/`helium`, plus `$0/token` local `t4` Ollama models via `local/*`) reading the host-local API key from `~/.config/cliproxy/env` (`chmod 600`).
- **Auto-updating CLIs**: Hourly `forge-update-agents.timer` keeps `claude`, `agy`, `codex`, `bun`, and `uv` fresh without interrupting running sessions.

## One-Time Interactive Auth After Rebuild
```bash
ssh bruno@forge.infra.zefirsroyal.cloud
sudo tailscale up --ssh
t3 up && t3 pair
capy dock && capy dock service install
devin auth login
agy login --no-browser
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
