import test from "node:test";
import assert from "node:assert/strict";
import { ICON_SPECS, encodeAnimatedGif8x8, getAllIcons } from "./icons.mjs";
import {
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
  mapWeatherOverlay,
} from "./logic.mjs";
import { createController } from "./server.mjs";

test("GIF89a encoder generates valid animated 8x8 GIF headers, loop extension, and trailer for every icon", () => {
  const icons = getAllIcons();
  assert.equal(Object.keys(icons).length, Object.keys(ICON_SPECS).length);
  for (const [name, buf] of Object.entries(icons)) {
    assert.ok(Buffer.isBuffer(buf), `${name} must be a Buffer`);
    assert.equal(buf.subarray(0, 6).toString("ascii"), "GIF89a", `${name} header`);
    assert.equal(buf.readUInt16LE(6), 8, `${name} width == 8`);
    assert.equal(buf.readUInt16LE(8), 8, `${name} height == 8`);
    assert.equal(buf[buf.length - 1], 0x3b, `${name} GIF trailer`);
    assert.ok(buf.includes(Buffer.from("NETSCAPE2.0", "ascii")), `${name} loops infinitely`);
    assert.ok(buf.length < 2048, `${name} stays tiny for ESP32 LittleFS (${buf.length}B)`);
  }
});

test("09:10 ON / 22:00 OFF schedule respects Europe/Dublin winter & summer times", () => {
  // Winter (UTC == Dublin): 09:09 -> OFF, 09:10 -> ON, 21:59 -> ON, 22:00 -> OFF
  const haDay = { "sun.sun": { attributes: { elevation: 18 } } };
  const haNight = { "sun.sun": { attributes: { elevation: -25 } } };

  assert.equal(computeLightingState({ now: new Date("2026-12-24T09:09:00Z"), haStates: haDay }).power, false);
  assert.equal(computeLightingState({ now: new Date("2026-12-24T09:10:00Z"), haStates: haDay }).power, true);
  assert.equal(computeLightingState({ now: new Date("2026-12-24T21:59:00Z"), haStates: haNight }).power, true);
  assert.equal(computeLightingState({ now: new Date("2026-12-24T22:00:00Z"), haStates: haNight }).power, false);

  // Summer IST (UTC+1): 08:10Z == 09:10 Dublin -> ON; 21:00Z == 22:00 Dublin -> OFF
  assert.equal(computeLightingState({ now: new Date("2026-07-15T08:09:00Z"), haStates: haDay }).power, false);
  assert.equal(computeLightingState({ now: new Date("2026-07-15T08:10:00Z"), haStates: haDay }).power, true);
  assert.equal(computeLightingState({ now: new Date("2026-07-15T21:00:00Z"), haStates: haNight }).power, false);
});

test("Solar elevation dimming transitions smoothly from bright day to ultra-dim eye-safe ember evening", () => {
  const noon = computeLightingState({
    now: new Date("2026-06-21T12:30:00Z"),
    haStates: { "sun.sun": { attributes: { elevation: 55 } } },
  });
  const golden = computeLightingState({
    now: new Date("2026-12-24T15:30:00Z"),
    haStates: { "sun.sun": { attributes: { elevation: 5 } } },
  });
  const sunset = computeLightingState({
    now: new Date("2026-12-24T16:15:00Z"),
    haStates: { "sun.sun": { attributes: { elevation: -1 } } },
  });
  const evening = computeLightingState({
    now: new Date("2026-12-24T19:00:00Z"),
    haStates: { "sun.sun": { attributes: { elevation: -25 } } },
  });
  const lateEvening = computeLightingState({
    now: new Date("2026-12-24T21:15:00Z"),
    haStates: { "sun.sun": { attributes: { elevation: -45 } } },
  });

  assert.ok(noon.bri >= 90 && noon.bri <= 95);
  assert.ok(golden.bri > sunset.bri && sunset.bri > evening.bri);
  assert.equal(evening.bri, 4);
  assert.equal(lateEvening.bri, 3);
  assert.equal(lateEvening.nightMode, true);
  assert.equal(lateEvening.muteSound, true);
  // Blue channel must be crushed (<= 20) in evening so WS2812s never scorch eyes
  assert.ok(lateEvening.colorCorrection[2] <= 20);
  const settings = buildSettingsPayload(lateEvening);
  assert.equal(settings.ABRI, false);
  assert.equal(settings.SOUND, false);
});

