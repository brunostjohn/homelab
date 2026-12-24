// Pure, unit-testable AWTRIX 3 controller logic for Bruno's homelab:
// - 09:10 ON -> dynamic sun.sun elevation dimming -> eye-safe deep ember evening -> 22:00 OFF
// - #19 Cinema / Samsung S90CA OLED auto-stealth dimming
// - #16 Native AWTRIX 3 live weather overlay (rain/storm/snow/frost/clear)
// - #17 4-Node Talos Cluster real-time pixel VU equalizer (t1-t4) via AWTRIX draw API
// - Custom apps: Weather+Dyson, Bambu X1C, Multi-Room Now Playing, MC/Palworld,
//   AI/Bazel Build Farm Pulse, Live Fiber WAN Speedometer, Zefir Live Speech
// - 3 Right-Edge Indicator LEDs (Prometheus Alerts, Dyson AQI, Active Accent)

export const ACTIVE_START_MINUTES = 9 * 60 + 10; // 09:10 Europe/Dublin
export const ACTIVE_END_MINUTES = 22 * 60;       // 22:00 Europe/Dublin
export const DEFAULT_TIMEZONE = "Europe/Dublin";

export function getLocalTimeParts(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  let hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  if (hour === 24) hour = 0;
  return { hour, minute, totalMinutes: hour * 60 + minute };
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

/**
 * Detects whether the Living Room Samsung OLED TV / Apple TV is actively playing video.
 * (#19 Cinema / OLED Auto-Stealth Mode)
 */
export function isCinemaStealthActive(haStates) {
  const tv = haStates["media_player.tv"];
  const atv = haStates["media_player.apple_tv"];
  const jfAtv = haStates["media_player.apple_tv_2"];

  // Active video playback on Jellyfin Apple TV or Apple TV while Samsung OLED is not off
  const tvOn = tv && !["off", "unavailable", "unknown"].includes(tv.state);
  const jfPlaying = jfAtv?.state === "playing";
  const atvPlaying = atv?.state === "playing" && (atv.attributes?.media_content_type !== "music");
  const tvPlaying = tv?.state === "playing";

  return Boolean(jfPlaying || tvPlaying || (atvPlaying && tvOn));
}

/**
 * Maps Home Assistant weather.forecast_home state + temperature to AWTRIX 3 native OVERLAY.
 * (#16 Live Weather Overlay on the clock)
 */
export function mapWeatherOverlay(haStates, { cinemaStealth = false } = {}) {
  if (cinemaStealth) return "clear";
  const wx = haStates["weather.forecast_home"];
  if (!wx || ["unavailable", "unknown"].includes(wx.state)) return "clear";

  const cond = String(wx.state).toLowerCase();
  const temp = Number(wx.attributes?.temperature);

  if (cond === "lightning" || cond === "lightning-rainy") return "storm";
  if (cond === "pouring" || cond === "rainy") return "rain";
  if (cond === "snowy" || cond === "snowy-rainy" || cond === "hail") return "snow";
  if (Number.isFinite(temp) && temp <= 1.0) return "frost";
  return "clear";
}

/**
 * Computes AWTRIX power, brightness (BRI), RGB color correction (CCORRECTION),
 * default text color (TCOL), sound mute, and native weather overlay.
 */
export function computeLightingState({
  now = new Date(),
  timeZone = DEFAULT_TIMEZONE,
  haStates = {},
  startMinutes = ACTIVE_START_MINUTES,
  endMinutes = ACTIVE_END_MINUTES,
}) {
  const { totalMinutes } = getLocalTimeParts(now, timeZone);
  const inWindow = totalMinutes >= startMinutes && totalMinutes < endMinutes;

  const sun = haStates["sun.sun"];
  const elevationAttr = sun?.attributes?.elevation;
  const elevation =
    typeof elevationAttr === "number" && Number.isFinite(elevationAttr)
      ? elevationAttr
      : Number(haStates["sensor.sun_solar_elevation"]?.state ?? 0);

  const cinemaStealth = isCinemaStealthActive(haStates);
  const overlay = mapWeatherOverlay(haStates, { cinemaStealth });

  if (!inWindow) {
    return {
      power: false,
      bri: 3,
      nightMode: true,
      cinemaStealth: false,
      muteSound: true,
      colorCorrection: [255, 65, 15],
      textColor: "#b91c1c",
      overlay: "clear",
      elevation,
      phase: "sleep",
    };
  }

  // #19 Cinema / OLED Auto-Stealth overrides brightness while watching on the Samsung S90CA
  if (cinemaStealth) {
    return {
      power: true,
      bri: 2,
      nightMode: true,
      cinemaStealth: true,
      muteSound: true,
      colorCorrection: [255, 65, 15],
      textColor: "#b91c1c",
      overlay: "clear",
      elevation,
      phase: "cinema",
    };
  }

  // Eye-safe evening / post-sunset ramp:
  // As elevation drops from +15° -> +2° -> -4° -> dark evening, smoothly drop BRI AND warm RGB!
  let bri;
  let colorCorrection;
  let textColor;
  let nightMode = false;
  let muteSound = false;
  let phase = "day";

  if (elevation >= 15) {
    // Full daylight: 55 -> 95 based on solar height (15°..55°)
    const t = clamp((elevation - 15) / 40, 0, 1);
    bri = Math.round(lerp(55, 95, t));
    colorCorrection = [255, 255, 255];
    textColor = "#f8fafc";
    phase = "day";
  } else if (elevation >= 2) {
    // Morning rise or golden hour: 14 -> 55
    const t = clamp((elevation - 2) / 13, 0, 1);
    bri = Math.round(lerp(14, 55, t));
    // Gentle warm tint as sun drops below 8°
    const warmT = clamp((8 - elevation) / 6, 0, 1);
    colorCorrection = [
      255,
      Math.round(lerp(255, 195, warmT)),
      Math.round(lerp(255, 110, warmT)),
    ];
    textColor = warmT > 0.5 ? "#fde68a" : "#f8fafc";
    phase = "golden";
  } else if (elevation >= -4) {
    // Sunset & civil twilight: 6 -> 14, strong amber warmth
    const t = clamp((elevation + 4) / 6, 0, 1);
    bri = Math.round(lerp(6, 14, t));
    colorCorrection = [
      255,
      Math.round(lerp(95, 185, t)),
      Math.round(lerp(25, 95, t)),
    ];
    textColor = elevation < 0 ? "#fb923c" : "#fdba74";
    nightMode = elevation < 0;
    muteSound = elevation < 0;
    phase = "twilight";
  } else {
    // Deep evening (after civil twilight until 22:00): ultra eye-safe warm ember!
    // Drop from BRI 5 -> 3 after 20:30 so it NEVER scorches eyes in a dark living room.
    const lateEvening = totalMinutes >= 20 * 60 + 30;
    bri = lateEvening ? 3 : 4;
    colorCorrection = [255, 65, 15]; // slashes blue/green WS2812 glare
    textColor = "#dc2626";
    nightMode = true;
    muteSound = true;
    phase = "evening";
  }

  return {
    power: true,
    bri,
    nightMode,
    cinemaStealth: false,
    muteSound,
    colorCorrection,
    textColor,
    overlay,
    elevation,
    phase,
  };
}

/**
 * Builds AWTRIX 3 /settings payload for a clock.
 */
export function buildSettingsPayload(lighting) {
  return {
    ABRI: false, // disable erratic LDR sensor
    BRI: lighting.bri,
    CCORRECTION: lighting.colorCorrection,
    TCOL: lighting.textColor,
    OVERLAY: lighting.overlay,
    TIM: true,
    DAT: false,
    HUM: false,
    TEMP: false,
    BAT: false,
    WD: true,
    WDCA: lighting.nightMode ? "#dc2626" : "#38bdf8",
    WDCI: lighting.nightMode ? "#3b0a0a" : "#1e293b",
    ATIME: lighting.cinemaStealth ? 12 : 7,
    TEFF: 1, // smooth slide transition
    TMODE: 1,
    TIMF: "%H:%M",
    UPPERCASE: true,
    SOUND: !lighting.muteSound,
  };
}

/**
 * #17 4-Node Talos Cluster Real-Time Equalizer (t1-t4) using AWTRIX 3 raw `draw` canvas API!
 * Draws 4 glowing 2px-wide vertical CPU bars on columns 0..11 + cluster CPU% / alert badge on 14..30.
 */
export function buildClusterEqualizerApp({ nodesCpu = [], avgCpu = 0, firingAlerts = 0, blockyPct = null }, lighting) {
  const draw = [];
  // Order: t1 (.11), t2 (.12), t3 (.13), t4 (.14)
  const expected = ["t1", "t2", "t3", "t4"];
  const map = new Map(nodesCpu.map((n) => [n.name, n.cpu]));

  for (let i = 0; i < expected.length; i++) {
    const cpu = clamp(Number(map.get(expected[i]) ?? 0), 0, 100);
    const x = i * 3; // columns: 0-1, 3-4, 6-7, 9-10 (1px gap between bars)
    const barHeight = Math.max(1, Math.min(8, Math.round((cpu / 100) * 7) + 1));

    let barColor;
    if (lighting.nightMode) {
      barColor = cpu >= 75 ? "#ef4444" : cpu >= 45 ? "#ea580c" : "#991b1b";
    } else {
      barColor = cpu >= 80 ? "#ef4444" : cpu >= 50 ? "#f59e0b" : "#38bdf8";
    }
    const baseColor = lighting.nightMode ? "#450a0a" : "#1e293b";

    // Subtle dim full-height track background (optional faint rail at bottom)
    draw.push({ df: [x, 7, 2, 1, baseColor] });
    // Active CPU column growing upward from y=7
    draw.push({ df: [x, 8 - barHeight, 2, barHeight, barColor] });
  }

  // Right side text (columns 13..30)
  const hasAlert = firingAlerts > 0;
  const label = hasAlert
    ? `ALT ${Math.min(firingAlerts, 99)}`
    : `${Math.round(clamp(avgCpu, 0, 100))}%`;
  const textCol = hasAlert
    ? "#ef4444"
    : lighting.nightMode
      ? "#ea580c"
      : "#4ade80";

  draw.push({ dt: [14, 1, label, textCol] });

  // Tiny bottom Blocky adblock spark bar on y=7, columns 14..29
  if (blockyPct != null && Number.isFinite(blockyPct)) {
    const width = 15;
    const filled = Math.max(1, Math.min(width, Math.round((clamp(blockyPct, 0, 30) / 30) * width)));
    const sparkBg = lighting.nightMode ? "#3b0a0a" : "#1e293b";
    const sparkFg = lighting.nightMode ? "#b91c1c" : "#22c55e";
    draw.push({ dl: [14, 7, 14 + width - 1, 7, sparkBg] });
    draw.push({ dl: [14, 7, 14 + filled - 1, 7, sparkFg] });
  }

  return {
    draw,
    duration: 7,
    lifetime: 120,
    noScroll: true,
  };
}

/**
 * Dublin Weather + Living Room Dyson indoor temp app.
 */
export function buildWeatherDysonApp(haStates, lighting) {
  const wx = haStates["weather.forecast_home"];
  const dysonTemp = Number(haStates["sensor.dyson_x5j_uk_sba0621a_temperature"]?.state);
  const outTemp = Number(wx?.attributes?.temperature);
  const cond = String(wx?.state || "").toLowerCase();

  let icon = "wx_cloud";
  if (lighting.nightMode) {
    icon = cond.includes("rain") || cond === "pouring" ? "wx_rain" : "ember_moon";
  } else if (cond.includes("lightning")) {
    icon = "wx_storm";
  } else if (cond.includes("rain") || cond === "pouring") {
    icon = "wx_rain";
  } else if (cond === "sunny" || cond === "clear-night") {
    icon = "wx_sun";
  }

  const outStr = Number.isFinite(outTemp) ? `${Math.round(outTemp)}°` : "--°";
  const inStr = Number.isFinite(dysonTemp) ? `${Math.round(dysonTemp)}°` : null;

  const outColor = lighting.nightMode ? "#ea580c" : "#fde047";
  const inColor = lighting.nightMode ? "#dc2626" : "#4ade80";

  const text = inStr
    ? [
        { t: `${outStr} `, c: outColor },
        { t: inStr, c: inColor },
      ]
    : [{ t: outStr, c: outColor }];

  return {
    icon,
    text,
    duration: 7,
    lifetime: 120,
    noScroll: true,
  };
}

/**
 * Bambu Lab X1C Print app (event-only: returns null when idle/offline).
 */
export function buildBambuApp(haStates, lighting) {
  const status = String(haStates["sensor.x1c_print_status"]?.state || "").toLowerCase();
  const hmsErr = haStates["binary_sensor.x1c_hms_errors"]?.state === "on";
  const printErr = haStates["binary_sensor.x1c_print_error"]?.state === "on";
  const activeStates = new Set(["running", "prepare", "pause", "paused", "slicing", "init"]);

  if (!activeStates.has(status) && !hmsErr && !printErr) {
    return null;
  }

  const pct = clamp(Math.round(Number(haStates["sensor.x1c_print_progress"]?.state ?? 0)), 0, 100);
  const remRaw = Number(haStates["sensor.x1c_remaining_time"]?.state);
  const remUnit = String(haStates["sensor.x1c_remaining_time"]?.attributes?.unit_of_measurement || "h").toLowerCase();

  let etaStr = "";
  if (Number.isFinite(remRaw) && remRaw > 0) {
    const mins = remUnit.startsWith("h") ? Math.round(remRaw * 60) : Math.round(remRaw);
    etaStr = mins >= 60 ? ` ${Math.floor(mins / 60)}H` : ` ${mins}M`;
  }

  const isFault = hmsErr || printErr;
  const text = isFault ? "X1C ERR!" : `${pct}%${etaStr}`;
  const color = isFault ? "#ef4444" : lighting.nightMode ? "#ea580c" : "#4ade80";

  return {
    icon: "bambu_x1c",
    text,
    color,
    progress: pct,
    progressC: isFault ? "#ef4444" : lighting.nightMode ? "#dc2626" : "#22c55e",
    progressBC: "#1e293b",
    duration: 8,
    lifetime: 120,
  };
}

function sanitizeDisplayText(str, maxLen = 42) {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * #12 Multi-Room Now Playing (Jellyfin, Apple TV, HomePods, Desktop — zero Asteria).
 * Event-only: returns null when nothing is playing or paused.
 */
export function buildNowPlayingApp(haStates, lighting, nowMs = Date.now()) {
  const candidates = [
    "media_player.apple_tv_2", // Jellyfin on Apple TV (rich episode/movie metadata + scrub)
    "media_player.apple_tv",
    "media_player.living_room",
    "media_player.homepod",
    "media_player.homepod_2",
    "media_player.desktop_linux_media_player",
  ];

  // Prefer actively playing over paused
  let active = null;
  for (const desiredState of ["playing", "paused"]) {
    for (const eid of candidates) {
      const s = haStates[eid];
      if (s && s.state === desiredState) {
        const title = sanitizeDisplayText(s.attributes?.media_title || s.attributes?.app_name);
        if (title) {
          active = s;
          break;
        }
      }
    }
    if (active) break;
  }

  if (!active) return null;

  const title = sanitizeDisplayText(active.attributes?.media_title || active.attributes?.app_name, 28);
  const artist = sanitizeDisplayText(active.attributes?.media_artist || active.attributes?.media_series_title, 20);
  const isPaused = active.state === "paused";
  let label = artist && !title.toLowerCase().includes(artist.toLowerCase()) ? `${artist} - ${title}` : title;
  if (isPaused) label = `II ${label}`;

  // Calculate live progress % if duration & position exist
  const dur = Number(active.attributes?.media_duration);
  const pos = Number(active.attributes?.media_position);
  const updRaw = active.attributes?.media_position_updated_at;
  let progress;
  if (Number.isFinite(dur) && dur > 0 && Number.isFinite(pos) && pos >= 0) {
    const elapsed = !isPaused && updRaw ? Math.max(0, (nowMs - Date.parse(updRaw)) / 1000) : 0;
    progress = clamp(Math.round(((pos + elapsed) / dur) * 100), 0, 100);
  }

  const color = lighting.nightMode ? "#ea580c" : isPaused ? "#94a3b8" : "#c084fc";
  const payload = {
    icon: "music_eq",
    text: label,
    color,
    duration: 8,
    lifetime: 120,
    scrollSpeed: 85,
  };
  if (progress !== undefined) {
    payload.progress = progress;
    payload.progressC = lighting.nightMode ? "#dc2626" : "#a855f7";
    payload.progressBC = "#1e293b";
  }
  return payload;
}

/**
 * MC (modded-mc + papermc) & Palworld live player count app.
 * Event-only: returns null when total online players == 0.
 */
export function buildGameServersApp({ mcPlayers = 0, palPlayers = 0 }, lighting) {
  const mc = Math.max(0, Math.round(Number(mcPlayers) || 0));
  const pal = Math.max(0, Math.round(Number(palPlayers) || 0));
  if (mc === 0 && pal === 0) return null;

  if (mc > 0 && pal > 0) {
    return {
      icon: "mc_block",
      text: [
        { t: `MC:${mc} `, c: lighting.nightMode ? "#ea580c" : "#4ade80" },
        { t: `PL:${pal}`, c: lighting.nightMode ? "#dc2626" : "#38bdf8" },
      ],
      duration: 7,
      lifetime: 120,
    };
  }

  if (mc > 0) {
    return {
      icon: "mc_block",
      text: `MC ${mc} ON`,
      color: lighting.nightMode ? "#ea580c" : "#4ade80",
      duration: 7,
      lifetime: 120,
      noScroll: true,
    };
  }

  return {
    icon: "pal_sphere",
    text: `PAL ${pal} ON`,
    color: lighting.nightMode ? "#ea580c" : "#38bdf8",
    duration: 7,
    lifetime: 120,
    noScroll: true,
  };
}

/**
 * #7 AI / Bazel Build Farm Pulse (Buildbarn ops/s + CLIProxy / Ollama / Bazel worker load).
 * Event-only: returns null when idle below threshold.
 */
export function buildFarmPulseApp({ buildbarnOps = 0, aiBuildCpu = 0, aiNetKbps = 0 }, lighting) {
  const ops = Math.max(0, Number(buildbarnOps) || 0);
  const cpu = Math.max(0, Number(aiBuildCpu) || 0);
  const kbps = Math.max(0, Number(aiNetKbps) || 0);

  const bazelHot = ops >= 1.0;
  const aiHot = cpu >= 0.45 || kbps >= 25;

  if (!bazelHot && !aiHot) return null;

  let text;
  let loadPct;
  if (bazelHot) {
    text = `BZL ${Math.round(ops)}/S`;
    loadPct = clamp(Math.round((ops / 100) * 100), 10, 100);
  } else if (cpu >= 0.45) {
    text = `AI ${cpu.toFixed(1)}C`;
    loadPct = clamp(Math.round((cpu / 8) * 100), 15, 100);
  } else {
    text = `AI ${Math.round(kbps)}K`;
    loadPct = clamp(Math.round((kbps / 500) * 100), 15, 100);
  }

  return {
    icon: "ai_farm",
    text,
    color: lighting.nightMode ? "#ea580c" : "#38bdf8",
    progress: loadPct,
    progressC: lighting.nightMode ? "#dc2626" : "#f59e0b",
    progressBC: "#1e293b",
    duration: 7,
    lifetime: 120,
    noScroll: true,
  };
}

/**
 * #22 Live Fiber WAN Speedometer (UDM Pro via unpoller).
 * Event-only: pops in only when combined download/upload >= thresholdMbps (default 35 Mbps).
 */
export function buildWanSpeedApp({ downMbps = 0, upMbps = 0, thresholdMbps = 35 }, lighting) {
  const down = Math.max(0, Number(downMbps) || 0);
  const up = Math.max(0, Number(upMbps) || 0);
  const peak = Math.max(down, up);
  if (peak < thresholdMbps) return null;

  const fmtRate = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)}G` : `${Math.round(m)}M`);
  let text;
  if (down >= 15 && up >= 15) {
    text = [
      { t: `D${fmtRate(down)} `, c: lighting.nightMode ? "#ea580c" : "#4ade80" },
      { t: `U${fmtRate(up)}`, c: lighting.nightMode ? "#dc2626" : "#38bdf8" },
    ];
  } else if (down >= up) {
    text = [{ t: `DL ${fmtRate(down)}`, c: lighting.nightMode ? "#ea580c" : "#4ade80" }];
  } else {
    text = [{ t: `UL ${fmtRate(up)}`, c: lighting.nightMode ? "#dc2626" : "#38bdf8" }];
  }

  return {
    icon: "wan_net",
    text,
    progress: clamp(Math.round((peak / 1000) * 100), 5, 100),
    progressC: lighting.nightMode ? "#dc2626" : "#22c55e",
    progressBC: "#1e293b",
    duration: 7,
    lifetime: 120,
  };
}

/**
 * Zefir recent speech app (stays in cycle for 15 minutes after Zefir speaks).
 */
export function buildZefirApp(zefirState, lighting, nowMs = Date.now(), ttlMs = 15 * 60 * 1000) {
  if (!zefirState || !zefirState.text || zefirState.isTeacher) return null;
  if (nowMs - zefirState.updatedAtMs > ttlMs) return null;

  return {
    icon: "zefir_cat",
    text: sanitizeDisplayText(zefirState.text, 40),
    color: lighting.nightMode ? "#ea580c" : "#f472b6",
    duration: 8,
    lifetime: 120,
    scrollSpeed: 85,
  };
}

/**
 * Computes the 3 right-edge indicator LEDs:
 * - indicator1 (top-right): Homelab Prometheus alert state
 * - indicator2 (mid-right): Living Room Dyson PM2.5 AQI (or filter warning during daytime)
 * - indicator3 (bot-right): Zefir / Games / Cinema accent dot
 */
export function buildIndicators({ haStates = {}, prom = {}, zefirActive = false, gamesActive = false }, lighting) {
  if (!lighting.power) {
    return { indicator1: {}, indicator2: {}, indicator3: {} };
  }

  // Indicator 1: Homelab Alerts
  let ind1 = {};
  if (prom.criticalAlerts > 0) {
    ind1 = { color: "#ef4444", blink: lighting.nightMode ? 1200 : 500 };
  } else if (prom.firingAlerts > 0) {
    ind1 = { color: lighting.nightMode ? "#9a3412" : "#f59e0b" };
  } else if (!lighting.cinemaStealth) {
    ind1 = { color: lighting.nightMode ? "#3b0a0a" : "#22c55e" };
  }

  // Indicator 2: Dyson PM2.5 AQI
  let ind2 = {};
  const pm25 = Number(haStates["sensor.dyson_x5j_uk_sba0621a_pm2_5"]?.state);
  const filterWarn = haStates["binary_sensor.dyson_x5j_uk_sba0621a_filter_replacement"]?.state === "on";
  if (!lighting.cinemaStealth && Number.isFinite(pm25)) {
    if (pm25 > 55) ind2 = { color: "#ef4444", blink: 700 };
    else if (pm25 > 35) ind2 = { color: "#f97316" };
    else if (pm25 > 12) ind2 = { color: lighting.nightMode ? "#9a3412" : "#facc15" };
    else if (filterWarn && !lighting.nightMode) ind2 = { color: "#f59e0b", blink: 2500 };
    else ind2 = { color: lighting.nightMode ? "#3b0a0a" : "#22c55e" };
  }

  // Indicator 3: Active highlight (Zefir > Games > Cinema)
  let ind3 = {};
  if (zefirActive) {
    ind3 = { color: lighting.nightMode ? "#dc2626" : "#f472b6" };
  } else if (gamesActive) {
    ind3 = { color: lighting.nightMode ? "#9a3412" : "#4ade80" };
  } else if (lighting.cinemaStealth) {
    ind3 = { color: "#7f1d1d" };
  }

  return { indicator1: ind1, indicator2: ind2, indicator3: ind3 };
}
