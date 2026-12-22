# Network & Cluster Optimization + Next-Level Security Roadmap

Tracking the UniFi Network stack (`UDM Pro`, `USW-Aggregation`, `USW-Pro-Max-24-PoE`, `USW-Enterprise-8-PoE`, `USW-Flex-2.5G-5`, `2× U7 Pro`) and the Talos / Proxmox / TrueNAS / Cilium / Security cluster upgrades.

## Completed Upgrades (Live in Production)
- **UniFi Perimeter & Switching**: Upgraded IPS engine to **Suricata 8**, scoped IPS off `Servers`/`Management`, suppressed `10.3.0.0/16` SSH scan false positive, deleted `temporary oopsie coverage` & duplicate `allow yapping`, enforced strict **MTU 1500** everywhere (Proxmox `vmbr0`/taps + TrueNAS `s1`/`s3` persisted via `midclt`), broke out `IoT` & `Management` zones with rogue DNS/DoT blocks, enabled DHCP Snooping + Honeypots, aligned RSTP tiers (`0 → 4096 → 8192`) + Auto STP Edge + Flow Control, tuned dual `U7 Pro` Wi-Fi 7 (`320 MHz` 6 GHz, balanced 5 GHz power, `802.11r` Fast Roaming, Proxy ARP, DTIM 3), moved `office-camera` to `Management` VLAN 7, and wired **UDM Pro SIEM Syslog → VictoriaLogs (`10.0.30.26:514`)**.
- **Cilium eBGP + 4-Way ECMP**: Enabled Cilium Native Routing + BBR + WireGuard + **Maglev** + **XDP `best-effort`** + **eBGP Control Plane (ASN `64513` ↔ UDM Pro FRR ASN `65510`, `maximum-paths 4`)** for `/32` LoadBalancer VIP ECMP with `3s/9s` timers and `120s` Graceful Restart.
- **Observability & Alerting**: Enabled cluster-wide Prometheus ServiceMonitor/PodMonitor discovery across Cilium, Hubble, Tetragon, CrowdSec, Envoy Gateway/proxies, SeaweedFS, CNPG Postgres, RabbitMQ, Cert-Manager, Trivy, KEDA, VolSync, `nut-exporter` (UniFi UPS 2U), and Proxmox `node_exporter` (with TrueNAS ZFS & `proxmox_host_reboot_required` metrics). Deployed `victoria-logs-collector` DaemonSet + real weekly S3 etcd backup freshness/size verification (`just dr-test`).
- **Security Hardening**: Fixed Tetragon `TracingPolicyNamespaced` targeting (`Sigkill` on `dmz`/`identity`), added 3 eBPF EDR policies (kernel modules, suspicious net tools, sensitive host reads), replaced `rakazo` `cluster-admin` with least-privilege RBAC + default-deny CNP, added CEL `disallow-hostpath-and-dangerous-caps`, hardened Proxmox SSH (`key-only`) + `unattended-upgrades` + BBR/FQ, pinned `democratic-csi`, and exposed Hubble/Goldilocks behind `internal-gateway`.
- **Cluster Hygiene & Resilience**: Deployed `pod-janitor` (15m Evicted/Failed pod sweeper), `descheduler` (rebalancing), **KEDA + HTTP Add-on** (zero-waste scale-to-zero for `ai/comfyui`), and **VolSync + `piraeus-ha-snap`** LVM-thin CSI snapshots.

---

## Remaining Future Upgrades (Hardware & Optional P2)

### P0 — Fix Immediately (Zero Hardware Cost)

1. **Slash UDM Pro CPU (~74% → <20%) by Scoping IPS & Cleaning Legacy Categories**
   - **Finding**: Suricata IPS is running 33 categories across *all 7 VLANs*, including `Servers & Homelab` and `Management`, forcing inter-VLAN traffic through the UDM Pro's ~3.5 Gbps Suricata ceiling.
   - **Fix**: Remove IPS inspection from `Servers & Homelab` and `Management` (already protected by Cilium WireGuard, Tetragon, and CrowdSec/AppSec WAF on DMZ). Strip obsolete categories (`emerging-activex`, `emerging-ftp`, `emerging-pop3`, `emerging-imap`, `emerging-smtp`, `emerging-telnet`, `emerging-tftp`, `emerging-netbios`, `emerging-snmp`, `emerging-voip`).
   - **Bonus**: Review the `temporary oopsie coverage` rule blocking hypervisor WAN egress (~450k hits) — allow NTP/apt or route hypervisor updates through a controlled proxy so Proxmox isn't hammering blocked retries.

