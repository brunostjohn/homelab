# Security Operations Guide

How this homelab's defense-in-depth stack works in practice and how to inspect alerts, unblock false positives, and triage vulnerabilities.

---

## 1. Defense-in-Depth Layers

| Layer | Technology | What It Enforces |
| :--- | :--- | :--- |
| **1. Perimeter, SIEM & VLANs** | UniFi UDM Pro (ZBF + Suricata 8 IPS + Honeypots) + VLAN 50 DMZ | Only ports `443/tcp` (Envoy DMZ), `25565/tcp` (Minecraft), `8211/udp` (Palworld) enter VLAN 50 DMZ; IoT/DMZ isolated; all UDM Pro firewall/IPS/admin logs stream live to VictoriaLogs SIEM (`10.0.30.26:514`). |
| **2. Edge WAF & Rate Limit** | Envoy Gateway + CrowdSec LAPI/AppSec + `envoy-proxy-bouncer` | 15k+ community IP blocklist + real-time HTTP/CVE/path-traversal banning + `120 req/min` per-IP rate limit + strict TLS & security headers. |
| **3. Sandbox & Isolation** | gVisor (`runsc`) + Rootless + UserNS (`hostUsers: false`) | All public HTTP pods in `dmz` execute inside a user-space kernel (`gVisor`) with read-only rootfs and all Linux capabilities dropped. |
| **4. Pod Network & Encryption** | Cilium eBPF (Native + WireGuard + Maglev + eBGP) + Default-Deny CNP | Transparent WireGuard encryption across all cluster nodes; default-deny egress blocks RFC1918 LAN, Proxmox, TrueNAS, UDM, Talos, and `kube-apiserver`. |
| **5. Host & Kernel Runtime** | Talos immutable OS + Talos Host Firewall + Tetragon eBPF EDR | Read-only immutable OS (no SSH, no shell); in-kernel eBPF `Sigkill` on `/tmp` exec in `dmz`/`identity`, plus detection for `unshare`/`setns`/`ptrace`, kernel module loads (`init_module`/`finit_module`), suspicious net tools (`nc`/`nmap`/`socat`/`xmrig`), and sensitive host reads (`/etc/shadow`, `/var/lib/kubelet`, `/proc/kcore`). |
| **6. Admission Control** | Native K8s CEL `ValidatingAdmissionPolicy` | Blocks `:latest` tags, mounted app SA tokens, non-gVisor pods in `dmz`, `hostPath` mounts, and dangerous Linux capabilities (`SYS_ADMIN`, `NET_ADMIN`, `SYS_PTRACE`, `SYS_MODULE`, `DAC_OVERRIDE`) across app namespaces. |
| **7. Vulnerability Scanning** | Trivy Operator | Continuous CVE, misconfiguration, RBAC, and exposed-secret scanning (SBOM CRDs disabled to protect etcd). |
| **8. Secrets Blast-Radius** | Hosted Infisical Cloud EU (5 Projects) | All 4 runtime identities have org role `no-access` and single-project `viewer`; break-glass keys live in human-only `homelab-recovery`. |
| **9. DNS Filtering** | Blocky HA on Liferaft Pis | HaGeZi Pro + Threat-Intel C2/malware blocklists enforced on LAN & Tailnet; private `*.zefirsroyal.cloud` is NXDOMAIN publicly. |

---

## 2. CrowdSec Day-2 Operations

CrowdSec runs in namespace `security` (`crowdsec-lapi`, `crowdsec-agent` DaemonSet, `crowdsec-appsec` WAF, and 2× `envoy-proxy-bouncer` replicas wired into `public-gateway` via `SecurityPolicy/public-gateway-cors-and-headers`).

```zsh
# View active bans (local detections + community blocklist summary)
kubectl -n security exec deploy/crowdsec-lapi -- cscli decisions list

# View recent triggered alerts (probing, CVE attempts, brute force)
kubectl -n security exec deploy/crowdsec-lapi -- cscli alerts list -l 25

# Check bouncer connectivity & blocked-request counters
kubectl -n security exec deploy/crowdsec-lapi -- cscli bouncers list
kubectl -n security exec deploy/crowdsec-lapi -- cscli metrics

# Unban a false-positive IP immediately
kubectl -n security exec deploy/crowdsec-lapi -- cscli decisions delete --ip <IP_ADDRESS>

# Manually ban an abusive IP for 24h
kubectl -n security exec deploy/crowdsec-lapi -- cscli decisions add --ip <IP_ADDRESS> --duration 24h --reason "manual ban"
```

