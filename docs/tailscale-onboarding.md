# Tailscale Client Onboarding Guide (Mobile & Laptops)

How private remote access to `*.zefirsroyal.cloud` works — and step-by-step instructions for setting up your own devices or onboarding family & friends onto the homelab tailnet.

---

## 1. How It Actually Works (30-Second Mental Model)

Your homelab is **private by default**. Almost every app (`zefirsroyal.cloud`, `window.zefirsroyal.cloud`, `birds.zefirsroyal.cloud`, `thekingdom.zefirsroyal.cloud`, `grafana.infra.zefirsroyal.cloud`, etc.) has **no public IP** — publicly they return `NXDOMAIN` or are unreachable.

Instead, two PoE Raspberry Pi 5s (**Liferaft HA pair**: `liferaft-pi1` at `10.0.10.51` and `liferaft-pi2` at `10.0.10.52`, sharing VIP `10.0.10.50`) run independently of Kubernetes and provide three things over **Tailscale** (`brunostjohn.github` tailnet, MagicDNS suffix `tail175b0.ts.net`):

```
Phone / Laptop (anywhere on Earth)
   │  WireGuard encrypted tunnel (Tailscale)
   ▼
liferaft-pi1 (100.75.92.5)  ◄── Active/Active HA failover ──►  liferaft-pi2 (100.108.201.117)
   │  Subnet Routers advertising:
   │    • 10.0.0.0/16   (Proxmox, TrueNAS, Talos, Envoy internal-gateway 10.0.30.10, LAN)
   │    • 10.10.0.0/16  (Liferaft Pis & Blocky DNS 10.0.10.50)
   │    • 10.50.0.0/24  (VLAN 50 DMZ VIPs — avoids WAN hairpin!)
   │    • 0.0.0.0/0 + ::/0 (Optional Exit Node — route ALL internet traffic through home!)
   ▼
Blocky HA DNS (10.0.10.50 / .51 / .52)
   • Resolves *.zefirsroyal.cloud -> 10.0.30.10 (Envoy internal-gateway)
   • Blocks ads, trackers, and malware (HaGeZi Pro + Threat Intel)
```

> [!TIP]
> **Why two Pis?** Both `liferaft-pi1` and `liferaft-pi2` advertise the exact same subnets and run Blocky DNS. If one Pi reboots for an OS update or loses power, Tailscale automatically fails over to the other Pi within seconds — even if the entire Kubernetes cluster is offline!

---

## 2. Admin One-Time Tailscale Console Check (Verify Once)