2. **Eliminate the MTU 9000 vs MTU 1500 Mismatch**
   - **Finding**: Global Switch Settings has `jumboframe_enabled: true`, Proxmox `vmbr0` on `s1`/`s2`/`s3` and both TrueNAS VMs (`s1.truenas`, `s3.truenas`) have `mtu=9000`, yet individual UniFi switches report `jumbo=False` and all Talos nodes run `mtu=1500`. Mixed MTU on one L2 VLAN causes silent jumbo drops and PMTU blackholes during NFS transfers.
   - **Fix**: Standardize strictly on **MTU 1500 everywhere** (`vmbr0` on `s1`–`s3`, `net0` on both TrueNAS VMs, and disable Global Jumbo Frames in UniFi) unless a dedicated, isolated storage-only VLAN is built later.

3. **Break Up the Flat `Internal` Firewall Zone (Zero-Trust VLAN Segmentation)**
   - **Finding**: `IoT`, `Default`, `Trusted Devices`, `Servers & Homelab`, `Management`, and `Work Devices` all sit inside one `Internal` zone with `Internal -> Internal: ALLOW ALL` and `Internal -> Gateway: ALLOW ALL`. Any compromised IoT gadget can currently reach Proxmox, TrueNAS, Talos API, NVR, and the UDM Pro admin UI.
   - **Fix**: Create dedicated UniFi Firewall Zones:
     - **`Trusted`** → Allow to `Servers`, `IoT`, `DMZ`, `External`; allow `Management`/`Gateway` admin access.
     - **`Servers`** → Allow to `External`, `DMZ` (return/monitoring), `Management` (only `unifi-poller` / `pve-exporter`); block `Servers -> Trusted` (return traffic allowed).
     - **`IoT`** → **Block** to `Trusted`, `Servers`, `Management`, `Gateway`; allow only explicit ports needed (`10.0.10.50/.52:53` DNS, `10.0.30.21:1883` Mosquitto, `10.0.30.22` ESPHome, Home Assistant). Enable **Client Device Isolation** on the IoT SSID.
     - **`Management`** → Allow only from `Trusted` + monitoring exporters; block all else.

4. **Move Protect Cameras Off `Default`/`Trusted` onto a Dedicated `Cameras` VLAN (No WAN, No UDM Hairpin)**
   - **Finding**: Cameras are split across `Default` (`VLAN 1`) and `Trusted Devices` (`VLAN 5`) while `Office-NVR` is on `Management` (`VLAN 7`), forcing 24/7 video streams to route through the UDM Pro + Suricata IPS.
   - **Fix**: Put all cameras on the same VLAN as the NVR (or a dedicated camera VLAN with L3 switch routing / NVR secondary NIC) with zero WAN egress and zero LAN access.

5. **Enforce Blocky DNS Network-Wide + Clean Up Stale UniFi Rules**
   - Block outbound `TCP/UDP 53` and `TCP 853` to `External` from `IoT`, `Trusted`, and `Servers` (exempting `pi-1` `10.0.10.51` and `pi-2` `10.0.10.52`), and set `Work Devices` DHCP DNS to `10.0.10.50` / `10.0.10.52` (or intentional ISP DNS if work VPN requires it).
   - Enable **DHCP Snooping** (Global Switch) + **DHCP Guard** per VLAN (allowing only the UDM Pro gateway IP).
   - Delete stale UniFi leftovers: 3 disabled legacy k3s port forwards, 4 `qBittorrent` rules targeting retired `10.0.2.9`, redundant `allow yapping` rules, and 6 dead `s1`–`s6.m-nodes.zefirscloud.internal` static DNS records.
   - Disable unused Conntrack ALGs (`H.323`, `PPTP`, `FTP`, `TFTP`) and disable ICMP `send_redirects`.
   - Enable UniFi **Internal Honeypot** on `Trusted`, `Servers`, and `IoT` for instant lateral-movement scan detection.

### P1 — Switching, STP & Wi-Fi 7 (`2× U7 Pro`) Tuning

