# Homelab Administration Guide

Human day-2 operations handbook for running, debugging, and recovering this homelab.

> **Companion guides:**
> - [Tailscale Client Onboarding (Mobile & Laptops)](tailscale-onboarding.md)
> - [Grafana, Prometheus, Alertmanager & VictoriaLogs Playbook](observability-grafana.md)
> - [Security Operations (CrowdSec, Tetragon, Trivy, Zero-Trust)](security-operations.md)
> - [Network & Cluster Optimization + Hardening Roadmap](optimization-roadmap.md)
> - Runbooks: [Add an App](runbooks/add-app.md) · [Talos & K8s Upgrades](runbooks/talos-upgrade.md) · [`s1` NVMe Zero-Downtime Swap](runbooks/s1-nvme-swap.md)

---

## 1. Admin Dashboard Directory

All internal services are reachable **only on LAN (`Trusted` VLAN 5) or over Tailscale** via `internal-gateway` (`10.0.30.10`) and Blocky split-horizon DNS (`10.0.10.50`).

| Plane | Service | URL | Where Credentials Live |
| :--- | :--- | :--- | :--- |
| **GitOps (K8s)** | Argo CD | `https://argocd.infra.zefirsroyal.cloud` | Infisical EU `homelab-recovery` (`ARGOCD_ADMIN_PASSWORD`) |
| **GitOps (Docker)** | Komodo | `https://komodo.infra.zefirsroyal.cloud` | Infisical EU `homelab-core:/gitops/komodo` |
| **Observability** | Grafana | `https://grafana.infra.zefirsroyal.cloud` | Infisical EU `homelab-core:/monitoring/grafana` |
| **Network Map** | Cilium Hubble UI | `https://hubble.infra.zefirsroyal.cloud` | Internal LAN/Tailscale only |
| **Resource Sizing** | Goldilocks VPA UI | `https://goldilocks.infra.zefirsroyal.cloud` | Internal LAN/Tailscale only |
| **Out-of-Band Status** | Gatus (Liferaft VIP) | `http://10.0.10.50:8080` (`pi-1` `.51` / `pi-2` `.52`) | Read-only status dashboard (no login) |
| **Identity / SSO** | Authentik | `https://auth.zefirsroyal.cloud` | Infisical EU `homelab-core:/identity/authentik` |
| **Password Vault** | Vaultwarden | `https://passwords.zefirsroyal.cloud` | Personal master password |
| **Secrets Manager** | Infisical Cloud EU | `https://eu.infisical.com` | Personal Infisical EU account |
| **Object Storage** | SeaweedFS S3 | `https://s3.infra.zefirsroyal.cloud` | Per-bucket IAM keys in Infisical EU |
| **Home Dashboard** | Homepage | `https://zefirsroyal.cloud` | Internal LAN/Tailscale only |
| **Public DMZ Apps** | Zipline / Snapp | `https://i.zefirsroyal.cloud` · `https://go.zefirsroyal.cloud` | Authentik OIDC SSO |
| **Hypervisors** | Proxmox VE (`s1`–`s3`) | `https://10.0.0.11:8006` · `.12:8006` · `.13:8006` | Proxmox root / PAM |
| **Storage NAS** | TrueNAS SCALE | `https://10.0.3.1` (`jabberwock`) · `https://10.0.3.5` (`floof`) | TrueNAS admin |
| **Network** | UniFi UDM Pro | `https://10.0.0.1` | UniFi local / UI account |

### On-Demand Internal UIs (Port-Forward)
```zsh
# Cilium Hubble UI — live eBPF service dependency map & policy-drop viewer
kubectl -n kube-system port-forward svc/hubble-ui 12000:80
# -> open http://localhost:12000

# Goldilocks — VPA-driven CPU/memory right-sizing recommendations per namespace
kubectl -n monitoring port-forward svc/goldilocks-dashboard 8080:80
# -> open http://localhost:8080
```

---

## 2. Daily Health Check (30-Second Sweep)