Before onboarding devices, verify these four settings in the **[Tailscale Admin Console](https://login.tailscale.com/admin)**:

1. **Machines → Subnet Routes & Exit Nodes**:
   - Confirm both `liferaft-pi1` and `liferaft-pi2` have **approved** routes for:
     - `10.0.0.0/16`
     - `10.10.0.0/16`
     - `10.50.0.0/24`
     - **Exit node** (optional, enables full-tunnel home VPN + ad-blocking when on hotel/cafe Wi-Fi).
2. **DNS → Nameservers (Split DNS — CRITICAL!)**:
   - **MagicDNS**: **Enabled**.
   - **Split DNS** for domain `zefirsroyal.cloud`:
     - Add nameservers **`10.0.10.51`** and **`10.0.10.52`** (or VIP **`10.0.10.50`**).
     - Using Split DNS means **only** `*.zefirsroyal.cloud` queries go to your home Blocky DNS while normal internet DNS stays local and fast.
   - *(Optional — Ad-Blocking Everywhere)*: If you want Blocky ad-blocking on cellular/away Wi-Fi too, add `10.0.10.51` and `10.0.10.52` under **Global Nameservers** and toggle **Override local DNS** ON.
3. **DNS → Search Domains**: *(Optional)* Not required; all apps use full `*.zefirsroyal.cloud` FQDNs.
4. **Access Controls (ACLs)** — Choose who gets access to what:
   - **Your own devices** (logged in as `brunostjohn@`): Full access to `10.0.0.0/16` (infra, SSH, Proxmox, TrueNAS, Talos, and all apps).
   - **Family / Friends** (invited as members or via a Tailscale group, e.g. `group:family`): Restrict them strictly to **`10.0.30.10:443`** (Envoy `internal-gateway` HTTPS apps only) + **`10.0.10.50:53`** (Blocky DNS) — they **cannot** reach Proxmox, TrueNAS, Talos, SSH, or LAN devices!

### Declarative GitOps Source of Truth

Tailscale ACLs (`grants`, `tagOwners`, `autoApprovers`, `ssh`, and built-in security `tests`) and DNS (`magicDNS` + `zefirsroyal.cloud` Split DNS) are **managed declaratively via GitOps** (zero Terraform, zero emails in Git):
- Policy file: [`tailscale/policy.hujson`](../tailscale/policy.hujson)
- DNS config: [`tailscale/dns.json`](../tailscale/dns.json)
- Workflow: [`.github/workflows/tailscale-gitops.yml`](../.github/workflows/tailscale-gitops.yml) (`tailscale/gitops-acl-action@v1.5.2` + `tailscale/sync-dns.py`) — validates & runs policy assertions on every PR, and applies on push to `main`.

### Reference Tailscale Policy Overview

```jsonc
{
  "tagOwners": {
    "tag:liferaft-router": ["autogroup:admin"],
    "tag:devbox": ["autogroup:admin"]
  },
  "groups": {
    "group:family": [
      // Add invited family/friends' Tailscale login emails here:
      // "friend@example.com"
    ]
  },
  "autoApprovers": {
    "routes": {
      "10.0.0.0/16": ["tag:liferaft-router"],
      "10.10.0.0/16": ["tag:liferaft-router"],
      "10.50.0.0/24": ["tag:liferaft-router"]
    },
    "exitNode": ["tag:liferaft-router"]
  },
  "acls": [
    // 1. Admin (Bruno) gets full access to everything
    {
      "action": "accept",
      "src": ["autogroup:admin"],
      "dst": ["*:*"]
    },
    // 2. Family/Friends: ONLY HTTPS apps (10.0.30.10), DMZ apps (10.50.0.0/24), and Blocky DNS (10.0.10.50-52)
    {
      "action": "accept",
      "src": ["group:family"],
      "dst": [
        "10.0.30.10:443",
        "10.50.0.10:443",
        "10.50.0.20:25565",
        "10.50.0.21:8211",
        "10.0.10.50:53",
        "10.0.10.51:53",
        "10.0.10.52:53"
      ]
    },
    // 3. GitHub Actions Tailscale CD runner (ephemeral tag:k8s): ONLY internal-gateway HTTPS (Argo CD/Komodo) + SSH to Ansible fleet
    {
      "action": "accept",
      "src": ["tag:k8s"],
      "dst": [
        "10.0.30.10:443",
        "10.0.0.11:22",
        "10.0.0.12:22",
        "10.0.0.13:22",
        "10.0.10.51:22",
        "10.0.10.52:22",
        "10.0.15.20:22",
        "10.0.194.215:22"
      ]
    }
  ],
  "ssh": [
    // Enable Tailscale SSH from admin devices to forge / tagged hosts
    {
      "action": "accept",
      "src": ["autogroup:admin"],
      "dst": ["autogroup:self", "tag:devbox"],
      "users": ["autogroup:nonroot", "bruno"]
    }
  ]
}
```

> [!WARNING]
> **Node Sharing vs Inviting Users**: Tailscale's *"Share machine"* feature only shares a single machine's Tailscale IP — it does **not** pass subnet routes (`10.0.30.10`) or Split DNS! To give someone access to `*.zefirsroyal.cloud` apps (Jellyfin, Immich, Seerr, Audiobookshelf, Home Assistant), **invite them to your tailnet** under **Users → Invite external users** (free tier includes up to **3 users** & **100 devices**), add their email to `group:family` in the ACL above, and create their SSO account in **Authentik** (`https://auth.zefirsroyal.cloud`).

---

## 3. Setting Up Your Own Devices (Bruno — Full Admin Access)

### iPhone / iPad (iOS)
1. Install **Tailscale** from the App Store.
2. Open Tailscale → **Log in** → sign in with your GitHub account (`brunostjohn`).
3. Tap **Allow** when iOS asks to add VPN configurations.
4. Toggle Tailscale **Connected (ON)**.
5. *(Recommended — Always-On Away From Home)*:
   - Open Tailscale → tap your profile icon (top-right) → **VPN On Demand** → toggle **On Demand** ON.
   - Set **Wi-Fi**: *Connect on any Wi-Fi except* → add your home Wi-Fi SSID (so it disconnects automatically on home LAN and reconnects the instant you leave!).
   - Set **Cellular**: *Always Connect*.
6. Test by opening Safari (on cellular, Wi-Fi off) and visiting **`https://zefirsroyal.cloud`** — Homepage should load with a valid HTTPS padlock!

### Android
1. Install **Tailscale** from Google Play Store (or F-Droid).
2. Open Tailscale → **Sign in** → log in with GitHub (`brunostjohn`).
3. Accept the Android VPN connection prompt.
4. In Android **Settings → Network & internet → VPN → Tailscale (gear icon)**, optionally enable **Always-on VPN** (leave *Block connections without VPN* **OFF** so captive portals still work).
5. Test on cellular by visiting **`https://zefirsroyal.cloud`**.

### macOS (MacBook)
1. Install Tailscale from the **Mac App Store** (recommended — auto-updates and clean menu bar icon) or Homebrew (`brew install --cask tailscale`).
2. Click the Tailscale icon in the menu bar → **Log in** → sign in with GitHub (`brunostjohn`).
3. Confirm in the menu bar menu:
   - **Use Tailscale DNS Settings**: **Checked**
   - **Use Tailscale Subnets**: **Checked** *(enabled by default on macOS)*
4. Test from Terminal:
   ```zsh
   tailscale status
   dig +short grafana.infra.zefirsroyal.cloud   # Should return 10.0.30.10
   curl -sI https://zefirsroyal.cloud | head -n 1
   ```
5. *(Optional)* When on hotel/coffee-shop Wi-Fi, click the Tailscale menu bar icon → **Exit Node → `liferaft-pi1`** (or `liferaft-pi2`) to tunnel 100% of your traffic through home fiber + Blocky ad-blocking.

### Windows
1. Download and install Tailscale from **[tailscale.com/download/windows](https://tailscale.com/download/windows)**.
2. Click the Tailscale tray icon → **Log in** → sign in with GitHub (`brunostjohn`).
3. Right-click tray icon → **Preferences** → make sure **Use Tailscale DNS** and **Use Tailscale Subnets** are checked.
4. Open `https://zefirsroyal.cloud` in your browser.

### Linux (CLI / Servers / Devboxes like `forge`)
```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --accept-routes --accept-dns=true
# Optional: also enable Tailscale SSH on trusted devboxes:
# sudo tailscale up --accept-routes --accept-dns=true --ssh
```
> [!NOTE]
> Linux CLI defaults to `--accept-routes=false`! Always pass `--accept-routes` on Linux laptops/devboxes so they accept the `10.0.0.0/16` subnet routes advertised by `liferaft-pi1` and `liferaft-pi2`. (iOS, Android, macOS, and Windows GUI clients accept subnet routes automatically.)

---

## 4. Onboarding a New Person (Family / Friends Copy-Paste Flow)

### What Bruno Does (2 minutes)
1. **Invite to Tailnet**: Open [Tailscale Admin → Users](https://login.tailscale.com/admin/users) → **Invite external users** → enter their email (or share an invite link).
2. **Assign Least-Privilege Group**: Add their Tailscale email to `group:family` in [Access Controls](https://login.tailscale.com/admin/acls) so they can ONLY reach `*.zefirsroyal.cloud` apps (no infra/LAN access).
3. **Create Their SSO Account**: Open Authentik (`https://auth.zefirsroyal.cloud`) or Wizarr (`https://hellothere.zefirsroyal.cloud` for Jellyfin/Seerr invites) to create their user account in the right app group.

### What to Send Them (Copy-Paste Message)
> Hey! To access Jellyfin / Immich / apps from anywhere:
> 1. Accept the **Tailscale** invite email I just sent you (sign in with Google, Apple, or GitHub).
> 2. Install the **Tailscale** app on your phone (App Store / Play Store) or laptop ([tailscale.com/download](https://tailscale.com/download)).
> 3. Sign in with the same account and flip the switch **ON**.
> 4. *(iPhone tip)* In the Tailscale app, tap your profile icon → **VPN On Demand** → turn it **ON** for Cellular so you never have to remember to toggle it.
> 5. Open **`https://zefirsroyal.cloud`** (or **`https://birds.zefirsroyal.cloud`** for Jellyfin / **`https://window.zefirsroyal.cloud`** for Immich / **`https://den.zefirsroyal.cloud`** for media requests) and log in with your account!

---

## 5. Quick Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `*.zefirsroyal.cloud` says **DNS_PROBE_FINISHED_NXDOMAIN** while away from home | Split DNS isn't configured in Tailscale Admin, or **Use Tailscale DNS** is disabled on the client | In Tailscale Admin → **DNS**, add Split DNS for `zefirsroyal.cloud` → `10.0.10.51`, `10.0.10.52`; toggle Tailscale off/on on the device |
| DNS resolves to `10.0.30.10`, but browser **times out** | Subnet routes (`10.0.0.0/16`) not approved in Tailscale Admin, or Linux client missing `--accept-routes`, or user isn't in `group:family` ACL | Approve `10.0.0.0/16` on `liferaft-pi1` & `liferaft-pi2`; on Linux run `sudo tailscale up --accept-routes` |
| Works on cellular, **slow or weird on home Wi-Fi** | Hairpinning through Tailscale while already on LAN | Enable **VPN On Demand** (iOS) with your home Wi-Fi SSID excluded, or turn Tailscale off when at home |
| `tailscale status` shows `liferaft-pi1` offline | Pi-1 rebooting/updating | `liferaft-pi2` automatically takes over subnet routes & DNS; check `http://10.0.10.50:8080` (Gatus) |
| Linux `forge` warning: `Tailscale SSH enabled, but access controls don't allow anyone` | Tailnet ACL file lacks an `"ssh"` rule block | Add the `"ssh"` block from Section 2 above in Tailscale Admin → **Access Controls** |
| Linux `forge` warning: `Some peers are advertising routes but --accept-routes is false` | Default Linux Tailscale behavior | Run `sudo tailscale up --ssh --accept-routes` on `forge` |