---

## 3. Tetragon Runtime Security (eBPF)

Tetragon watches kernel syscalls and process executions with near-zero overhead. Policies live in `clusters/homelab/infrastructure/15-tetragon/tracing-policies.yaml`.

```zsh
# List loaded TracingPolicies
kubectl get tracingpolicies,tracingpoliciesnamespaced -A

# Stream live eBPF security events from a node (e.g. t1)
POD=$(kubectl -n security get pod -l app.kubernetes.io/name=tetragon --field-selector spec.nodeName=t1 -o jsonpath='{.items[0].metadata.name}')
kubectl -n security exec -it "$POD" -c tetragon -- tetra getevents -o compact

# Filter events to a specific namespace (e.g. dmz or identity)
kubectl -n security exec -it "$POD" -c tetragon -- tetra getevents -o compact --namespace dmz
```

---

## 4. Trivy Operator Vulnerability & Secret Triage

Trivy Operator runs in `security` and stores `VulnerabilityReport`, `ConfigAuditReport`, `ExposedSecretReport`, and `RbacAssessmentReport` CRDs per workload.

```zsh
# Top workloads with CRITICAL or HIGH CVEs
kubectl get vulnerabilityreports -A -o json | jq -r '
  [.items[] | {
    ns: .metadata.namespace,
    name: .metadata.name,
    img: "\(.report.artifact.repository):\(.report.artifact.tag)",
    crit: .report.summary.criticalCount,
    high: .report.summary.highCount
  }] | map(select(.crit > 0)) | sort_by(-.crit, -.high) | .[0:20]
  | .[] | "\(.ns)/\(.name) [\(.img)] CRIT=\(.crit) HIGH=\(.high)"'

# Check exposed secret findings inside container images
kubectl get exposedsecretreports -A -o json | jq -r '
  .items[] | select((.report.secrets // []) | length > 0)
  | "\(.metadata.namespace)/\(.metadata.name): \([.report.secrets[] | "\(.ruleID) (\(.target))"] | unique | join(", "))"'

# Inspect full CVE list for one workload
kubectl -n <ns> get vulnerabilityreport <report-name> -o json | jq -r '
  .report.vulnerabilities[] | select(.severity == "CRITICAL")
  | "\(.vulnerabilityID) | \(.resource) \(.installedVersion) -> \(.fixedVersion // "no fix") | \(.title)"'
```

---

## 5. Cilium Network Policy & Hubble Debugging

When an app fails to connect after a deploy or upgrade, check whether a `CiliumNetworkPolicy` dropped the packet:

```zsh
# Check dropped flows cluster-wide via Cilium CLI on a node
kubectl -n kube-system exec ds/cilium -c cilium-agent -- hubble observe --verdict DROPPED --last 30

# Filter Hubble drops for one namespace
kubectl -n kube-system exec ds/cilium -c cilium-agent -- hubble observe --namespace dmz --verdict DROPPED --last 20

# Verify WireGuard node-to-node encryption peers (should show 3 peers on each of the 4 nodes)
kubectl -n kube-system exec ds/cilium -c cilium-agent -- cilium-dbg encrypt status
```

---

## 6. Kubernetes API Audit Logs

`kube-apiserver` logs all `secrets`, `pods/exec`, `pods/attach`, `pods/portforward`, RBAC, admission policy, and DMZ/identity/security mutations to `/var/log/audit/kube/kube-apiserver.log` on `t1`–`t3` (configured in `talos/patches/controlplane.yaml`).

```zsh
# Tail live K8s API audit logs on t1
talosctl -n 10.0.20.11 read /var/log/audit/kube/kube-apiserver.log | tail -n 20 | jq -c '{ts: .stageTimestamp, user: .user.username, verb, ns: .objectRef.namespace, res: .objectRef.resource, name: .objectRef.name, code: .responseStatus.code}'
```
