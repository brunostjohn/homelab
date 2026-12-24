// AWTRIX 3 Homelab Controller (Zero-dependency Node.js 24)
// Drives Ulanzi AWTRIX 3 clocks over EMQX (via HA mqtt.publish) + auto-uploads bespoke 8x8 animated GIFs.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAllIcons } from "./icons.mjs";
import {
  ACTIVE_END_MINUTES,
  ACTIVE_START_MINUTES,
  DEFAULT_TIMEZONE,
  buildBambuApp,
  buildClusterEqualizerApp,
  buildFarmPulseApp,
  buildGameServersApp,
  buildIndicators,
  buildNowPlayingApp,
  buildSettingsPayload,
  buildWanSpeedApp,
  buildWeatherDysonApp,
  buildZefirApp,
  computeLightingState,
} from "./logic.mjs";

const MAX_BODY_BYTES = 64 * 1024;
const HEARTBEAT_MS = 60 * 1000;

const RTTTL = {
  zefir: "cat:d=16,o=6,b=160:c,e,g,8c7",
  bambuDone: "win:d=16,o=5,b=150:c,e,g,8c6,p,g,4c6",
  bambuErr: "err:d=8,o=5,b=180:a,p,a,p,a",
  seerr: "pop:d=16,o=5,b=160:e,g,b,8e6",
  gameJoin: "join:d=16,o=5,b=170:g,b,8d6",
};

function log(level, msg, extra) {
  const rec = { ts: new Date().toISOString(), level, msg, ...(extra || {}) };
  process.stdout.write(`${JSON.stringify(rec)}\n`);
}

export function parseDevices(raw) {
  const str = String(raw || "").trim();
  if (!str) return [];
  return str
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [prefix, ip] = entry.split("=").map((s) => s.trim());
      return { prefix, ip: ip || "" };
    })
    .filter((d) => d.prefix);
}

/**
 * Uploads an 8x8 animated GIF to AWTRIX 3 LittleFS via POST http://<ip>/edit (multipart/form-data).
 */
export async function uploadIconToAwtrix(ip, name, gifBuffer, fetchImpl = fetch) {
  const boundary = `----AwtrixIcon${Math.random().toString(16).slice(2)}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="data"; filename="/ICONS/${name}.gif"\r\n` +
      `Content-Type: image/gif\r\n\r\n`,
    "utf8",
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const body = Buffer.concat([header, gifBuffer, footer]);

  const resp = await fetchImpl(`http://${ip}/edit`, {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`AWTRIX /edit upload failed for ${name}.gif (${resp.status}): ${txt.slice(0, 120)}`);
  }
}

