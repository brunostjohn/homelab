# Network & Cluster Optimization + Next-Level Security Roadmap

Tracking the UniFi Network stack (`UDM Pro`, `USW-Aggregation`, `USW-Pro-Max-24-PoE`, `USW-Enterprise-8-PoE`, `USW-Flex-2.5G-5`, `2× U7 Pro`) and the Talos / Proxmox / TrueNAS / Cilium / Security cluster upgrades.

## Completed Upgrades (Live in Production)
- **UniFi Perimeter & Switching**: Upgraded IPS engine to **Suricata 8**, scoped IPS off `Servers`/`Management`, suppressed `10.3.0.0/16` SSH scan false positive, deleted `temporary oopsie coverage` & duplicate `allow yapping`, enforced strict **MTU 1500** everywhere (Proxmox `vmbr0`/taps + TrueNAS `s1`/`s3` persisted via `midclt`), broke out `IoT` & `Management` zones with rogue DNS/DoT blocks, enabled DHCP Snooping + Honeypots, aligned RSTP tiers (`0 → 4096 → 8192`) + Auto STP Edge + Flow Control, tuned dual `U7 Pro` Wi-Fi 7 (`320 MHz` 6 GHz, balanced 5 GHz power, `802.11r` Fast Roaming, Proxy ARP, DTIM 3), moved `office-camera` to `Management` VLAN 7, and wired **UDM Pro SIEM Syslog → VictoriaLogs (`10.0.30.26:514`)**.
- **Cilium eBGP + 4-Way ECMP**: Enabled Cilium Native Routing + BBR + WireGuard + **Maglev** + **XDP `best-effort`** + **eBGP Control Plane (ASN `64513` ↔ UDM Pro FRR ASN `65510`, `maximum-paths 4`)** for `/32` LoadBalancer VIP ECMP with `3s/9s` timers and `120s` Graceful Restart.
- **10GbE Block Storage & Resilience**: Deployed tuned **`floof-iscsi`** & **`jabberwock-iscsi`** (`democratic-csi:v1.9.5`, Talos `chroot` iSCSI, `64K` zvols, `4Kn`, `lz4`, `QueuedCommands=128`), migrated RWO volumes (SeaweedFS, RomM, Paperless media, Manyfold) off NFS, added `t4` diskless Piraeus tiebreaker, deployed **Storage Guardian** (probing NFS `:2049` + iSCSI `:3260` with graceful Envoy error fallback), and migrated MQTT to a 3-node **EMQX** cluster.
- **Observability & Alerting**: Enabled cluster-wide Prometheus ServiceMonitor/PodMonitor discovery across Cilium, Hubble, Tetragon, CrowdSec, Envoy Gateway/proxies, SeaweedFS, CNPG Postgres, RabbitMQ, EMQX, Zigbee2MQTT, Cert-Manager, Trivy, KEDA, VolSync, `nut-exporter` (UniFi UPS 2U), and Proxmox `node_exporter` (with TrueNAS ZFS, zero-noise SMART & `proxmox_host_reboot_required` metrics). Deployed `victoria-logs-collector` DaemonSet + real weekly S3 etcd/PG18 restore verification (`just dr-test`).
- **Security Hardening**: Fixed Tetragon `TracingPolicyNamespaced` targeting (`Sigkill` on `dmz`/`identity`), added 3 eBPF EDR policies, replaced `rakazo` `cluster-admin` with least-privilege RBAC + default-deny CNP, added CEL `disallow-hostpath-and-dangerous-caps`, deployed gVisor **FluentPet HMAC-SHA256 webhook guard** at DMZ edge, wired Authentik OIDC/SSO across Grafana, Argo CD, Komodo, and CLIProxy, hardened Proxmox SSH (`key-only`) + `unattended-upgrades` + BBR/FQ, pinned `democratic-csi`, and exposed Hubble/Goldilocks behind `internal-gateway`.
- **Cluster Hygiene & Automation**: Deployed `pod-janitor`, `descheduler`, **KEDA + HTTP Add-on** (scale-to-zero `ai/comfyui`), **VolSync + `piraeus-ha-snap`** LVM-thin CSI snapshots, Ansible fleet convergence (`hosts/ansible/`), and GitHub Actions CI + Tailscale CD.

---

## Remaining Upgrades (Hardware & Optional P2)

### Hardware On Deck
1. **Replace `s3.truenas` `/dev/sdc` (`WD4000FYYX`, S/N `WCC13DRRJ01P`)**: Currently reporting 31 pending / 30 offline uncorrectable SMART sectors in 4-disk RAIDZ1 `floofpool` (0 ZFS errors so far — replace before a second disk drops).
2. **Swap `s3` Worn QVO SSD → Untaint `t3`**: Removes `homelab.local/degraded-disk=qvo-wear:NoSchedule`, restoring 3-way `piraeus-ha` DRBD9 storage and 3-instance `postgres-core` HA.
3. **Relieve `jabberwock` Pool Capacity (`92%`, `5.55T` free)**: Prune or expand storage before ZFS fragmentation (>90%) degrades sequential media throughput.
4. **Give `s2` (`t2` + `claw`) 10 GbE (~$30)**: Install an Intel X520-DA1 SFP+ NIC into `USW-Aggregation` port 2 (or bond onboard 1 GbE NICs via LACP as an interim win) to remove the 1 GbE bottleneck on `t1 ↔ t2` DRBD9 & Postgres replication.
5. **Upgrade `t4` (`s7` GPU Node) to 2.5 GbE or 10 GbE (~$15–30)**: Move off onboard 1 GbE `r8169` on `Office Switch` port 20 (already 2.5G-capable).
6. **Add 2nd Zigbee Coordinator**: Deploy a second PoE/USB coordinator for Tier-2 multi-mesh room coverage.

### Optional Network & Platform Hardening (P2)
1. **Dedicated `Cameras` VLAN + Switch Mgmt Migration**: Consolidate all Protect cameras onto the NVR VLAN with zero WAN egress, and migrate switch/AP management IPs cleanly from `Default` (`10.1.x.x`) onto `Management` (`VLAN 7`).
2. **Switch Port Hygiene**: Inspect `Office Switch` port 22 (`10 Mbps` negotiation) and reseat SFP+ DACs showing minor RX errors (`UDM Pro p10`, `Aggregation p1/p4`).
3. **Envoy Gateway Compression & HTTP/3**: Add Brotli/Gzip `BackendTrafficPolicy` on `internal-gateway`/`public-gateway`, and optionally enable `http3` (`443/udp` on UDM Pro).
4. **Cilium `nodeEncryption` + FQDN Egress**: Enable `encryption.nodeEncryption: true` (encrypts DRBD9/etcd host traffic in WireGuard) and tighten `dmz`/`rakazo` `toEntities: [world]` to `toFQDNs` allowlists.
5. **CrowdSec L4 Firewall Bouncer**: Extend CrowdSec bans from Envoy HTTP to L4 game-server ports (`25565/tcp`, `8211/udp`).
6. **Talos LUKS2 Disk Encryption (TPM2) & SecureBoot UKI**: Enable TPM2-backed LUKS2 encryption for Talos `STATE` and `EPHEMERAL` partitions (`vTPM` on `t1`–`t3`, hardware TPM on `t4`).
7. **ZFS Feature Flag Upgrades**: Optionally run `zpool upgrade` on `jabberwock` and `floofpool` when ready (one-way operation).
