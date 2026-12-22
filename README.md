<br />

<p align="center">
  <img width="100" height="100" src="./docs/assets/server-icon.png">
</p>

<h3 align="center">Homelab</h3>

<p align="center">
  <sub>
    A declaratively configured, GitOps-driven Talos Kubernetes cluster and dual-Pi HA Liferaft stack — plus some other stuff I use to keep myself sane.
  </sub>
</p>

<br />
<hr />
<br />

<details>
  <summary>
    <b>Hardware</b>
  </summary>
  
  <br />

  <ul>
    <li>
      <a href="https://ui.com/eu/en/cloud-gateways/large-scale">UniFi Dream Machine Pro</a> - Gateway, VLANs &amp; IPS Firewall
    </li>
    <li>
      <a href="https://ui.com/eu/en/switching/enterprise">UniFi Aggregation</a> - 10G Aggregating Switch
    </li>
    <li>
      <a href="https://ui.com/eu/en/switching/professional-max">UniFi Switch Pro Max 24 PoE</a> - Main Switch + UniFi UPS 2U
    </li>
    <li>
      3× Proxmox VE hosts (<code>s1</code>, <code>s2</code>, <code>s3</code>) - Talos control-plane VMs (<code>t1</code>–<code>t3</code>) &amp; TrueNAS storage VMs
    </li>
    <li>
      2× <a href="https://www.raspberrypi.com/products/raspberry-pi-5/">Raspberry Pi 5</a> (PoE) - Out-of-band HA Liferaft (Blocky DNS, Keepalived VIP, Tailscale router, Gatus, UPS watchdog, Cloudflare DDNS)
    </li>
    <li>
        <p>Big guy server (<code>t4</code> bare-metal GPU worker)</p>
        <img src="./docs/assets/bigguy-fastfetch.png" alt="Fastfetch screenshot" />
    </li>
  </ul>

  <br />

  <img src="./docs/assets/rack-pic.jpg" alt="Rack mounted server hardware" />

  <p>It's all rack mountable? <b>Always has been.</b></p>
</details>

<details>
  <summary>
    <b>Software</b>
  </summary>

  <br />

  <p>Kubernetes Cluster (<code>clusters/homelab/</code>)</p>
  <ul>
    <li>
      <a href="https://www.talos.dev/">Talos Linux</a> - Immutable, API-driven Kubernetes OS (no SSH, host firewall, UserNS + gVisor sandboxing).
    </li>
    <li>
      <a href="https://argo-cd.readthedocs.io/">ArgoCD</a> &amp; <a href="https://kustomize.io/">Kustomize</a> - Full GitOps App-of-Apps reconciliation with automated Renovate PRs.
    </li>
    <li>
      <a href="https://cilium.io/">Cilium</a> (eBPF, L2 LB, zero-trust NetworkPolicies) &amp; <a href="https://gateway.envoyproxy.io/">Envoy Gateway</a> + <a href="https://www.crowdsec.net/">CrowdSec</a> WAF/bouncer.
    </li>
    <li>
      <a href="https://piraeus.io/">Piraeus / LINSTOR</a> (2-way DRBD HA SSD), <a href="https://seaweedfs.com/">SeaweedFS</a> S3, <a href="https://cloudnative-pg.io/">CloudNativePG</a>, <a href="https://litestream.io/">Litestream</a>, and <a href="https://infisical.com/">Infisical Cloud</a> secrets.
    </li>
    <li>
      Observability via kube-prometheus-stack, VictoriaLogs, Tetragon, Trivy Operator, and external Gatus + Healthchecks.io heartbeats.
    </li>
  </ul>

  <br />

  <p>Out-of-Band Liferaft &amp; Hosts (<code>hosts/</code>)</p>
  <ul>
    <li>
      Dual Raspberry Pi 5s managed via <a href="https://komo.do/">Komodo</a> running Keepalived VRRP VIP, Blocky DNS, Tailscale subnet/exit router, Gatus, Cloudflare DDNS, and NUT/UPS graceful shutdown watchdog.
    </li>
  </ul>

  <br />

  <p>Tooling &amp; Docs</p>
  <ul>
    <li>
      <a href="https://just.systems/">just</a> - Repo validation (<code>gitleaks</code>, <code>kustomize</code>, <code>kubeconform</code>) and Talos config rendering (<code>talos/render.sh</code>).
    </li>
    <li>
      Human docs: <a href="./docs/admin-guide.md">Admin Guide</a> · <a href="./docs/observability-grafana.md">Grafana &amp; Observability</a> · <a href="./docs/security-operations.md">Security Operations</a> · <a href="./docs/optimization-roadmap.md">Optimization Roadmap</a>
    </li>
  </ul>
</details>

<details>
  <summary>
    <b>Should I run this on my machine(s)?</b>
  </summary>

  <h3> HELL NO </h3>

  <p>
    I am right now in the middle of migrating over the 6 different Git repositories I have on my cluster to GitHub. Even when I'm done migrating stuff here, running this on your set-up might be a bad idea. Please do that <i>only if you know what you're doing</i>, and don't expect to be supported by me in the process. I'm only putting this out here for people to learn from it and to be able to easier talk about my hobby with other people that share it.
  </p>

</details>