test("#19 Cinema / OLED Auto-Stealth drops brightness to BRI 2 and clears weather overlay while playing", () => {
  const haStates = {
    "sun.sun": { attributes: { elevation: 25 } },
    "weather.forecast_home": { state: "rainy", attributes: { temperature: 11 } },
    "media_player.tv": { state: "on" },
    "media_player.apple_tv_2": { state: "playing", attributes: { media_title: "Dune Part Two" } },
  };
  const lighting = computeLightingState({ now: new Date("2026-12-24T14:00:00Z"), haStates });
  assert.equal(lighting.cinemaStealth, true);
  assert.equal(lighting.bri, 2);
  assert.equal(lighting.overlay, "clear");
  assert.equal(lighting.muteSound, true);
});

test("#16 Live Weather Overlay maps Dublin conditions cleanly", () => {
  assert.equal(mapWeatherOverlay({ "weather.forecast_home": { state: "rainy", attributes: { temperature: 10 } } }), "rain");
  assert.equal(mapWeatherOverlay({ "weather.forecast_home": { state: "lightning-rainy", attributes: { temperature: 12 } } }), "storm");
  assert.equal(mapWeatherOverlay({ "weather.forecast_home": { state: "snowy", attributes: { temperature: 0 } } }), "snow");
  assert.equal(mapWeatherOverlay({ "weather.forecast_home": { state: "cloudy", attributes: { temperature: 0.5 } } }), "frost");
  assert.equal(mapWeatherOverlay({ "weather.forecast_home": { state: "cloudy", attributes: { temperature: 13.8 } } }), "clear");
});

test("#17 4-Node Cluster Equalizer renders 4 vertical bars + text + Blocky sparkline inside 32x8 bounds", () => {
  const lighting = { nightMode: false };
  const app = buildClusterEqualizerApp(
    {
      nodesCpu: [
        { name: "t1", cpu: 85 },
        { name: "t2", cpu: 30 },
        { name: "t3", cpu: 15 },
        { name: "t4", cpu: 55 },
      ],
      avgCpu: 46.2,
      firingAlerts: 0,
      blockyPct: 8.4,
    },
    lighting,
  );
  assert.ok(Array.isArray(app.draw));
  // 4 base rects + 4 value bars + 1 dt text + 2 blocky lines = 11 draw commands
  assert.equal(app.draw.length, 11);
  const textCmd = app.draw.find((c) => c.dt);
  assert.equal(textCmd.dt[2], "46%");
});

test("Event-only apps hide cleanly when idle and render rich payloads when active", () => {
  const day = { nightMode: false };

  // MC / Palworld
  assert.equal(buildGameServersApp({ mcPlayers: 0, palPlayers: 0 }, day), null);
  assert.equal(buildGameServersApp({ mcPlayers: 3, palPlayers: 0 }, day).icon, "mc_block");
  assert.equal(buildGameServersApp({ mcPlayers: 0, palPlayers: 2 }, day).icon, "pal_sphere");

  // #7 AI / Build Farm Pulse
  assert.equal(buildFarmPulseApp({ buildbarnOps: 0, aiBuildCpu: 0.05, aiNetKbps: 1 }, day), null);
  assert.match(buildFarmPulseApp({ buildbarnOps: 24, aiBuildCpu: 0.2, aiNetKbps: 0 }, day).text, /^BZL 24\/S$/);
  assert.match(buildFarmPulseApp({ buildbarnOps: 0, aiBuildCpu: 1.8, aiNetKbps: 40 }, day).text, /^AI 1\.8C$/);

  // #22 Live Fiber WAN Speedometer
  assert.equal(buildWanSpeedApp({ downMbps: 12, upMbps: 4, thresholdMbps: 35 }, day), null);
  assert.ok(buildWanSpeedApp({ downMbps: 420, upMbps: 85, thresholdMbps: 35 }, day));

  // Bambu X1C
  assert.equal(buildBambuApp({ "sensor.x1c_print_status": { state: "idle" } }, day), null);
  const bambu = buildBambuApp(
    {
      "sensor.x1c_print_status": { state: "running" },
      "sensor.x1c_print_progress": { state: "64" },
      "sensor.x1c_remaining_time": { state: "1.5", attributes: { unit_of_measurement: "h" } },
    },
    day,
  );
  assert.equal(bambu.text, "64% 1H");
  assert.equal(bambu.progress, 64);

  // #12 Multi-room Now Playing
  assert.equal(buildNowPlayingApp({ "media_player.homepod": { state: "off" } }, day), null);
  const mp = buildNowPlayingApp(
    {
      "media_player.homepod": {
        state: "playing",
        attributes: { media_title: "Midnight City", media_artist: "M83", media_duration: 240, media_position: 120 },
      },
    },
    day,
  );
  assert.equal(mp.icon, "music_eq");
  assert.equal(mp.text, "M83 - Midnight City");
  assert.equal(mp.progress, 50);

  // Weather + Dyson
  const wx = buildWeatherDysonApp(
    {
      "weather.forecast_home": { state: "cloudy", attributes: { temperature: 13.8 } },
      "sensor.dyson_x5j_uk_sba0621a_temperature": { state: "21.1" },
    },
    day,
  );
  assert.equal(wx.text[0].t, "14° ");
  assert.equal(wx.text[1].t, "21°");

  // Zefir TTL + teacher clear
  const z = buildZefirApp({ text: "PLAY! + NOW!!", isTeacher: false, updatedAtMs: 1000 }, day, 2000);
  assert.equal(z.icon, "zefir_cat");
  assert.equal(buildZefirApp({ text: "PLAY!", isTeacher: true, updatedAtMs: 1000 }, day, 2000), null);
  assert.equal(buildZefirApp({ text: "PLAY!", isTeacher: false, updatedAtMs: 1000 }, day, 1000 + 16 * 60 * 1000), null);
});

