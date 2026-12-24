#!/usr/bin/env python3
"""Idempotent declarative reconciler for Tailscale DNS settings (tailscale/dns.json).

Uses Tailscale OAuth client credentials (TS_GITOPS_OAUTH_CLIENT_ID / TS_GITOPS_OAUTH_SECRET)
with scope `dns:write` (zero Terraform). Supports `--check` (PR diff/validation) and `--apply`.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


API = "https://api.tailscale.com/api/v2"


def get_token(cid: str, csec: str) -> str:
    data = urllib.parse.urlencode({"client_id": cid, "client_secret": csec}).encode()
    req = urllib.request.Request(f"{API}/oauth/token", data=data, method="POST")
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())["access_token"]


def api_req(token: str, method: str, path: str, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{API}{path}", data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as r:
        raw = r.read().decode()
        return json.loads(raw) if raw else {}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tailnet", default=os.environ.get("TS_TAILNET", "brunostjohn.github"))
    ap.add_argument("--config", default="tailscale/dns.json")
    ap.add_argument("--apply", action="store_true", help="Apply drift (default is check/diff only)")
    args = ap.parse_args()

    cid = os.environ["TS_GITOPS_OAUTH_CLIENT_ID"].strip()
    csec = os.environ["TS_GITOPS_OAUTH_SECRET"].strip()
    desired = json.load(open(args.config))
    tok = get_token(cid, csec)
    base = f"/tailnet/{urllib.parse.quote(args.tailnet, safe='')}/dns"

    endpoints = [
        ("preferences", f"{base}/preferences", "POST", {"magicDNS": bool(desired["magicDNS"])}),
        ("nameservers", f"{base}/nameservers", "POST", {"dns": list(desired["nameservers"])}),
        ("searchpaths", f"{base}/searchpaths", "POST", {"searchPaths": list(desired["searchPaths"])}),
        ("split-dns", f"{base}/split-dns", "PUT", dict(desired["splitDNS"])),
    ]

    drifts = 0
    for name, path, method, target in endpoints:
        current = api_req(tok, "GET", path)
        if current == target:
            print(f"[OK]   dns/{name}: in sync ({json.dumps(target)})")
            continue
        drifts += 1
        print(f"[DIFF] dns/{name}:")
        print(f"  live:    {json.dumps(current, sort_keys=True)}")
        print(f"  desired: {json.dumps(target, sort_keys=True)}")
        if args.apply:
            api_req(tok, method, path, target)
            print(f"  -> APPLIED dns/{name}")

    mode = "APPLIED" if args.apply else "CHECK-ONLY"
    print(f"Tailscale DNS reconciliation complete ({mode}): {drifts} section(s) changed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
