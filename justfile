set shell := ["zsh", "-euo", "pipefail", "-c"]

# List available homelab tasks
default:
  @just --list

# Validate all Kustomize overlays, Kubernetes schemas, YAML, and secret hygiene
validate:
  @echo "==> Running gitleaks (git-tracked & staged files)..."
  gitleaks detect --source . --redact
  @echo "==> Validating Kustomize overlays & schemas..."
  @for dir in $(find clusters/homelab -name kustomization.yaml -not -path '*/_components/*' -exec dirname {} \; | sort); do \
    echo "  -> $dir"; \
    kustomize build --enable-helm "$dir" | kubeconform -strict -ignore-missing-schemas -summary; \
  done

# Generate Talos v1.14.8 machine configs into gitignored talos/clusterconfig/
talos-gen:
  ./talos/render.sh

# Preview Talos machine config diff on a node (e.g. just talos-diff t1)
talos-diff node:
  @IP=$(awk '/addresses:/{getline; gsub(/[^0-9.\/]/,""); split($0,a,"/"); print a[1]; exit}' "talos/patches/{{node}}.yaml"); \
  talosctl --talosconfig talos/clusterconfig/talosconfig apply-config --dry-run --nodes "$IP" --file "talos/clusterconfig/homelab-{{node}}.yaml"

# Apply Talos machine config to a node (e.g. just talos-apply t1)
talos-apply node:
  @IP=$(awk '/addresses:/{getline; gsub(/[^0-9.\/]/,""); split($0,a,"/"); print a[1]; exit}' "talos/patches/{{node}}.yaml"); \
  talosctl --talosconfig talos/clusterconfig/talosconfig apply-config --nodes "$IP" --file "talos/clusterconfig/homelab-{{node}}.yaml"

# Rolling Talos OS upgrade on one node (e.g. just talos-upgrade t1)
talos-upgrade node:
  @IP=$(awk '/addresses:/{getline; gsub(/[^0-9.\/]/,""); split($0,a,"/"); print a[1]; exit}' "talos/patches/{{node}}.yaml"); \
  IMG=$(awk -F'"' '/^VM_IMAGE=/{print $2}' talos/render.sh); \
  if [ "{{node}}" = "t4" ]; then IMG=$(awk -F'"' '/^GPU_IMAGE=/{print $2}' talos/render.sh); fi; \
  VER=$(awk -F'"' '/^TALOS_VERSION=/{print $2}' talos/render.sh); \
  IMG="${IMG/\$\{TALOS_VERSION\}/$VER}"; \
  echo "Upgrading {{node}} ($IP) to ${IMG}..."; \
  talosctl --talosconfig talos/clusterconfig/talosconfig upgrade --nodes "$IP" --image "${IMG}" --preserve --wait

# Trigger the automated weekly PG 18 + etcd restore verification drill now
dr-test:
  kubectl create job --from=cronjob/backup-restore-verify "dr-verify-manual-$(date +%s)" -n gitops
  @echo "Job created! Watch with: kubectl logs -n gitops -l job-name=dr-verify-manual -f"

# Preview Ansible drift across all 7 non-Talos Linux hosts (optional limit, e.g. just hosts-diff forge)
hosts-diff limit="all":
  cd hosts/ansible && ansible-playbook site.yml --limit "{{limit}}" --check --diff

# Converge all 7 non-Talos Linux hosts via Ansible (optional limit, e.g. just hosts-apply liferaft)
hosts-apply limit="all":
  cd hosts/ansible && ansible-playbook site.yml --limit "{{limit}}" --diff

# Create the `forge` Proxmox VM (VMID 110 on s1, 10.0.15.20) via cloud-init
forge-create:
  ./hosts/forge/create-vm.sh

# Idempotently converge `forge` via Ansible
forge-provision:
  cd hosts/ansible && ansible-playbook site.yml --limit forge --diff