```zsh
# 1. Nodes & failing/unready pods
kubectl get nodes -o wide
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded

# 2. Argo CD apps that are not Synced + Healthy
kubectl -n gitops get applications | grep -v "Synced.*Healthy"

# 3. TLS certificates (should all be Ready=True)
kubectl get certificates -A

# 4. etcd quorum & DB size (healthy: ~50–100 MB, zero errors)
talosctl -n 10.0.20.11,10.0.20.12,10.0.20.13 etcd status

# 5. Piraeus / LINSTOR DRBD9 Tier-1 SSD replication (all replicas UpToDate)
kubectl -n storage exec deploy/linstor-controller -- linstor storage-pool list
kubectl -n storage exec deploy/linstor-controller -- linstor resource list | grep -v UpToDate

# 6. CloudNativePG PostgreSQL clusters
kubectl -n databases get cluster postgres-core
kubectl -n databases-dmz get cluster postgres-dmz

# 7. Cilium eBGP + ECMP Peering (ASN 64513 <-> UDM Pro ASN 65510)
kubectl -n kube-system exec ds/cilium -c cilium-agent -- cilium-dbg bgp peers
kubectl -n kube-system exec ds/cilium -c cilium-agent -- cilium-dbg bgp routes advertised ipv4 unicast

# 8. Out-of-Band Liferaft Gatus (pi-1 & pi-2)
curl -fsS http://10.0.10.50:8080/api/v1/endpoints/statuses | jq -r '"\(length) checks, \([.[] | select(.results[-1].success != true)] | length) failing"'
```