test("Controller reconciles online AWTRIX, triggers auto icon sync, and handles Zefir human clear", async () => {
  const published = [];
  const uploads = [];
  const haClient = {
    async fetchStates() {
      return {
        "light.awtrix_ae845c_matrix": { state: "on" },
        "sun.sun": { attributes: { elevation: 20 } },
        "weather.forecast_home": { state: "rainy", attributes: { temperature: 12 } },
        "sensor.dyson_x5j_uk_sba0621a_temperature": { state: "21" },
        "sensor.dyson_x5j_uk_sba0621a_pm2_5": { state: "2" },
      };
    },
    async mqttPublish(topic, payload) {
      published.push({ topic, payload });
    },
  };
  const promClient = {
    async fetchTelemetry() {
      return {
        nodesCpu: [{ name: "t1", cpu: 40 }, { name: "t2", cpu: 20 }, { name: "t3", cpu: 10 }, { name: "t4", cpu: 30 }],
        avgCpu: 25,
        firingAlerts: 0,
        criticalAlerts: 0,
        blockyPct: 4.5,
        wanDownMbps: 120,
        wanUpMbps: 10,
        buildbarnOps: 0,
        aiBuildCpu: 0.1,
        aiNetKbps: 2,
        mcPlayers: 2,
        palPlayers: 0,
      };
    },
  };
  const fakeFetch = async (url, opts) => {
    if (url.endsWith("/api/stats")) return { ok: true, status: 200, text: async () => "{}" };
    if (url.endsWith("/edit")) {
      uploads.push({ url, len: opts.body.length });
      return { ok: true, status: 200, text: async () => "ok" };
    }
    throw new Error(`Unexpected url ${url}`);
  };

  const ctrl = createController({
    devices: [{ prefix: "awtrix_ae845c", ip: "10.4.204.94" }],
    haClient,
    promClient,
    fetchImpl: fakeFetch,
    nowFn: () => new Date("2026-12-24T13:00:00Z"),
  });

  await ctrl.pollHa();
  await ctrl.pollProm();
  // Wait a tick for async icon sync
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(uploads.length, Object.keys(ICON_SPECS).length);
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/settings" && p.payload.includes('"OVERLAY":"rain"')));
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/custom/lab"));
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/custom/games"));
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/custom/wan"));

  // Trigger Zefir press, then teacher clear
  await ctrl.handleZefirEvent({ interaction_id: "i1", awtrix_text: "PLAY! + NOW!!", is_teacher: false });
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/notify" && p.payload.includes("zefir_cat")));
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/custom/zefir" && p.payload.includes("PLAY!")));

  published.length = 0;
  await ctrl.handleZefirEvent({ interaction_id: "i1", is_teacher: true });
  assert.ok(published.some((p) => p.topic === "awtrix_ae845c/custom/zefir" && p.payload === ""));

  // Check indicators helper
  const inds = buildIndicators({ haStates: { "sensor.dyson_x5j_uk_sba0621a_pm2_5": { state: "2" } }, prom: { criticalAlerts: 1, firingAlerts: 1 } }, { power: true, nightMode: false, cinemaStealth: false });
  assert.equal(inds.indicator1.color, "#ef4444");
  assert.equal(inds.indicator2.color, "#22c55e");
});
