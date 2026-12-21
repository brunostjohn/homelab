# Runbook: Zero-Downtime `s1` NVMe Replacement

Because `t1`, `t2`, and `t3` run 3-way etcd + 3-way Piraeus DRBD9 (`piraeus-ha`) + 3-instance CNPG `postgres-core`, losing `s1` (`10.0.0.11`) temporarily causes **zero outage** for Tier-0 (Liferaft Pis) and Tier-1 (Smart Home, Authentik, Vaultwarden, Postgres). Only `jabberwock` bulk media (on `s1.truenas`) pauses during the swap.

## 1. Pre-Flight Safety Check
1. Verify latest `s1.truenas` config tarball (`with secretseed`) and `s1` `/etc/pve` tarball exist in SeaweedFS `backups-infra-configs` (or trigger a fresh dump via TrueNAS UI).
2. Confirm `t2` and `t3` are `Ready` and all Piraeus DRBD9 volumes are `UpToDate` on `t2` + `t3`:
   ```zsh
   kubectl get nodes
   kubectl -n storage exec deploy/linstor-controller -- linstor resource list
   ```

## 2. Drain `t1` & Shut Down `s1`
1. Cordon and drain `t1`:
   ```zsh
   kubectl drain t1 --ignore-daemonsets --delete-emptydir-data
   ```
2. Shut down `t1` gracefully via Talos, then `s1.truenas`, then `s1` Proxmox:
   ```zsh
   talosctl shutdown -n 10.0.20.11
   ssh root@10.0.0.11 "qm shutdown 100 --timeout 120 && poweroff"
   ```

## 3. Swap NVMe & Reinstall Proxmox VE on `s1`
1. Physically replace `/dev/nvme0n1` (Phison E13) with the new NVMe.
2. Install fresh Proxmox VE with IP `10.0.0.11/16`, gateway `10.0.0.1`, DNS `10.0.10.50`, hostname `s1`.
3. Rejoin existing Proxmox cluster (`pvecm add 10.0.0.12`), enable `bridge_vlan_aware=1` on `vmbr0`, and verify IOMMU (`intel_iommu=on`) in GRUB/systemd-boot.

## 4. Restore `s1.truenas` (VM 100)
1. Recreate VM 100 (`s1.truenas`, 8c/16G, PCI passthrough `0000:03:00` LSI SAS2008 HBA, `order=1,up=60`).
2. Boot TrueNAS SCALE ISO, install onto 20G virtual disk, upload the saved `s1.truenas` config tarball (`System → General → Manage Configuration → Upload File`) — TrueNAS automatically imports `jabberwock` ZFS pool and all NFS shares intact!

## 5. Recreate `t1` (VM 201) & Auto-Resync
1. Recreate VM 201 (`t1`, `cpu: host`, `numa: 1`, `queues=8`, `discard=on,ssd=1`, `balloon=0`, OS disk + 120G Piraeus disk, `order=2`) and boot Talos ISO.
2. Apply config: `just talos-apply t1`.
3. Talos automatically rejoins etcd, Cilium, and Piraeus LINSTOR — DRBD9 resyncs all Tier-1 replicas back to 3-way redundancy in ~5 minutes. Uncordon `t1` if needed and verify `kubectl get nodes`.
