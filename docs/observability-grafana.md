# Observability Playbook: Grafana, Prometheus, Alertmanager, VictoriaLogs & Gatus

How metrics, logs, dashboards, and alerts work across this homelab — and how to actually use them when something breaks.

---

## 1. Architecture at a Glance

```
In-Cluster Monitoring (namespace: monitoring, Tier-1 piraeus-ha storage)
├── Prometheus (15d / 15GB cap, cluster-wide ServiceMonitor/PodMonitor discovery)
│   ├── Scrapes: K8s nodes, kubelet, cAdvisor, etcd, Cilium (BGP/eBPF), Hubble,
│   │            Envoy Gateway & proxies, CNPG Postgres, RabbitMQ, SeaweedFS,
│   │            Cert-Manager, Tetragon, CrowdSec (LAPI/Agent/AppSec), Trivy,
│   │            KEDA, VolSync, Rakazo/Honcho
│   ├── External Exporters:
│   │   ├── unifi-poller (UniFi UDM Pro, switches, APs, clients)
│   │   ├── pve-exporter (Proxmox s1, s2, s3 hypervisor CPU/RAM/storage)
│   │   ├── nut-exporter (UniFi UPS 2U battery/runtime/load/watts @ 10.0.69.67:3493)
│   │   └── proxmox-hosts-node (s1–s3 node_exporter :9100 + TrueNAS ZFS & reboot-required)
│   └── Liferaft Pis: node-exporter (:9100), Blocky (:4000), Gatus (:8080)
├── Alertmanager (2 HA replicas)
│   ├── Watchdog alert (every 5m) ──▶ Healthchecks.io dead-man's switch
│   ├── severity=critical          ──▶ Discord #homelab-critical
│   └── severity=warning           ──▶ Discord #homelab-ops
├── VictoriaLogs (30d retention, 20Gi piraeus-ha)
│   ├── victoria-logs-collector DaemonSet (pod logs, Tetragon events, K8s API audit)
│   └── Native SIEM Syslog VIP 10.0.30.26:514 (UDM Pro firewall, IPS/Suricata, BGP, admin)
├── Grafana (https://grafana.infra.zefirsroyal.cloud)
└── Goldilocks (https://goldilocks.infra.zefirsroyal.cloud)

Out-of-Band Watchdog (pi-1 10.0.10.51 & pi-2 10.0.10.52 — survives K8s outage)
└── Gatus (http://10.0.10.50:8080) ──▶ Discord alerts (only active Keepalived MASTER fires)
```

---

## 2. Using Grafana (`https://grafana.infra.zefirsroyal.cloud`)

### Logging In
- **URL**: `https://grafana.infra.zefirsroyal.cloud` (LAN / Tailscale only)
- **Credentials**: Stored in Infisical Cloud EU at `homelab-core` → `prod` → `/monitoring/grafana` (`admin-user` / `admin-password`).

### Pre-Installed Datasources
1. **Prometheus** (`default`) — all infrastructure, Kubernetes, Proxmox, UniFi, and Liferaft metrics.
2. **Alertmanager** — view active/silenced alerts and create maintenance silences directly inside Grafana (**Alerting → Silences**).
3. **VictoriaLogs** — log explorer using LogsQL (see Section 5).

### Built-In Dashboards to Bookmark
Open **Dashboards → General** in Grafana:
- **Kubernetes / Compute Resources / Cluster** — overall CPU/RAM utilization across `t1`–`t4` and top-consuming namespaces.
- **Kubernetes / Compute Resources / Node (Pods)** — drill into a single node (e.g. `t1`, `t2`, `t4` GPU).
- **Kubernetes / Persistent Volumes** — live disk usage per PVC (alerts fire at `>85%`, Postgres PVCs at `>75%` warning / `>85%` critical).
- **etcd** — Raft leader changes, fsync latency, DB size (`DB Size` should stay well under `150 MB`; spikes usually indicate CRD bloat).
- **Node Exporter / Nodes** — Linux kernel CPU iowait, memory pressure, disk I/O, network bandwidth on `t1`–`t4` **and** `pi-1`/`pi-2`.
- **CoreDNS** & **API Server** — DNS latency, API request latency, and 5xx rates.