### Automated Cluster Hygiene & Autoscaling
- **Pod Janitor (`kube-system/pod-janitor`, every 15m)**: Sweeps `Evicted` pods, stale `Failed`/`Succeeded` pods (`>2h`), and failed Jobs (`>24h`) automatically across all namespaces (`clusters/homelab/infrastructure/23-cluster-hygiene/`).
- **Kubernetes Descheduler (`kube-system/descheduler`, every 15m)**: Evicts duplicate pods, rebalances nodes when CPU/RAM spreads skew, and clears failed pods (`clusters/homelab/infrastructure/24-descheduler/`).
- **KEDA + HTTP Add-on (`keda` namespace)**: Scales GPU-hungry `ai/comfyui` down to `0` pods after 15 minutes idle and transparently wakes it on the next HTTP request (`HTTPScaledObject/comfyui-scale-to-zero`).
- **VolSync + LINSTOR Snapshots (`volsync-system` + `VolumeSnapshotClass/piraeus-ha-snap`)**: Instant copy-on-write LVM-thin CSI snapshots for local Tier-1 backups to SeaweedFS.
- **Proxmox Unattended Security Updates (`s1`–`s3`)**: `unattended-upgrades` runs daily for Debian-Security + PVE packages (`Automatic-Reboot "false"`); when a new kernel lands, `proxmox_host_reboot_required` alerts Discord `#homelab-ops` so you can drain and reboot gracefully one host at a time. *(On Clover NVMe hosts `s1`/`s2`, `/etc/apt/apt.conf.d/99homelab-pin-clover` keeps Clover pinned #1 in `efibootmgr` after `grub-efi` updates.)*

---

## 3. GitOps Workflows (Argo CD & Komodo)

### Making Changes to Kubernetes (`clusters/homelab/`)
Everything in Kubernetes reconciles from `main` via three `ApplicationSet`s in `clusters/homelab/bootstrap/applicationsets.yaml`:
- `homelab-infrastructure` → `clusters/homelab/infrastructure/*`
- `homelab-apps` → `clusters/homelab/apps/*/*`
- `homelab-dmz` → `clusters/homelab/dmz/*/*`

Standard workflow:
```zsh
# Edit manifests, then validate Kustomize + kubeconform + gitleaks before pushing
just validate
git add <files> && git commit -m "chore(...): ..." && git push origin main
```

Force an immediate Argo CD hard refresh without waiting for the 3-minute poll:
```zsh
kubectl -n gitops annotate application <app-name> argocd.argoproj.io/refresh=hard --overwrite
```

Debug why an app is `OutOfSync` or `Degraded`:
```zsh
kubectl -n gitops get application <app-name> -o json | jq '{
  sync: .status.sync.status,
  health: .status.health.status,
  conditions: .status.conditions,
  opMsg: .status.operationState.message,
  outOfSync: [.status.resources[] | select(.status != "Synced") | {kind, name, status, requiresPruning}]
}'
```

### Managing Non-K8s Docker Hosts (`pi-1`, `pi-2`, `claw`)
- Declarative Komodo config lives in `hosts/komodo/resources.toml`.
- Liferaft configs live in `hosts/liferaft/` (`blocky.yml`, `compose.yml`, `gatus.yaml`, UPS scripts) and deploy to `/opt/liferaft` on `pi-1` (`10.0.10.51`) and `pi-2` (`10.0.10.52`).
- Manual sync fallback for Liferaft Pis (if Komodo is unavailable):
  ```zsh
  for host in 10.0.10.51 10.0.10.52; do
    COPYFILE_DISABLE=1 tar -C hosts/liferaft -cf - blocky.yml compose.yml gatus.yaml \
      | ssh root@$host 'tar -C /opt/liferaft -xf - && cd /opt/liferaft && docker compose up -d && docker restart liferaft-blocky liferaft-gatus'
  done
  ```

---

## 4. Secrets & Infisical Cloud EU

Hosted at `https://eu.infisical.com` (environment `prod`), split into **5 isolated projects** with zero cross-project access:

| Project | Machine Identity | Org Role | Project Role | Scope |
| :--- | :--- | :--- | :--- | :--- |
| `homelab-core` | `k8s-core-operator` | `no-access` | `viewer` | Internal K8s infra & apps |
| `homelab-dmz` | `k8s-dmz-operator` | `no-access` | `viewer` | `dmz`, `databases-dmz`, `game-servers` only |
| `homelab-liferaft` | `liferaft-agent` | `no-access` | `viewer` | `pi-1` & `pi-2` only |
| `homelab-claw` | `claw-agent` | `no-access` | `viewer` | `claw` Docker VM only |
| `homelab-recovery` | **None (human-only)** | — | — | Break-glass Talos PKI, `talosconfig`, Age key, ArgoCD admin |

### Adding or Rotating a Secret
1. Update the key in Infisical Cloud EU under the app's path (e.g., `homelab-core` → `prod` → `/tools/homepage`).
2. `InfisicalSecret` resyncs automatically every `120s` (and deployments annotated with `secrets.infisical.com/auto-reload: "true"` roll automatically).
3. To verify sync status across all 53 `InfisicalSecret`s:
   ```zsh
   kubectl get infisicalsecrets -A -o json | jq -r '.items[] | select(([.status.conditions[]? | select(.type=="secrets.infisical.com/ReadyToSyncSecrets") | .status] | first) != "True") | "\(.metadata.namespace)/\(.metadata.name)"'
   ```
4. If an app does not auto-reload on secret change, roll it manually:
   ```zsh
   kubectl -n <namespace> rollout restart deploy/<app>
   ```

---

## 5. Storage & Database Administration

### Piraeus / LINSTOR Tier-1 HA SSD (`piraeus-ha`)
DRBD9 synchronous block storage replicated across `t1` & `t2` (`ssd-thin`, ~215 GiB each; `t3` is tainted/excluded due to QVO endurance).
```zsh
# Pool capacity & free space
kubectl -n storage exec deploy/linstor-controller -- linstor storage-pool list

# Satellite connectivity (t1 & t2 must be ONLINE)
kubectl -n storage exec deploy/linstor-controller -- linstor node list

# Find any degraded/syncing DRBD volume
kubectl -n storage exec deploy/linstor-controller -- linstor resource list | grep -Ev "UpToDate|Diskless"
```

### CloudNativePG PostgreSQL 18 (`postgres-core` & `postgres-dmz`)
```zsh
# Identify current primary pod & replication status
kubectl -n databases get pod -l cnpg.io/cluster=postgres-core -L cnpg.io/instanceRole
kubectl -n databases-dmz get pod -l cnpg.io/cluster=postgres-dmz -L cnpg.io/instanceRole

# Open psql on primary
PRI=$(kubectl -n databases get pod -l cnpg.io/cluster=postgres-core,cnpg.io/instanceRole=primary -o jsonpath='{.items[0].metadata.name}')
kubectl -n databases exec -it "$PRI" -c postgres -- psql -U postgres

# Check S3 base backups & WAL archiving
kubectl -n databases get backups.postgresql.cnpg.io
kubectl -n databases-dmz get backups.postgresql.cnpg.io

# Planned primary switchover (e.g., before draining t1)
kubectl cnpg promote postgres-core postgres-core-2 -n databases
```

### SeaweedFS S3 (`s3.storage.svc.cluster.local:8333`)
- Stores CNPG WAL/base backups, `talos-backup` encrypted etcd snapshots, Litestream SQLite replicas, and app buckets (`dmz-zipline`, `karakeep`, `linkwarden`, `homebox`).
- Each consumer has a least-privilege per-bucket IAM key in Infisical EU — never share root keys.

---

## 6. Talos Linux, etcd & Node Maintenance

### Safe Node Maintenance Order
Always work one node at a time, leaving `t1` (heaviest node) for last: **`t4` → `t3` → `t2` → `t1`**.

```zsh
# 1. Verify etcd is 3/3 healthy and Piraeus replicas are 100% UpToDate first!
talosctl -n 10.0.20.11,10.0.20.12,10.0.20.13 etcd status

# 2. Drain node cleanly
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data

# 3. Reboot or apply Talos config
just talos-diff <node>
just talos-apply <node>
# or: talosctl -n 10.0.20.1x reboot --wait

# 4. Uncordon once Ready
kubectl uncordon <node>
```

### Defragmenting etcd (If DB Size Grows Large)
Always defrag **followers first, leader last** (check the `LEADER` column in `etcd status`):
```zsh
talosctl -n 10.0.20.11,10.0.20.12,10.0.20.13 etcd status
talosctl -n <follower-1-ip> etcd defrag
talosctl -n <follower-2-ip> etcd defrag
talosctl -n <leader-ip> etcd defrag
```

---

## 7. Out-of-Band Liferaft Pis (`pi-1` & `pi-2`)

The Liferaft pair (`10.0.10.51` MASTER, `10.0.10.52` BACKUP, Keepalived VIP `10.0.10.50`) runs independently of Kubernetes so DNS, Tailscale, monitoring, DDNS, and UPS shutdown keep working during full cluster outages.

```zsh
# Check all containers & DNS resolution
ssh root@10.0.10.51 'docker ps --format "table {{.Names}}\t{{.Status}}"'
dig +short @10.0.10.50 auth.zefirsroyal.cloud       # -> 10.0.30.10 (internal-gateway)
dig +short @10.0.10.50 i.zefirsroyal.cloud          # -> 10.50.0.10 (public-gateway, no hairpin)
dig +short @1.1.1.1 auth.zefirsroyal.cloud          # -> NXDOMAIN (private-by-default)

# Check Cloudflare DDNS logs (updates public A records for DMZ & game servers)
ssh root@10.0.10.51 'docker logs --tail 20 liferaft-cloudflare-ddns'

# Check VRRP VIP owner
ssh root@10.0.10.51 'ip addr show | grep 10.0.10.50 || echo "BACKUP"'
```

---

## 8. Break-Glass Disaster Recovery

Your 3 irreplaceable recovery keys are stored in **three places**:
1. Local workstation (`0600`): `~/.talos/{secrets.yaml,config,talos-backup.agekey}`
2. **macOS Login Keychain**: `homelab-talos-secrets-yaml`, `homelab-talos-config`, `homelab-talos-backup-agekey`
3. **Hosted Infisical Cloud EU** (off-site, human-only project `homelab-recovery` — zero machine identities)

Restore keys from macOS Keychain on a fresh shell:
```zsh
mkdir -p ~/.talos && chmod 700 ~/.talos
security find-generic-password -s homelab-talos-secrets-yaml -w | base64 -d > ~/.talos/secrets.yaml
security find-generic-password -s homelab-talos-config -w | base64 -d > ~/.talos/config
security find-generic-password -s homelab-talos-backup-agekey -w > ~/.talos/talos-backup.agekey
chmod 600 ~/.talos/*
```

Decrypt a nightly `talos-backup` etcd snapshot downloaded from SeaweedFS bucket `backups-talos-etcd`:
```zsh
age -d -i ~/.talos/talos-backup.agekey homelab-<timestamp>.snapshot.age | zstd -d > etcd.snapshot
```

Trigger the DR verification job on demand:
```zsh
just dr-test
```
