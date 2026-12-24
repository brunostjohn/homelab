# Homelab GitOps Architecture & Agent Guide (`AGENTS.md`)

> Single source of truth for humans and AI agents operating this homelab.
> **PUBLIC REPOSITORY**: NEVER commit secrets, private keys, emails, WAN IPs, tokens, or `talos/clusterconfig/`. All secrets live in **Hosted Infisical Cloud EU** (`eu.infisical.com`).

## 1. Core Invariants (Do Not Break)
1. **100% GitOps via Argo CD — Zero Terraform**: All Kubernetes infrastructure and workloads are reconciled from `clusters/homelab/` via 3 `ApplicationSet`s (`infrastructure`, `apps`, `dmz`). Non-K8s Docker hosts (`pi-1`, `pi-2`, `claw`) are managed via **Komodo** (`hosts/komodo/resources.toml`).
2. **Private-by-Default**: Every internal service is served on `*.zefirsroyal.cloud` via `internal-gateway` (`10.0.30.10`), accessible only on LAN (`Trusted` VLAN 5) and Tailscale (`Split DNS`). Public internet exposure is permitted **ONLY** in namespaces labeled `expose-public: "true"` (`dmz`, `game-servers`) landing on **VLAN 50 DMZ (`10.50.0.0/24`)**.
3. **Zero-Trust Security Baseline**:
   - Universal Default-Deny `CiliumNetworkPolicy` on every app namespace (blocking RFC1918 LAN, Proxmox, TrueNAS, UDM, Talos, and `kube-apiserver` unless explicitly allowed).
   - Rootless containers (`runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `readOnlyRootFilesystem: true`, `seccompProfile: RuntimeDefault`, `automountServiceAccountToken: false`).
   - User Namespaces (`hostUsers: false`) on all stateless, `piraeus-ha`, and `local-path` pods; `runtimeClassName: gvisor` on all `dmz` HTTP pods.
   - Native K8s CEL `ValidatingAdmissionPolicy` rejects `:latest` tags, mounted app SA tokens, and non-gVisor pods in `dmz`.
4. **5-Project Infisical Blast-Radius Split (`eu.infisical.com`, env `prod`, org role `no-access` on all runtime identities)**:
   - `homelab-core` (`k8s-core-operator` Viewer): internal infra & apps
   - `homelab-dmz` (`k8s-dmz-operator` Viewer): `dmz`, `databases-dmz`, `game-servers` ONLY
   - `homelab-liferaft` (`liferaft-agent` Viewer): `pi-1` & `pi-2` ONLY
   - `homelab-claw` (`claw-agent` Viewer): `claw` VM ONLY
   - `homelab-recovery` (**human-only, zero machine identities**): break-glass Talos PKI, `talosconfig`, Age key, ArgoCD admin

## 2. Network & IP Map (MTU 1500 Everywhere)
| Block | Role | Assignments |
| :--- | :--- | :--- |
| `10.0.0.11–13` | Proxmox VE hosts | `s1` (`.11`), `s2` (`.12`), `s3` (`.13`) |
| `10.0.3.1`, `.5` | TrueNAS storage | `s1.truenas` `jabberwock` (`.3.1`), `s3.truenas` `floof` (`.3.5`) |
| `10.0.10.50–52` | Out-of-Band Liferaft Pis | VIP `.50`, `pi-1` `.51`, `pi-2` `.52` (Blocky, Tailscale, Gatus, NUT) |
| `10.0.194.215` | `claw` Docker VM | Rakazo sandboxes (`nftables` egress-locked from LAN/infra) |
| `10.0.15.20` | `forge` Dev/Agent VM | Dedicated Option B trusted devbox on `s1` (16c/24G, Bazel remote, Tailscale, Rex, T3, Capy) |
| `10.0.20.10–14` | Talos Cluster | Control-plane VIP `.10`; `t1` (`.11`), `t2` (`.12`), `t3` (`.13`, tainted `qvo-wear`), `t4`/`s7` GPU (`.14`) |
| `10.0.30.10` | Envoy `internal-gateway` | All private `*.zefirsroyal.cloud` & `*.infra.zefirsroyal.cloud` |
| `10.0.30.20–42` | Internal L4 VIPs | `.20` Authentik LDAP, `.21` EMQX 3-node MQTT cluster (auth+ACL), `.22` Bazel frontend, `.25` Bazel scheduler, `.26` VictoriaLogs syslog, `.42` HA HomeKit HAP |
| `10.50.0.0/24` | **VLAN 50 DMZ** | `.10` Envoy `public-gateway` (`i`/`zipline`, `go`/`snapp`, `hooks`/`/api/webhook/` with gVisor FluentPet HMAC guard), `.20` `infrared` MC (`25565`), `.21` Palworld |
| `10.0.200.10–250` | UniFi `Servers` DHCP | Never place static hosts here |

## 3. Storage & Database Contract
- **Tier 1 HA SSD (`piraeus-ha`)**: 2-way DRBD9 across `t1`/`t2` + diskless `t4` tiebreaker (expands to 3-way once `t3` QVO SSD is replaced) — Smart Home, Identity, Vaultwarden, Monitoring, critical configs. Survives TrueNAS outages.
- **Tier 2 Local NVMe (`local-path`)**: CNPG `postgres-core` (×2, expands to ×3 after `t3` SSD swap), `postgres-dmz` (×2), Dragonfly (×3), RabbitMQ (×3), EMQX (×3), `bazel-cache`.
- **Tier 3A 10GbE Block iSCSI (`floof-iscsi`, `jabberwock-iscsi`)**: Tuned `democratic-csi` TrueNAS iSCSI (`64K` zvols, `4Kn`, `lz4`, `QueuedCommands=128`) for RWO app volumes (SeaweedFS volume, RomM, Paperless media, Manyfold).
- **Tier 3B Bulk NFS (`floof-nfs`, `jabberwock-nfs`)**: `floofpool` (`10.0.3.5` — Immich static PV, Rakazo homes) and `jabberwock` (`10.0.3.1`, 36 TiB media static PV — `readOnly: true` on Jellyfin/Audiobookshelf).
- **Tier 4 Object Storage (S3)**: **SeaweedFS** behind `s3.storage.svc.cluster.local:8333` with strict per-bucket IAM keys (never root keys).
- **Databases**: `postgres-core` (CNPG PG 18 + VectorChord in `databases`) for internal apps; isolated `postgres-dmz` (PG 18 in `databases-dmz`) for DMZ apps.

## 4. Common Commands (`justfile`)
- `just validate` — Build all Kustomize overlays, schema-check via `kubeconform`, run `gitleaks`
- `just talos-gen` — Render Talos machine configs from `talos/talconfig.yaml` into gitignored `talos/clusterconfig/`
- `just talos-diff <node>` — Preview live Talos config diff before applying
- `just talos-apply <node>` — Apply Talos config safely to a single node
- `just dr-test` — Trigger the automated PG 18 + etcd restore-verification CronJob on demand

## 5. Documentation & Runbooks
- Day-2 administration hub: [docs/admin-guide.md](docs/admin-guide.md)
- Tailscale client onboarding (iOS, Android, macOS, Windows, Linux): [docs/tailscale-onboarding.md](docs/tailscale-onboarding.md)
- Grafana, Prometheus, Alertmanager & VictoriaLogs: [docs/observability-grafana.md](docs/observability-grafana.md)
- Security operations (CrowdSec, Tetragon, Trivy): [docs/security-operations.md](docs/security-operations.md)
- Network & cluster optimization roadmap: [docs/optimization-roadmap.md](docs/optimization-roadmap.md)
- Adding a new app: [docs/runbooks/add-app.md](docs/runbooks/add-app.md)
- Swapping `s1`'s NVMe zero-downtime: [docs/runbooks/s1-nvme-swap.md](docs/runbooks/s1-nvme-swap.md)
- Upgrading Talos & Kubernetes: [docs/runbooks/talos-upgrade.md](docs/runbooks/talos-upgrade.md)