6. **Fix Switch STP Hierarchy, Flow Control & LACP LAG Alignment**
   - Set RSTP priorities explicitly by topology tier: `Aggregation = 0` → `Office Switch = 4096` & `Living Room Switch = 4096` (currently `32768`) → `TV Switch = 8192` (currently `32768`). Enable **Auto STP Edge Detection** so access-port flaps don't trigger MAC-table flushes.
   - Verify LACP LAG (`Aggregation` ports 6–7 ↔ `Office Switch` ports 25–26) has identical native VLAN & tagged VLAN profiles on both member ports.
   - Investigate **11,816 TX drops** on `TV Switch` port 1 (2.5G → 1G stepdown with asymmetric Flow Control: `USW-Aggregation` has Flow Control OFF while edge switches have it ON — align Flow Control consistently across the 10G→2.5G→1G path).
   - Inspect `Office Switch` port 22 negotiating at `10 Mbps` (cable check or WOL device) and reseat SFP+ DACs showing minor RX errors (`UDM Pro p10`, `Aggregation p1/p4`).
   - Migrate switch/AP management IPs cleanly from `Default` (`10.1.x.x`) onto `Management` (`VLAN 7`, `10.10.x.x`).

7. **Unleash Wi-Fi 7 (`2× U7 Pro`) — Speed, Roaming & Airtime**
   - **6 GHz `320 MHz` (EU/ETSI)**: With only 1–3% channel utilization, set the primary Living Room AP to **`320 MHz`** (Ch 37, spanning 1–61) and Hall AP to **`160 MHz`** (Ch 69, spanning 65–93) — zero overlap, doubling Wi-Fi 7 PHY rates for 6 GHz / MLO clients (`2.4 Gbps → up to 5.8 Gbps`).
   - **Fix 5 GHz Sticky-Client Power Imbalance**: Living Room AP is transmitting at `24 dBm` while Hall AP is at `11 dBm` (a 13 dB / 20× disparity leaving Hall AP 5 GHz with 0 clients). Set both APs to **`16–18 dBm` on 5 GHz** and **`10–12 dBm` on 2.4 GHz**.
   - **Switch One AP to Non-DFS 5 GHz (`Ch 36`, `80 MHz`)**: Currently both APs sit on DFS (`Ch 100` & `Ch 64`), risking simultaneous radar drop-outs.
   - **Enable `Fast Roaming (802.11r)` + `Proxy ARP`** on the WPA3 Trusted SSID (cuts roam handoffs from ~150ms to <20ms and reduces broadcast wakeups).
   - **Slash 2.4 GHz Retries (currently 23–26%)**: Raise Minimum Data Rate from `1 Mbps` (802.11b) to `6–12 Mbps` on Trusted (keep `6 Mbps` on IoT) and `12–24 Mbps` on 5 GHz; raise 2.4 GHz DTIM from `1` → `3`.
   - **Client Hygiene**: Wire the Living Room PS5 (currently 74% Wi-Fi satisfaction) directly into the adjacent Living Room / TV switch; keep all HomePods on the same Trusted SSID so AirPlay/HomeKit doesn't cross VLANs.

### P2 — High-ROI Hardware Upgrades

8. **Give `s2` (`t2` + `claw`) 10 GbE — Removes the #1 Cluster Storage Bottleneck (~$30)**
   - **Finding**: `s1` and `s3` have 10 GbE SFP+ links into `Aggregation`, while `s2` runs on a **single 1 GbE port** on `Office Switch`. Because `t2` holds half of all synchronous Piraeus DRBD9 Tier-1 SSD replicas + Postgres standby + Monitoring, `t1 → t2` replication is capped at ~110 MB/s.
   - **Immediate $0 win**: Bond 2–4 of `s2`'s unused onboard Broadcom 1 GbE NICs (`eno1`–`eno4`) via LACP (`802.3ad`) on `Office Switch`.
   - **Real 10× win**: Install a used Intel 82599 / X520-DA1 SFP+ NIC in `s2` and connect via DAC straight into **`Aggregation` free SFP+ port 2**.

9. **Upgrade `t4` (`s7` GPU Node) to 2.5 GbE or 10 GbE (~$15–30)**
   - `t4` sits on `Office Switch` port 20 (already a 2.5 GbE port!) but is limited to 1 GbE by its onboard Realtek `r8169` NIC. Adding an Intel I226-V 2.5GbE (or X520 10GbE) PCIe NIC accelerates AI model pulls, Immich ML, and Jellyfin transcode reads over NFS.

---