export function createHaClient({ baseUrl, token, fetchImpl = fetch }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  return {
    async fetchStates() {
      const resp = await fetchImpl(`${baseUrl}/api/states`, {
        headers,
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) {
        throw new Error(`HA /api/states failed (${resp.status})`);
      }
      const arr = await resp.json();
      const map = Object.create(null);
      for (const item of arr) {
        if (item?.entity_id) map[item.entity_id] = item;
      }
      return map;
    },

    async mqttPublish(topic, payload, retain = false) {
      const body = {
        topic,
        payload: typeof payload === "string" ? payload : JSON.stringify(payload),
        qos: 0,
        retain,
      };
      const resp = await fetchImpl(`${baseUrl}/api/services/mqtt/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        throw new Error(`HA mqtt.publish failed (${resp.status}) on ${topic}: ${txt.slice(0, 120)}`);
      }
    },
  };
}

export function createPrometheusClient({ baseUrl, fetchImpl = fetch }) {
  async function query(expr) {
    const url = `${baseUrl}/api/v1/query?query=${encodeURIComponent(expr)}`;
    const resp = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`Prometheus query failed (${resp.status}): ${txt.slice(0, 120)}`);
    }
    const json = await resp.json();
    return json?.data?.result || [];
  }

  async function safeQuery(expr) {
    try {
      return await query(expr);
    } catch (err) {
      log("WARN", "Individual Prometheus query failed", { expr: expr.slice(0, 80), error: err?.message });
      return [];
    }
  }

  function scalar(rows) {
    const val = Number(rows?.[0]?.value?.[1]);
    return Number.isFinite(val) ? val : 0;
  }

  return {
    async fetchTelemetry() {
      const [
        nodeCpuRows,
        alertRows,
        blockyRows,
        wanDownRows,
        wanUpRows,
        buildbarnRows,
        aiCpuRows,
        aiNetRows,
        mcRows,
        palRows,
      ] = await Promise.all([
        safeQuery('100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle",instance=~"10[.]0[.]20[.](11|12|13|14):9100"}[2m])) * 100)'),
        safeQuery('ALERTS{alertstate="firing",alertname!~"Watchdog|InfoInhibitor"}'),
        safeQuery('(sum(increase(blocky_client_response_total{response_type="BLOCKED"}[24h])) / clamp_min(sum(increase(blocky_client_response_total[24h])), 1)) * 100'),
        safeQuery('max(unpoller_device_wan_receive_rate_bytes) * 8 / 1000000'),
        safeQuery('max(unpoller_device_wan_transmit_rate_bytes) * 8 / 1000000'),
        safeQuery('sum(rate(buildbarn_blobstore_blob_access_operations_blob_size_bytes_count[2m]))'),
        safeQuery('sum(rate(container_cpu_usage_seconds_total{namespace=~"ai|tools",pod=~"cliproxy.*|bazel-linux-worker.*|open-webui-ollama.*|comfyui.*"}[2m]))'),
        safeQuery('sum(rate(container_network_receive_bytes_total{namespace="ai",pod=~"cliproxy.*|open-webui-ollama.*|comfyui.*"}[2m])) / 1024'),
        safeQuery('sum(minecraft_status_players_online_count)'),
        safeQuery('sum(palworld_player_count)'),
      ]);

      const ipToName = {
        "10.0.20.11:9100": "t1",
        "10.0.20.12:9100": "t2",
        "10.0.20.13:9100": "t3",
        "10.0.20.14:9100": "t4",
      };
      const nodesCpu = [];
      for (const r of nodeCpuRows) {
        const name = ipToName[r.metric?.instance];
        const val = Number(r.value?.[1]);
        if (name && Number.isFinite(val)) {
          nodesCpu.push({ name, cpu: Math.round(val * 10) / 10 });
        }
      }
      const avgCpu =
        nodesCpu.length > 0
          ? nodesCpu.reduce((acc, n) => acc + n.cpu, 0) / nodesCpu.length
          : 0;

      let firingAlerts = 0;
      let criticalAlerts = 0;
      for (const r of alertRows) {
        firingAlerts++;
        if (r.metric?.severity === "critical") criticalAlerts++;
      }

      return {
        nodesCpu,
        avgCpu: Math.round(avgCpu * 10) / 10,
        firingAlerts,
        criticalAlerts,
        blockyPct: blockyRows.length > 0 ? Math.round(scalar(blockyRows) * 10) / 10 : null,
        wanDownMbps: Math.round(scalar(wanDownRows) * 10) / 10,
        wanUpMbps: Math.round(scalar(wanUpRows) * 10) / 10,
        buildbarnOps: Math.round(scalar(buildbarnRows) * 10) / 10,
        aiBuildCpu: Math.round(scalar(aiCpuRows) * 100) / 100,
        aiNetKbps: Math.round(scalar(aiNetRows) * 10) / 10,
        mcPlayers: Math.round(scalar(mcRows)),
        palPlayers: Math.round(scalar(palRows)),
      };
    },
  };
}

export function createController({
  devices,
  haClient,
  promClient,
  timeZone = DEFAULT_TIMEZONE,
  wanThresholdMbps = 35,
  fetchImpl = fetch,
  nowFn = () => new Date(),
}) {
  const icons = getAllIcons();
  const deviceState = new Map();
  for (const d of devices) {
    deviceState.set(d.prefix, {
      ...d,
      online: false,
      iconsSynced: false,
      lastIconAttemptMs: 0,
      lastPublished: new Map(), // topic -> { payload, ts }
      lastPower: null,
    });
  }

  let haStates = {};
  let prom = {
    nodesCpu: [],
    avgCpu: 0,
    firingAlerts: 0,
    criticalAlerts: 0,
    blockyPct: null,
    wanDownMbps: 0,
    wanUpMbps: 0,
    buildbarnOps: 0,
    aiBuildCpu: 0,
    aiNetKbps: 0,
    mcPlayers: 0,
    palPlayers: 0,
  };
  let zefirState = null;
  let lastLighting = null;
  let lastApps = {};
  let prevBambuStatus = null;
  let prevBambuFault = false;
  let prevSeerrAvail = null;
  let prevMcPlayers = null;
  let prevPalPlayers = null;

  async function publishIfChanged(dev, topic, payload, { force = false, heartbeat = false } = {}) {
    const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
    const nowMs = nowFn().getTime();
    const prev = dev.lastPublished.get(topic);
    const expired = heartbeat && (!prev || nowMs - prev.ts >= HEARTBEAT_MS);
    if (!force && prev && prev.payload === serialized && !expired) {
      return false;
    }
    await haClient.mqttPublish(topic, serialized, false);
    dev.lastPublished.set(topic, { payload: serialized, ts: nowMs });
    return true;
  }

  async function sendNotification(payload, { respectSleep = true, sound = null } = {}) {
    const lighting = lastLighting || computeLightingState({ now: nowFn(), timeZone, haStates });
    if (respectSleep && !lighting.power) return;

    const notif = {
      duration: 8,
      wakeup: false,
      ...payload,
    };
    if (lighting.nightMode && !payload.forceColor) {
      notif.color = "#ea580c";
    }
    if (sound && !lighting.muteSound) {
      notif.rtttl = sound;
    }

    for (const dev of deviceState.values()) {
      if (!dev.online) continue;
      try {
        await haClient.mqttPublish(`${dev.prefix}/notify`, JSON.stringify(notif), false);
      } catch (err) {
        log("WARN", "Failed sending notification", { device: dev.prefix, error: err?.message });
      }
    }
  }

  async function syncIconsForDevice(dev, { force = false } = {}) {
    if (!dev.ip) return { prefix: dev.prefix, ok: false, reason: "no_ip" };
    const nowMs = nowFn().getTime();
    if (!force && dev.iconsSynced) return { prefix: dev.prefix, ok: true, skipped: true };
    if (!force && nowMs - dev.lastIconAttemptMs < 60_000) {
      return { prefix: dev.prefix, ok: false, reason: "cooldown" };
    }
    dev.lastIconAttemptMs = nowMs;

    // Quick reachability check via /api/stats before uploading
    try {
      const statsResp = await fetchImpl(`http://${dev.ip}/api/stats`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!statsResp.ok) {
        return { prefix: dev.prefix, ok: false, reason: `stats_${statsResp.status}` };
      }
    } catch {
      return { prefix: dev.prefix, ok: false, reason: "unreachable" };
    }

    let uploaded = 0;
    for (const [name, buf] of Object.entries(icons)) {
      await uploadIconToAwtrix(dev.ip, name, buf, fetchImpl);
      uploaded++;
    }
    dev.iconsSynced = true;
    log("INFO", "Synced custom animated GIF icons to AWTRIX", {
      device: dev.prefix,
      ip: dev.ip,
      uploaded,
    });
    return { prefix: dev.prefix, ok: true, uploaded };
  }

  async function syncAllIcons({ force = false } = {}) {
    const results = [];
    for (const dev of deviceState.values()) {
      try {
        results.push(await syncIconsForDevice(dev, { force }));
      } catch (err) {
        results.push({ prefix: dev.prefix, ok: false, error: err?.message || String(err) });
      }
    }
    return results;
  }

  async function detectEdgeTransitions() {
    // 1. Bambu Lab X1C finish or HMS fault
    const bambuStatus = String(haStates["sensor.x1c_print_status"]?.state || "").toLowerCase();
    const bambuFault =
      haStates["binary_sensor.x1c_hms_errors"]?.state === "on" ||
      haStates["binary_sensor.x1c_print_error"]?.state === "on";

    if (prevBambuStatus === "running" && bambuStatus === "finish") {
      await sendNotification(
        { icon: "bambu_x1c", text: "PRINT DONE!", color: "#4ade80", duration: 12 },
        { sound: RTTTL.bambuDone },
      );
    }
    if (!prevBambuFault && bambuFault) {
      await sendNotification(
        { icon: "bambu_x1c", text: "X1C HMS ERR!", color: "#ef4444", forceColor: true, duration: 15 },
        { sound: RTTTL.bambuErr },
      );
    }
    if (bambuStatus && bambuStatus !== "unavailable" && bambuStatus !== "unknown") {
      prevBambuStatus = bambuStatus;
    }
    prevBambuFault = bambuFault;

    // 2. Seerr Available requests increment
    const seerrAvail = Number(haStates["sensor.seerr_available_requests"]?.state);
    if (Number.isFinite(seerrAvail)) {
      if (prevSeerrAvail !== null && seerrAvail > prevSeerrAvail) {
        const subject = haStates["event.seerr_last_media_event"]?.attributes?.subject || "NEW MEDIA READY!";
        await sendNotification(
          { icon: "seerr_pop", text: String(subject).slice(0, 36), color: "#c084fc", duration: 10 },
          { sound: RTTTL.seerr },
        );
      }
      prevSeerrAvail = seerrAvail;
    }

    // 3. MC / Palworld player joins
    if (prevMcPlayers !== null && prom.mcPlayers > prevMcPlayers) {
      await sendNotification(
        { icon: "mc_block", text: `MC: ${prom.mcPlayers} ONLINE`, color: "#4ade80", duration: 8 },
        { sound: RTTTL.gameJoin },
      );
    }
    prevMcPlayers = prom.mcPlayers;

    if (prevPalPlayers !== null && prom.palPlayers > prevPalPlayers) {
      await sendNotification(
        { icon: "pal_sphere", text: `PAL: ${prom.palPlayers} ONLINE`, color: "#38bdf8", duration: 8 },
        { sound: RTTTL.gameJoin },
      );
    }
    prevPalPlayers = prom.palPlayers;
  }

  async function reconcile({ force = false } = {}) {
    const now = nowFn();
    const nowMs = now.getTime();
    const lighting = computeLightingState({ now, timeZone, haStates });
    lastLighting = lighting;

    const settingsPayload = buildSettingsPayload(lighting);
    const apps = {
      lab: buildClusterEqualizerApp(prom, lighting),
      weather: buildWeatherDysonApp(haStates, lighting),
      bambu: buildBambuApp(haStates, lighting),
      media: buildNowPlayingApp(haStates, lighting, nowMs),
      games: buildGameServersApp(prom, lighting),
      buildfarm: buildFarmPulseApp(prom, lighting),
      wan: buildWanSpeedApp(
        { downMbps: prom.wanDownMbps, upMbps: prom.wanUpMbps, thresholdMbps: wanThresholdMbps },
        lighting,
      ),
      zefir: buildZefirApp(zefirState, lighting, nowMs),
    };
    lastApps = apps;

    const indicators = buildIndicators(
      {
        haStates,
        prom,
        zefirActive: Boolean(apps.zefir),
        gamesActive: Boolean(apps.games),
      },
      lighting,
    );

    for (const dev of deviceState.values()) {
      const matrixEntity = haStates[`light.${dev.prefix}_matrix`];
      const isOnline = Boolean(matrixEntity && !["unavailable", "unknown"].includes(matrixEntity.state));
      const justCameOnline = isOnline && !dev.online;
      dev.online = isOnline;

      if (!isOnline) {
        // Reset icon sync flag on power cycle so flash stays fresh when it returns
        continue;
      }

      if (justCameOnline) {
        log("INFO", "AWTRIX clock came online — syncing icons and full state", { device: dev.prefix });
        // Fire icon sync asynchronously so settings & power apply immediately
        syncIconsForDevice(dev, { force: true }).catch((err) =>
          log("WARN", "Auto icon sync failed", { device: dev.prefix, error: err?.message }),
        );
      }

      const pushForce = force || justCameOnline;

      try {
        // 1. Power state (09:10 ON / 22:00 OFF)
        const powerPayload = { power: lighting.power };
        await publishIfChanged(dev, `${dev.prefix}/power`, powerPayload, { force: pushForce });
        dev.lastPower = lighting.power;

        // 2. Settings (ABRI:false, smooth solar BRI, warm RGB CCORRECTION, #16 OVERLAY)
        await publishIfChanged(dev, `${dev.prefix}/settings`, settingsPayload, {
          force: pushForce,
          heartbeat: true,
        });

        if (!lighting.power) {
          // Clear indicators while powered off
          for (const ind of ["indicator1", "indicator2", "indicator3"]) {
            await publishIfChanged(dev, `${dev.prefix}/${ind}`, {}, { force: pushForce });
          }
          continue;
        }

        // 3. Custom apps (empty string deletes inactive event-only apps cleanly)
        for (const [appName, appPayload] of Object.entries(apps)) {
          const topic = `${dev.prefix}/custom/${appName}`;
          if (appPayload) {
            await publishIfChanged(dev, topic, appPayload, { force: pushForce, heartbeat: true });
          } else {
            await publishIfChanged(dev, topic, "", { force: pushForce });
          }
        }

        // 4. Right-edge 3 indicator LEDs
        for (const [indName, indPayload] of Object.entries(indicators)) {
          await publishIfChanged(dev, `${dev.prefix}/${indName}`, indPayload, {
            force: pushForce,
            heartbeat: true,
          });
        }
      } catch (err) {
        log("WARN", "Failed reconciling AWTRIX device", {
          device: dev.prefix,
          error: err?.message || String(err),
        });
      }
    }
  }

  async function pollHa() {
    try {
      haStates = await haClient.fetchStates();
      await detectEdgeTransitions();
      await reconcile();
    } catch (err) {
      log("WARN", "HA poll failed", { error: err?.message || String(err) });
    }
  }

  async function pollProm() {
    try {
      prom = await promClient.fetchTelemetry();
      await detectEdgeTransitions();
      await reconcile();
    } catch (err) {
      log("WARN", "Prometheus poll failed", { error: err?.message || String(err) });
    }
  }

  async function handleZefirEvent(body) {
    const isTeacher = Boolean(body?.is_teacher);
    const text = String(body?.awtrix_text || body?.text || "").trim();
    const nowMs = nowFn().getTime();

    if (isTeacher) {
      // Clear Zefir card if attributed to a human via FluentPet or Discord reaction!
      if (!zefirState || !body.interaction_id || zefirState.interactionId === body.interaction_id) {
        zefirState = null;
      }
      await reconcile({ force: true });
      return { ok: true, cleared: true };
    }

    if (!text) return { ok: false, error: "empty_text" };

    zefirState = {
      interactionId: body.interaction_id || null,
      text,
      isTeacher: false,
      updatedAtMs: nowMs,
    };

    await sendNotification(
      { icon: "zefir_cat", text, color: "#f472b6", duration: 10 },
      { sound: RTTTL.zefir },
    );
    await reconcile({ force: true });
    return { ok: true, text };
  }

  function getStatus() {
    return {
      ok: true,
      timeZone,
      schedule: { startMinutes: ACTIVE_START_MINUTES, endMinutes: ACTIVE_END_MINUTES },
      lighting: lastLighting,
      devices: Array.from(deviceState.values()).map((d) => ({
        prefix: d.prefix,
        ip: d.ip,
        online: d.online,
        iconsSynced: d.iconsSynced,
        lastPower: d.lastPower,
      })),
      activeApps: Object.entries(lastApps)
        .filter(([, v]) => Boolean(v))
        .map(([k]) => k),
      telemetry: prom,
      zefir: zefirState,
      iconsCount: Object.keys(icons).length,
    };
  }

  return {
    icons,
    pollHa,
    pollProm,
    reconcile,
    syncAllIcons,
    handleZefirEvent,
    sendNotification,
    getStatus,
  };
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error("payload_too_large"), { status: 413 });
    chunks.push(chunk);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("invalid_json"), { status: 400 });
  }
}

