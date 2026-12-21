# Runbook: Adding a New App (15-Line Hardened GitOps Pattern)

All apps under `clusters/homelab/apps/<namespace>/<app>/` and `clusters/homelab/dmz/<namespace>/<app>/` are auto-discovered by Argo CD `ApplicationSet`s.

## Steps
1. Create a folder: `clusters/homelab/apps/<namespace>/<app>/`
2. Add any secrets in Hosted Infisical Cloud EU (`homelab-core` at `/<namespace>/<app>`, or `homelab-dmz` for DMZ apps).
3. Create `kustomization.yaml` pulling in the shared security components:
   ```yaml
   apiVersion: kustomize.config.k8s.io/v1beta1
   kind: Kustomization
   namespace: tools
   resources:
     - deployment.yaml
     - service.yaml
     - httproute.yaml
     - netpol.yaml
     - secret.yaml
   components:
     - ../../../_components/hardened-pod-security
   ```
4. Never use `:latest` image tags (blocked by CEL `ValidatingAdmissionPolicy`). Pin a semver tag — Renovate will pin its SHA256 digest automatically.
5. Set `hostUsers: false` on stateless, `piraeus-ha`, and `local-path` pods (omit only on NFS-mounting pods). For public apps in `dmz`, set `runtimeClassName: gvisor` and bind `HTTPRoute` to `public-gateway`.
6. Run `just validate`, commit, and push to `main` — Argo CD deploys automatically!