## Part 2: Cluster Performance & Efficiency Upgrades

### P0 — High-Impact Software Wins

1. **Cilium Native Routing + BBR Bandwidth Manager (Eliminate Double Encapsulation)**
   - **Finding**: Cilium currently runs `routing-mode: tunnel` (VXLAN) **on top of** `enable-wireguard: true`, double-encapsulating every cross-node packet and shrinking pod MTU to `1405`.
   - **Fix**: Because `t1`–`t4` share a flat L2 VLAN (`10.0.20.0/24`), switch Cilium to `routingMode: native` + `autoDirectNodeRoutes: true` + `ipv4NativeRoutingCIDR: "10.244.0.0/16"` while keeping `encryption.enabled: true` (`wireguard`). Also enable `bandwidthManager.enabled: true` + `bbr: true`, `bpf.masquerade: true`, and `bpf.preallocateMaps: true`.

2. **Deploy `victoria-logs-collector` DaemonSet (Activate VictoriaLogs!)**
   - **Finding**: `victorialogs` is running and wired into Grafana, but no log shipper DaemonSet is deployed yet — pod logs, Tetragon runtime events, and K8s API audit logs aren't being ingested.
   - **Fix**: Deploy `victoria-logs-collector` (~30 MiB/node DaemonSet) in `clusters/homelab/infrastructure/18-victorialogs/` targeting pod logs + `/var/log/audit/kube/kube-apiserver.log`.

3. **Enable Brotli/Gzip Compression & HTTP/3 on Envoy Gateway**
   - Add a `BackendTrafficPolicy` with `compression` (`brotli` + `gzip`) on `internal-gateway` and `public-gateway` (cuts JSON/JS/HTML payloads by 60–80%, especially noticeable over Tailscale/cellular).
   - Enable `http3: {}` in `ClientTrafficPolicy/strict-tls-policy` (remember to forward `443/udp` on UDM Pro if enabling QUIC on `public-gateway`).

4. **Tune Proxmox VM Disk/NIC Settings (`s1.truenas`, `s3.truenas`, `claw`)**
   - Add `queues=8` and fix `mtu=1500` on both TrueNAS VMs' `net0`; enable `aio=io_uring,discard=on,ssd=1` on `s1.truenas` boot disk.
   - Switch `claw` (VM 109 on `s2`) from `cpu: x86-64-v2-AES` → `cpu: host`, add `balloon=0`, `queues=4`, `ssd=1`.

5. **Expose Hubble UI & Goldilocks Behind `internal-gateway` + Trim Stale ReplicaSets**
   - Add `HTTPRoute`s for `hubble.infra.zefirsroyal.cloud` and `goldilocks.infra.zefirsroyal.cloud` (ideally behind Authentik forward-auth).
   - Set `revisionHistoryLimit: 2` on apps so Trivy Operator stops scanning old inactive ReplicaSets.

6. **Right-Size `postgres-core` for Upgraded `t1` (96 GiB RAM)**
   - Now that `t1` has 96 GiB RAM and `t2` has 46 GiB RAM, bump `postgres-core` `shared_buffers` (`1GB → 2GB`), `effective_cache_size: 4GB`, `work_mem: 32MB`, and memory limits (`4Gi → 6Gi`), and run Goldilocks across namespaces to tighten over-allocated limits.

---

## Part 3: Next-Level Cluster Security Hardening

### P0 — Fix Real Security Bugs Caught in Live Audit

1. **Fix Tetragon `TracingPolicyNamespaced` Namespace Override Bug (CRITICAL)**
   - **Finding**: `clusters/homelab/infrastructure/15-tetragon/kustomization.yaml` sets top-level `namespace: security`, which silently rewrites `dmz-block-tmp-exec` and `identity-block-tmp-exec` from `dmz` and `identity` into `security`! As a result, neither policy is enforcing on `dmz` or `identity`.
   - **Fix**: Remove the top-level `namespace: security` key from `15-tetragon/kustomization.yaml` (the Helm chart already specifies `namespace: security`). After a 48h clean baseline, flip both policies from `action: Post` → **`action: Sigkill`** for real in-kernel `/tmp` & `/dev/shm` execution prevention, and add a policy blocking reads of `/var/run/secrets/kubernetes.io/serviceaccount/token` in `dmz`.