> **Tip — Importing Community Dashboards**: In Grafana go to **Dashboards → New → Import** and paste the Grafana.com ID (select `Prometheus` as datasource):
> - **UniFi Poller (Client / USG / USW / UAP Insights)**: `11315`, `11311`, `11312`, `11314`
> - **Proxmox via `pve-exporter`**: `10347`
> - **CloudNativePG PostgreSQL**: `20417`
> - **Blocky DNS**: `13768`
> - **Cilium / Hubble Metrics**: `16611`, `16612`
> - **CrowdSec Overview**: `21419`
>
> *(Persisted automatically on Grafana's `piraeus-ha` 5Gi PVC; to make dashboards 100% GitOps-declarative, drop their JSON into ConfigMaps labeled `grafana_dashboard: "1"` in `clusters/homelab/infrastructure/17-monitoring/`.)*

---

## 3. Useful PromQL Queries (Grafana → Explore → Prometheus)

Copy-paste these straight into **Explore** (`Prometheus` datasource):

### Cluster & Node Health
```promql
# Memory utilization % per Talos node
100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)

# Top 10 pods by RAM usage (working set)
topk(10, sum by (namespace, pod) (container_memory_working_set_bytes{container!=""}))

# Top 10 pods by CPU cores used (5m average)
topk(10, sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m])))

# Pods restarting in the last hour
sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total[1h])) > 0
```

### Storage, Databases & Certs
```promql
# PVCs over 70% full
100 * (kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes) > 70

# etcd DB size in MB (alert yourself if this creeps past ~150 MB)
etcd_mvcc_db_total_size_in_bytes / 1024 / 1024

# etcd 99th-percentile WAL fsync latency (healthy < 10ms, trouble > 50ms)
histogram_quantile(0.99, sum(rate(etcd_disk_wal_fsync_duration_seconds_bucket[5m])) by (le, instance))

# Days remaining until each TLS certificate expires
(certmanager_certificate_expiration_timestamp_seconds - time()) / 86400

# Postgres WAL archiver failures (last 1h)
increase(cnpg_pg_stat_archiver_failed_count[1h])
```

### Security & Networking (Cilium / Hubble / Tetragon / Blocky / UniFi)
```promql
# Cilium network policy drops by source -> destination namespace
sum by (source_namespace, destination_namespace, reason) (rate(hubble_drop_total[5m])) > 0

# Tetragon security policy triggers (last 24h)
sum by (policy) (increase(tetragon_policy_events_total[24h]))

# Blocky DNS queries per second & % blocked (pi-1 & pi-2)
sum(rate(blocky_query_total[5m]))
100 * sum(rate(blocky_response_total{response_type="BLOCKED"}[5m])) / sum(rate(blocky_response_total[5m]))

# Proxmox hypervisor CPU & RAM usage (s1, s2, s3)
100 * pve_cpu_usage_ratio{id=~"node/.*"}
100 * (pve_memory_usage_bytes{id=~"node/.*"} / pve_memory_size_bytes{id=~"node/.*"})

# UniFi gateway & AP client counts
unpoller_device_stat_num_sta
```

---

## 4. Alerting & Maintenance Silences

### What Fires Where
Defined in `clusters/homelab/infrastructure/17-monitoring/alert-rules.yaml` and routed by `alertmanager-config.yaml`:

| Alert | Threshold | Destination |
| :--- | :--- | :--- |
| `Watchdog` (heartbeat) | Every 5 min | Healthchecks.io (alerts if Prometheus/Alertmanager dies) |
| `HomelabSmartHomeDown` | Home Assistant / Z2M 0 pods for 2m | Discord `#homelab-critical` |
| `HomelabMqttClusterDegraded` | EMQX 3-node cluster <2/3 ready for 2m | Discord `#homelab-critical` |
| `HomelabZigbeeBridgeOffline` | Zigbee2MQTT radio/bridge offline or metrics absent >2m | Discord `#homelab-critical` |
| `HomelabZigbeePermitJoinOpen` | Zigbee pairing left open >30m | Discord `#homelab-ops` |
| `HomelabZigbeeBackupStale` | Nightly Z2M S3 backup >36h stale | Discord `#homelab-ops` |
| `HomelabIdentityDown` | Authentik / Vaultwarden 0 pods for 2m | Discord `#homelab-critical` |
| `HomelabTetragonRuntimeEvent` | Any Tetragon policy hit in 5m | Discord `#homelab-critical` |
| `HomelabHubblePolicyDropSpike` | `POLICY_DENIED` > 1/sec for 2m | Discord `#homelab-critical` |
| `HomelabPostgresPVCCritical` / `WALArchivingFailing` | >85% full or >3 WAL failures in 15m | Discord `#homelab-critical` |
| `HomelabDiskHighUsage` / `PostgresPVCWarning` | >85% PVC (>75% Postgres) | Discord `#homelab-ops` |
| `HomelabCertExpiringSoon` | Cert <14 days from expiry | Discord `#homelab-ops` |
| `HomelabTrueNASPoolDegraded` / `HighUsage` | ZFS pool unhealthy or >85% full | Discord `#homelab-critical` / `#homelab-ops` |
| `HomelabUPSOnBattery` / `LowBattery` | UniFi UPS 2U on battery or <50% charge | Discord `#homelab-critical` |
| `HomelabBGPPeerDown` | Cilium ↔ UDM Pro eBGP session down >2m | Discord `#homelab-critical` |
| `HomelabProxmoxRebootRequired` | Kernel update pending on `s1`–`s3` | Discord `#homelab-ops` |
| `HomelabPostgresBackupStale` | No CNPG backup in >36h | Discord `#homelab-ops` |
| **Gatus (Liferaft Pis)** | 15 endpoint probes every 60s (2 failures) | Discord (independent of K8s!) |

### Muting Alerts Before Planned Maintenance
1. Open Grafana → **Alerting → Silences → New silence**.
2. Add a matcher, e.g.:
   - Mute one namespace: `namespace = media`
   - Mute one node drain: `node = t1` or `alertname =~ ".*"` (for a 15-minute maintenance window)
3. Set duration & comment, click **Submit**.

---

## 5. Logs & UniFi SIEM in VictoriaLogs

VictoriaLogs (`http://victorialogs-victoria-logs-single-server.monitoring.svc.cluster.local:9428`, 30-day retention) is pre-wired as a datasource in Grafana (**Explore → VictoriaLogs**) and ingests both **cluster logs** (`victoria-logs-collector` DaemonSet) and **UDM Pro SIEM syslog** (`10.0.30.26:514`, Cilium LB `externalTrafficPolicy: Local` locked strictly to `10.0.0.1/32`).

Example **LogsQL** queries:
```logsql
# UniFi UDM Pro SIEM — Suricata IPS detections & firewall blocks (last 24h)
remote_ip:10.0.0.1 AND (suricata OR BLOCK OR DROP)

# UniFi UDM Pro SIEM — FRR BGP / daemon events
remote_ip:10.0.0.1 AND bgpd

# All errors in namespace dmz over the last hour
kubernetes.pod_namespace:dmz AND (error OR panic OR fatal)

# Envoy public-gateway 5xx responses
kubernetes.pod_name:~"envoy-networking-public-gateway.*" AND response_code:>=500

# Tetragon process execution events in dmz or identity
kubernetes.pod_namespace:in(dmz, identity) AND process_exec:*
```

---

## 6. Out-of-Band Gatus Status Page (`http://10.0.10.50:8080`)

Gatus runs on both `pi-1` (`10.0.10.51:8080`) and `pi-2` (`10.0.10.52:8080`) and monitors 15 critical checks across Core K8s, Envoy, Smart Home, Identity, Immich, Jellyfin, Public DMZ (`i.zefirsroyal.cloud`, `go.zefirsroyal.cloud`, Minecraft), Proxmox `s1`–`s3`, TrueNAS `jabberwock` & `floof`, and the peer Pi.

- Only the current Keepalived `MASTER` Pi fires Discord webhooks (prevents duplicate alerts).
- Config lives in `hosts/liferaft/gatus.yaml`.
- Quick CLI check:
  ```zsh
  curl -fsS http://10.0.10.50:8080/api/v1/endpoints/statuses | jq -r '.[] | "\(.group)/\(.name): \(if .results[-1].success then "OK" else "FAIL" end)"'
  ```

---

## 7. Right-Sizing Workloads with Goldilocks

Goldilocks watches VPA recommendations across namespaces so you aren't guessing CPU/memory requests and limits:
```zsh
kubectl -n monitoring port-forward svc/goldilocks-dashboard 8080:80
```
Open `http://localhost:8080`, switch between **Guaranteed** and **Burstable** QoS views, and compare recommended requests/limits against your Git manifests.