export function createHttpServer(controller) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok\n");
        return;
      }

      if (req.method === "GET" && url.pathname === "/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(controller.getStatus(), null, 2));
        return;
      }

      if (req.method === "GET" && url.pathname === "/icons") {
        const list = Object.entries(controller.icons).map(([name, buf]) => ({
          name,
          bytes: buf.length,
        }));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ icons: list }));
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/icons/")) {
        const name = url.pathname.slice("/icons/".length).replace(/\.gif$/, "");
        const buf = controller.icons[name];
        if (!buf) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("not found\n");
          return;
        }
        res.writeHead(200, { "Content-Type": "image/gif", "Cache-Control": "public, max-age=3600" });
        res.end(buf);
        return;
      }

      if (req.method === "POST" && url.pathname === "/zefir") {
        const body = await readJsonBody(req);
        const result = await controller.handleZefirEvent(body);
        res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.method === "POST" && url.pathname === "/sync-icons") {
        const results = await controller.syncAllIcons({ force: true });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, results }));
        return;
      }

      if (req.method === "POST" && url.pathname === "/refresh") {
        await Promise.all([controller.pollHa(), controller.pollProm()]);
        await controller.reconcile({ force: true });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, status: controller.getStatus() }));
        return;
      }

      if (req.method === "POST" && url.pathname === "/notify") {
        const body = await readJsonBody(req);
        await controller.sendNotification(body, { respectSleep: false, sound: body.rtttl || null });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    } catch (err) {
      const status = err?.status || 500;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err?.message || "internal_error" }));
    }
  });
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  const port = Number(process.env.PORT || 8080);
  const haUrl = (process.env.HOMEASSISTANT_URL || "http://homeassistant.smarthome.svc.cluster.local:8123").replace(/\/+$/, "");
  const haToken = (process.env.HOMEASSISTANT_TOKEN || "").trim();
  const promUrl = (process.env.PROMETHEUS_URL || "http://monitoring-kube-prometheus-prometheus.monitoring.svc.cluster.local:9090").replace(/\/+$/, "");
  const devices = parseDevices(process.env.AWTRIX_DEVICES || "awtrix_ae845c=10.4.204.94,awtrix_676570=10.4.91.251");
  const timeZone = process.env.TZ || DEFAULT_TIMEZONE;
  const wanThresholdMbps = Number(process.env.WAN_THRESHOLD_MBPS || 35);
  const pollHaMs = Number(process.env.POLL_HA_MS || 5000);
  const pollPromMs = Number(process.env.POLL_PROM_MS || 10000);

  if (!haToken) {
    log("ERROR", "Missing required HOMEASSISTANT_TOKEN env var");
    process.exit(1);
  }

  const haClient = createHaClient({ baseUrl: haUrl, token: haToken });
  const promClient = createPrometheusClient({ baseUrl: promUrl });
  const controller = createController({
    devices,
    haClient,
    promClient,
    timeZone,
    wanThresholdMbps,
  });

  const server = createHttpServer(controller);

  server.listen(port, "0.0.0.0", () => {
    log("INFO", `awtrix-controller listening on :${port}`, {
      devices: devices.map((d) => d.prefix),
      icons: Object.keys(controller.icons).length,
      timeZone,
    });
  });

  // Initial sync immediately on boot
  Promise.all([controller.pollHa(), controller.pollProm()])
    .then(() => controller.syncAllIcons({ force: false }))
    .catch((err) => log("WARN", "Initial startup poll failed", { error: err?.message }));

  const haTimer = setInterval(() => controller.pollHa(), pollHaMs);
  const promTimer = setInterval(() => controller.pollProm(), pollPromMs);
  haTimer.unref();
  promTimer.unref();

  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      log("INFO", `Received ${sig}, shutting down cleanly`);
      clearInterval(haTimer);
      clearInterval(promTimer);
      server.close(() => process.exit(0));
    });
  }
}