2. **Remove Full `cluster-admin` from `rakazo/kubernetes-mcp` + Add `CiliumNetworkPolicy` on `rakazo` (CRITICAL)**
   - **Finding**: `ClusterRoleBinding/rakazo-household-admin` grants `ServiceAccount/kubernetes-mcp` in `rakazo` full `cluster-admin` across the entire cluster, and namespace `rakazo` currently has **zero** `CiliumNetworkPolicy`s. A prompt injection against the AI agent could read `security/infisical-core-auth`, Authentik/Vaultwarden secrets, or wipe storage.
   - **Fix**: Replace `cluster-admin` with a custom least-privilege `ClusterRole` (read-only pods/nodes/events/metrics + targeted rollout/scale on non-sensitive namespaces; **explicitly deny `secrets`, `rbac`, `validatingadmissionpolicies`, `infisicalsecrets`, `security`, `identity`, `databases`**). Add a default-deny `CiliumNetworkPolicy` on `rakazo` (plus `monitoring` and `networking`).

3. **Harden SSH & Firewall on Proxmox Hypervisors (`s1`, `s2`, `s3`)**
   - **Finding**: All 3 Proxmox hosts allow `PermitRootLogin yes` and `PasswordAuthentication yes`.
   - **Fix**: Set `PermitRootLogin prohibit-password` and `PasswordAuthentication no` in `/etc/ssh/sshd_config.d/99-hardening.conf`, enable TOTP/WebAuthn 2FA for Proxmox web UI users, and enable Proxmox Host Firewall limiting `:8006` and `:22` to `Trusted` (`10.3.0.0/16`), Liferaft Pis (`10.0.10.50–52`), and `pve-exporter`.

### P1 — Close Remaining Cluster Hardening Gaps

4. **Pin `democratic-csi` Off `:latest` (37 CRITICAL / 266 HIGH CVEs)**
   - `democratic-csi` currently runs `:latest` (bypassing `disallow-latest-image-tag` because `storage` isn't bound). Pin a specific version/digest and extend the `disallow-latest-image-tag` CEL policy to cover `storage`, `monitoring`, `gitops`, and `security`.

5. **Expand CEL `ValidatingAdmissionPolicy` + Close Remaining Pod Security Gaps**
   - Current live baseline: 57 pods running as root/unset, 88 without `readOnlyRootFilesystem: true`, 157 without `hostUsers: false`.
   - Roll `_components/hardened-pod-security` across remaining app manifests and add native CEL policies enforcing `runAsNonRoot: true`, `capabilities.drop: ["ALL"]`, `disallow-privileged`, and `disallow-host-namespaces` on `tier1`, `tier2`, and `dmz`.

6. **Upgrade Cilium Security (`nodeEncryption` + FQDN Egress)**
   - Enable `encryption.nodeEncryption: true` (encrypts DRBD9 replication, etcd, and node-to-node traffic inside WireGuard).
   - Replace broad `toEntities: [world]` in `dmz` and `rakazo` `CiliumNetworkPolicy`s with DNS-aware `toFQDNs` allowlists.

7. **SSO-Protect All Remaining Admin UIs + CrowdSec Edge Expansion**
   - Wire **Grafana**, **Argo CD**, and **Komodo** to Authentik OIDC (disabling password logins except break-glass) and require WebAuthn/TOTP MFA for Authentik admins.
   - Clean up the 2 stale CrowdSec bouncer registrations (`cscli bouncers delete envoy-public-gateway`) and consider deploying `crowdsec-firewall-bouncer` (or UniFi bouncer) so CrowdSec bans also protect L4 game-server ports (`25565/tcp`, `8211/udp`), not only Envoy HTTP.
   - Tighten `ClientTrafficPolicy/strict-tls-policy` on `public-gateway` to `minVersion: "1.3"` (TLS 1.3 only).

### P2 — Hardware & Platform Hardening

8. **Talos LUKS2 Disk Encryption (TPM2) & SecureBoot UKI**
   - Enable TPM2-backed LUKS2 encryption for Talos `STATE` and `EPHEMERAL` partitions (`VolumeConfig` / `vTPM` in Proxmox `t1`–`t3` + hardware TPM on `t4`) so stolen/RMA'd NVMe drives expose zero plaintext Kubernetes secrets or container layers.
   - Audit `exposedsecretreports` findings on upstream images (`mealie`, `part-db`, `palworld` — confirm they are test fixtures vs leaked keys and add Trivy ignore rules only for verified false positives).
