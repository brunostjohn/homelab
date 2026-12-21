# Runbook: Rolling Talos Linux & Kubernetes Upgrades

Renovate holds Talos, Cilium, Piraeus, SeaweedFS, and CNPG updates as manual PRs with rendered YAML diffs.

## 1. Upgrade Talos OS (One Node at a Time)
1. Update `talosVersion` (and Image Factory schematic if extensions changed) in `talos/talconfig.yaml`.
2. Regenerate configs: `just talos-gen` and inspect diff: `just talos-diff t1`.
3. Upgrade one node at a time, verifying etcd + Piraeus health between nodes (`t4` → `t3` → `t2` → `t1`):
   ```zsh
   just talos-upgrade t4
   just talos-upgrade t3
   just talos-upgrade t2
   just talos-upgrade t1
   ```

## 2. Upgrade Kubernetes Control Plane & Kubelets
```zsh
talosctl upgrade-k8s --nodes 10.0.20.11 --to <new-k8s-version> --dry-run
talosctl upgrade-k8s --nodes 10.0.20.11 --to <new-k8s-version>
```
Then update `kubernetesVersion` in `talos/talconfig.yaml`, run `just talos-gen`, commit, and push.
