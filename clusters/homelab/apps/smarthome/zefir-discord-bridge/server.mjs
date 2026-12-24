import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const EMBED_COLOR = 15148011;
const AVATAR_URL = "https://i.ibb.co/Q33TNh2n/cat.jpg";
const AUTHOR_ICON_URL = "https://media.tenor.com/hxY0c0sHYx0AAAAM/monkey-thinking-monkey.gif";
const SENTENCE_GALLERY_URL = "https://bluemoji.io/#zefir-sentence";
const MAX_BODY_BYTES = 131072;
const UNTRACKED_UPDATE_MAX_AGE_MS = 10 * 60 * 1000;
const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
const INTENT_GUILD_MESSAGE_REACTIONS = 1 << 10; // Non-privileged intent

export const DEFAULT_TEACHER_EMOJIS = [
  "🧑",
  "🙋",
  "🙋‍♂️",
  "🙋‍♀️",
  "👤",
  "👨",
  "👩",
  "❌",
  "🚫",
  "✖️",
  "🗣️",
];

export const DEFAULT_ALLOWED_REACTION_USER_IDS = [
  "640892952914296842",
  "557620143325446154",
];

function log(level, msg, meta = undefined) {
  const ts = new Date().toISOString();
  const suffix = meta ? ` ${JSON.stringify(meta)}` : "";
  console.log(`${ts} [${level}] ${msg}${suffix}`);
}

export function normalizeWord(word) {
  return String(word ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeEmoji(emoji) {
  return String(emoji ?? "").trim().replace(/\uFE0F/g, "");
}

export function parseTeacherEmojis(envValue) {
  const list = envValue
    ? String(envValue)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_TEACHER_EMOJIS;
  return new Set(list.map(normalizeEmoji));
}

export function parseAllowedUserIds(envValue) {
  const list = envValue
    ? String(envValue)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_ALLOWED_REACTION_USER_IDS;
  return new Set(list);
}

export function resolveButton(press, catalog) {
  const rawName = (press?.name || press?.normalized_word || "Unknown").trim() || "Unknown";
  const keys = [normalizeWord(press?.normalized_word), normalizeWord(press?.name)].filter(Boolean);
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(catalog, key)) {
      return catalog[key];
    }
  }
  return {
    title: rawName,
    word_only: rawName,
    description: "Zefir has spoken...",
    image_url: null,
  };
}

export function isTeacherPusher(pusher) {
  return Boolean(pusher && String(pusher.type || "").toLowerCase() === "teacher");
}

function formatSaidBy(pusher) {
  const name = typeof pusher?.name === "string" ? pusher.name.trim() : "";
  return name ? `said by ${name}` : "said by us";
}

function escapeStrikethrough(text) {
  return String(text).replaceAll("~~", "\\~\\~");
}

export function buildWordOnlyPayload(presses, pusher, catalog) {
  const resolved = presses.map((p) => resolveButton(p, catalog));
  const rawLine = resolved.map((b) => b.word_only).join(" → ");
  const content = isTeacherPusher(pusher)
    ? `~~${escapeStrikethrough(rawLine)}~~ *(${formatSaidBy(pusher)})*`
    : rawLine;

  return {
    content,
    embeds: [],
    tts: false,
    components: [],
    flags: 0,
    username: "Zefir",
    avatar_url: AVATAR_URL,
  };
}

export function buildEmbedPayload(presses, catalog) {
  const resolved = presses.map((p) => resolveButton(p, catalog));

  if (resolved.length === 1) {
    const b = resolved[0];
    const embed = {
      title: b.title,
      description: b.description,
      color: EMBED_COLOR,
      fields: [],
      footer: { text: "automated button sender 5000 ❤️‍🩹" },
      author: {
        name: "what is on his mind this time?",
        icon_url: AUTHOR_ICON_URL,
      },
    };
    if (b.image_url) {
      embed.image = { url: b.image_url };
    }
    return {
      content: b.title,
      tts: false,
      embeds: [embed],
      components: [],
      username: "Zefir",
      avatar_url: AVATAR_URL,
    };
  }

  const sentenceTitle = resolved.map((b) => b.title).join(" → ");
  const breakdown = resolved
    .map((b, i) => `${i + 1}. **${b.title}** — ${b.description}`)
    .join("\n");

  // Discord merges up to 4 embeds sharing the exact same `url` into one clean image grid.
  const uniqueImages = [];
  for (const b of resolved) {
    if (b.image_url && !uniqueImages.includes(b.image_url) && uniqueImages.length < 4) {
      uniqueImages.push(b.image_url);
    }
  }

  const mainEmbed = {
    title: sentenceTitle,
    description: breakdown,
    color: EMBED_COLOR,
    fields: [],
    footer: { text: `automated button sender 5000 ❤️‍🩹 · sentence (${resolved.length} words)` },
    author: {
      name: `he is forming a sentence!! (${resolved.length} words)`,
      icon_url: AUTHOR_ICON_URL,
    },
  };

  const embeds = [mainEmbed];
  if (uniqueImages.length === 1) {
    mainEmbed.image = { url: uniqueImages[0] };
  } else if (uniqueImages.length > 1) {
    mainEmbed.url = SENTENCE_GALLERY_URL;
    mainEmbed.image = { url: uniqueImages[0] };
    for (const url of uniqueImages.slice(1)) {
      embeds.push({ url: SENTENCE_GALLERY_URL, image: { url } });
    }
  }

  return {
    content: sentenceTitle,
    tts: false,
    embeds,
    components: [],
    username: "Zefir",
    avatar_url: AVATAR_URL,
  };
}

export function buildAwtrixText(presses, catalog) {
  return presses.map((p) => resolveButton(p, catalog).word_only).join(" + ");
}

function stripWebhookQuery(url) {
  const u = new URL(url);
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/+$/, "");
}

export function createDiscordClient({ embedWebhookUrl, wordOnlyWebhookUrl, fetchImpl = fetch }) {
  const embedBase = embedWebhookUrl ? stripWebhookQuery(embedWebhookUrl) : "";
  const wordOnlyBase = wordOnlyWebhookUrl ? stripWebhookQuery(wordOnlyWebhookUrl) : "";

  async function requestWithRetry(url, init) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const resp = await fetchImpl(url, init);
      if (resp.status === 429 && attempt === 0) {
        let retryMs = 1000;
        try {
          const data = await resp.json();
          if (typeof data?.retry_after === "number") {
            retryMs = Math.min(Math.ceil(data.retry_after * 1000) + 100, 5000);
          }
        } catch {
          // use default backoff
        }
        await new Promise((r) => setTimeout(r, retryMs));
        continue;
      }
      return resp;
    }
    throw new Error("Discord retry loop exhausted");
  }

  async function postMessage(baseUrl, payload) {
    if (!baseUrl) return null;
    const resp = await requestWithRetry(`${baseUrl}?wait=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`Discord POST failed (${resp.status}): ${text.slice(0, 200)}`);
    }
    const data = await resp.json();
    return data?.id ? String(data.id) : null;
  }

  async function patchMessage(baseUrl, messageId, payload) {
    if (!baseUrl || !messageId) return { status: "missing" };
    // Discord PATCH webhook message does not accept username/avatar_url overrides.
    const { username: _u, avatar_url: _a, tts: _t, ...patchBody } = payload;
    const resp = await requestWithRetry(`${baseUrl}/messages/${encodeURIComponent(messageId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(patchBody),
    });
    if (resp.status === 404) {
      return { status: "not_found" };
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`Discord PATCH failed (${resp.status}): ${text.slice(0, 200)}`);
    }
    return { status: "ok" };
  }

  async function deleteMessage(baseUrl, messageId) {
    if (!baseUrl || !messageId) return;
    const resp = await requestWithRetry(`${baseUrl}/messages/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
    });
    if (resp.status === 404 || resp.status === 204 || resp.ok) {
      return;
    }
    const text = await resp.text().catch(() => "");
    throw new Error(`Discord DELETE failed (${resp.status}): ${text.slice(0, 200)}`);
  }

  return {
    async upsertWordOnly(existingId, payload) {
      if (existingId) {
        const res = await patchMessage(wordOnlyBase, existingId, payload);
        if (res.status === "ok") return existingId;
      }
      return postMessage(wordOnlyBase, payload);
    },
    async upsertEmbed(existingId, payload) {
      if (existingId) {
        const res = await patchMessage(embedBase, existingId, payload);
        if (res.status === "ok") return existingId;
      }
      return postMessage(embedBase, payload);
    },
    async deleteEmbed(existingId) {
      await deleteMessage(embedBase, existingId);
    },
  };
}

export function openStore(dbPath) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS interactions (
      interaction_id TEXT PRIMARY KEY,
      presses_json TEXT NOT NULL,
      pusher_json TEXT,
      wordonly_msg_id TEXT,
      embed_msg_id TEXT,
      last_render_hash TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_interactions_wordonly_msg ON interactions (wordonly_msg_id);
    CREATE INDEX IF NOT EXISTS idx_interactions_embed_msg ON interactions (embed_msg_id);
    CREATE TABLE IF NOT EXISTS processed_events (
      event_id TEXT PRIMARY KEY,
      received_at TEXT NOT NULL
    );
  `);

  const stmtGet = db.prepare("SELECT * FROM interactions WHERE interaction_id = ?");
  const stmtGetByMsg = db.prepare(
    "SELECT * FROM interactions WHERE wordonly_msg_id = ? OR embed_msg_id = ? LIMIT 1"
  );
  const stmtUpsert = db.prepare(`
    INSERT INTO interactions (
      interaction_id, presses_json, pusher_json, wordonly_msg_id, embed_msg_id, last_render_hash, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(interaction_id) DO UPDATE SET
      presses_json = excluded.presses_json,
      pusher_json = excluded.pusher_json,
      wordonly_msg_id = excluded.wordonly_msg_id,
      embed_msg_id = excluded.embed_msg_id,
      last_render_hash = excluded.last_render_hash,
      updated_at = excluded.updated_at
  `);
  const stmtSeenEvent = db.prepare("SELECT 1 FROM processed_events WHERE event_id = ?");
  const stmtMarkEvent = db.prepare(
    "INSERT OR IGNORE INTO processed_events (event_id, received_at) VALUES (?, ?)"
  );
  const stmtPruneEvents = db.prepare(
    "DELETE FROM processed_events WHERE received_at < datetime('now', '-7 days')"
  );

  function hydrate(row) {
    if (!row) return null;
    return {
      interaction_id: row.interaction_id,
      presses: JSON.parse(row.presses_json),
      pusher: row.pusher_json ? JSON.parse(row.pusher_json) : null,
      wordonly_msg_id: row.wordonly_msg_id || null,
      embed_msg_id: row.embed_msg_id || null,
      last_render_hash: row.last_render_hash || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  return {
    getInteraction(id) {
      return hydrate(stmtGet.get(id));
    },
    getInteractionByMessageId(messageId) {
      if (!messageId) return null;
      return hydrate(stmtGetByMsg.get(String(messageId), String(messageId)));
    },
    saveInteraction(rec) {
      const now = new Date().toISOString();
      stmtUpsert.run(
        rec.interaction_id,
        JSON.stringify(rec.presses),
        rec.pusher ? JSON.stringify(rec.pusher) : null,
        rec.wordonly_msg_id ?? null,
        rec.embed_msg_id ?? null,
        rec.last_render_hash ?? null,
        rec.created_at || now,
        now
      );
    },
    hasProcessedEvent(eventId) {
      return Boolean(eventId && stmtSeenEvent.get(eventId));
    },
    markEventProcessed(eventId) {
      if (!eventId) return;
      stmtMarkEvent.run(eventId, new Date().toISOString());
    },
    pruneOldEvents() {
      stmtPruneEvents.run();
    },
    close() {
      db.close();
    },
  };
}

function sortPresses(presses) {
  return [...presses].sort((a, b) => {
    const oa = typeof a.press_order === "number" ? a.press_order : 0;
    const ob = typeof b.press_order === "number" ? b.press_order : 0;
    if (oa !== ob) return oa - ob;
    return String(a.occurred_at || "").localeCompare(String(b.occurred_at || ""));
  });
}

function mergePress(existingPresses, incoming) {
  const next = existingPresses.filter((p) => p.press_order !== incoming.press_order);
  next.push(incoming);
  return sortPresses(next);
}

function extractPusher(rawPusher) {
  if (!rawPusher || typeof rawPusher !== "object") return null;
  const type = typeof rawPusher.type === "string" ? rawPusher.type : null;
  const name = typeof rawPusher.name === "string" ? rawPusher.name : null;
  const id = typeof rawPusher.id === "string" ? rawPusher.id : null;
  const source = typeof rawPusher.source === "string" ? rawPusher.source : "fluentpet";
  if (!type && !name && !id) return null;
  return { id, name, type, source };
}

export function createProcessor({
  store,
  discord,
  catalog,
  teacherEmojis = parseTeacherEmojis(),
  allowedReactionUserIds = parseAllowedUserIds(),
  awtrixControllerUrl = "",
}) {
  const locks = new Map();

  function notifyAwtrixAsync(payload) {
    if (!awtrixControllerUrl) return;
    fetch(awtrixControllerUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    }).catch((err) => {
      log("WARN", "Failed forwarding Zefir event to awtrix-controller", {
        error: err?.message || String(err),
      });
    });
  }

  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.catch(() => {}).then(() => gate);
    locks.set(key, tail);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === tail) {
        locks.delete(key);
      }
    }
  }

  async function syncInteractionToDiscord(existing, interactionId, presses, pusher) {
    const teacher = isTeacherPusher(pusher);
    const wordOnlyPayload = buildWordOnlyPayload(presses, pusher, catalog);
    const embedPayload = teacher ? null : buildEmbedPayload(presses, catalog);
    const renderHash = JSON.stringify({
      teacher,
      wordOnly: wordOnlyPayload.content,
      embed: embedPayload,
    });

    let wordonlyMsgId = existing?.wordonly_msg_id || null;
    let embedMsgId = existing?.embed_msg_id || null;
    const needsDiscordSync =
      existing?.last_render_hash !== renderHash ||
      !wordonlyMsgId ||
      (!teacher && !embedMsgId) ||
      (teacher && Boolean(embedMsgId));

    let discordAction = "noop";
    if (needsDiscordSync) {
      wordonlyMsgId = await discord.upsertWordOnly(wordonlyMsgId, wordOnlyPayload);
      if (teacher) {
        if (embedMsgId) {
          await discord.deleteEmbed(embedMsgId);
          embedMsgId = null;
          discordAction = "strikethrough_and_deleted_embed";
        } else {
          discordAction = "strikethrough_only";
        }
      } else {
        const hadEmbed = Boolean(embedMsgId);
        embedMsgId = await discord.upsertEmbed(embedMsgId, embedPayload);
        discordAction = hadEmbed ? "edited_sentence" : "posted";
      }
    }

    store.saveInteraction({
      interaction_id: interactionId,
      presses,
      pusher,
      wordonly_msg_id: wordonlyMsgId,
      embed_msg_id: embedMsgId,
      last_render_hash: renderHash,
      created_at: existing?.created_at,
    });

    return { teacher, discordAction, wordonlyMsgId, embedMsgId };
  }

  async function handleEvent(body) {
    if (!body || typeof body !== "object") {
      return { ok: false, error: "invalid_json_object" };
    }

    const eventType = typeof body.type === "string" ? body.type : "";
    const eventId = typeof body.id === "string" ? body.id : null;
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};

    // Support legacy flat test payloads (`{ word: "Play" }`) alongside real FluentPet Connect v1 webhooks.
    const isPressCreated =
      eventType === "press.created" || (!eventType && Boolean(body.word || body.button));
    const isInteractionUpdated = eventType === "interaction.updated";

    if (!isPressCreated && !isInteractionUpdated) {
      return { ok: true, ignored: true, type: eventType || "unknown" };
    }

    const interactionId =
      payload.interaction?.id ||
      eventId ||
      `adhoc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    return withLock(interactionId, async () => {
      if (eventId && store.hasProcessedEvent(eventId)) {
        const cur = store.getInteraction(interactionId);
        return {
          ok: true,
          duplicate: true,
          interaction_id: interactionId,
          is_teacher: isTeacherPusher(cur?.pusher),
          word_count: cur?.presses?.length || 0,
          awtrix_text: cur?.presses?.length ? buildAwtrixText(cur.presses, catalog) : "",
        };
      }

      const existing = store.getInteraction(interactionId);
      let presses = existing ? existing.presses : [];
      let pusher = existing ? existing.pusher : null;

      if (isPressCreated) {
        const btn = payload.button && typeof payload.button === "object" ? payload.button : {};
        const fallbackWord =
          typeof body.word === "string"
            ? body.word
            : typeof body.button === "string"
              ? body.button
              : null;
        const pressOrder =
          typeof payload.interaction?.position === "number"
            ? payload.interaction.position
            : typeof payload.press?.press_order === "number"
              ? payload.press.press_order
              : presses.length;

        const incomingPress = {
          button_id: btn.id ?? null,
          name: btn.name || fallbackWord || btn.normalized_word || "Unknown",
          normalized_word: btn.normalized_word || normalizeWord(btn.name || fallbackWord || "Unknown"),
          occurred_at: body.occurred_at || payload.press?.occurred_at || new Date().toISOString(),
          press_order: pressOrder,
        };
        presses = mergePress(presses, incomingPress);

        const incomingPusher = extractPusher(payload.pusher);
        if (incomingPusher) {
          pusher = incomingPusher;
        }
      } else if (isInteractionUpdated) {
        if (!existing) {
          const occurredRaw = payload.interaction?.occurred_at || body.occurred_at;
          const occurredMs = occurredRaw ? Date.parse(occurredRaw) : Number.NaN;
          if (!Number.isNaN(occurredMs) && Date.now() - occurredMs > UNTRACKED_UPDATE_MAX_AGE_MS) {
            if (eventId) store.markEventProcessed(eventId);
            return {
              ok: true,
              ignored: true,
              reason: "stale_untracked_interaction_update",
              interaction_id: interactionId,
            };
          }
        }
        const rawPresses = Array.isArray(payload.interaction?.presses)
          ? payload.interaction.presses
          : [];
        if (rawPresses.length > 0) {
          presses = sortPresses(
            rawPresses.map((p, idx) => ({
              button_id: p.button_id ?? null,
              name: p.name || p.normalized_word || "Unknown",
              normalized_word: p.normalized_word || normalizeWord(p.name || "Unknown"),
              occurred_at: p.occurred_at || payload.interaction?.occurred_at || null,
              press_order: typeof p.press_order === "number" ? p.press_order : idx,
            }))
          );
        }
        // On interaction.updated, payload.pusher is authoritative UNLESS it is null (unassigned)
        // and a human already marked this interaction via Discord reaction.
        if ("pusher" in payload) {
          const incomingPusher = extractPusher(payload.pusher);
          if (incomingPusher) {
            pusher = incomingPusher;
          } else if (pusher?.source !== "discord_reaction") {
            pusher = null;
          }
        }
      }

      if (presses.length === 0) {
        if (eventId) store.markEventProcessed(eventId);
        return { ok: true, ignored: true, reason: "empty_presses", interaction_id: interactionId };
      }

      const { teacher, discordAction, wordonlyMsgId, embedMsgId } =
        await syncInteractionToDiscord(existing, interactionId, presses, pusher);
      if (eventId) store.markEventProcessed(eventId);

      const awtrixText = buildAwtrixText(presses, catalog);
      notifyAwtrixAsync({
        interaction_id: interactionId,
        awtrix_text: awtrixText,
        is_teacher: teacher,
      });
      log("INFO", "Processed FluentPet event", {
        type: eventType || "legacy",
        interaction_id: interactionId,
        words: presses.map((p) => p.name),
        pusher_type: pusher?.type || null,
        pusher_name: pusher?.name || null,
        action: discordAction,
      });

      return {
        ok: true,
        interaction_id: interactionId,
        type: eventType || "legacy",
        action: discordAction,
        is_teacher: teacher,
        is_sentence: presses.length > 1,
        word_count: presses.length,
        words: presses.map((p) => resolveButton(p, catalog).title),
        awtrix_text: awtrixText,
        wordonly_msg_id: wordonlyMsgId,
        embed_msg_id: embedMsgId,
      };
    });
  }

  async function handleDiscordReaction({ action, messageId, emojiName, userId, displayName, isBot }) {
    if (isBot) return { ok: true, ignored: true, reason: "bot_reaction" };
    if (!userId || !allowedReactionUserIds.has(String(userId))) {
      return { ok: true, ignored: true, reason: "unauthorized_reactor" };
    }
    if (!teacherEmojis.has(normalizeEmoji(emojiName))) {
      return { ok: true, ignored: true, reason: "non_trigger_emoji" };
    }
    const found = store.getInteractionByMessageId(messageId);
    if (!found) {
      return { ok: true, ignored: true, reason: "untracked_message" };
    }

    return withLock(found.interaction_id, async () => {
      const existing = store.getInteraction(found.interaction_id);
      if (!existing || existing.presses.length === 0) {
        return { ok: true, ignored: true, reason: "missing_interaction" };
      }

      let nextPusher = existing.pusher;
      if (action === "add") {
        nextPusher = {
          id: userId ? `discord:${userId}` : null,
          name: (displayName || "").trim() || null,
          type: "teacher",
          source: "discord_reaction",
        };
      } else if (action === "remove") {
        // Only undo if attributed via Discord reaction (don't override explicit FluentPet app tag).
        if (existing.pusher?.source !== "discord_reaction") {
          return { ok: true, ignored: true, reason: "not_reaction_attributed" };
        }
        if (existing.pusher?.id && userId && existing.pusher.id !== `discord:${userId}`) {
          return { ok: true, ignored: true, reason: "different_reactor" };
        }
        nextPusher = null;
      } else {
        return { ok: true, ignored: true, reason: "unknown_reaction_action" };
      }

      const { teacher, discordAction, wordonlyMsgId, embedMsgId } =
        await syncInteractionToDiscord(existing, existing.interaction_id, existing.presses, nextPusher);

      notifyAwtrixAsync({
        interaction_id: existing.interaction_id,
        awtrix_text: buildAwtrixText(existing.presses, catalog),
        is_teacher: teacher,
      });

      log("INFO", "Processed Discord reaction", {
        reaction_action: action,
        emoji: emojiName,
        actor: displayName || userId || "unknown",
        interaction_id: existing.interaction_id,
        action: discordAction,
      });

      return {
        ok: true,
        interaction_id: existing.interaction_id,
        action: discordAction,
        is_teacher: teacher,
        wordonly_msg_id: wordonlyMsgId,
        embed_msg_id: embedMsgId,
      };
    });
  }

  return { handleEvent, handleDiscordReaction };
}

export function startDiscordGateway({ botToken, processor, WebSocketImpl = WebSocket }) {
  let ws = null;
  let stopped = false;
  let seq = null;
  let sessionId = null;
  let resumeUrl = null;
  let selfBotId = null;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let heartbeatAcked = true;
  let backoffMs = 2000;

  function clearHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function sendJson(obj) {
    if (ws && ws.readyState === WebSocketImpl.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  function scheduleReconnect(resetSession = false) {
    if (stopped) return;
    clearHeartbeat();
    if (resetSession) {
      sessionId = null;
      seq = null;
      resumeUrl = null;
    }
    if (reconnectTimer) return;
    const wait = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 60000);
    log("INFO", "Scheduling Discord Gateway reconnect", { wait_ms: wait, resume: Boolean(sessionId) });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, wait);
  }

  function connect() {
    if (stopped) return;
    const url = resumeUrl ? `${resumeUrl}?v=10&encoding=json` : DISCORD_GATEWAY_URL;
    ws = new WebSocketImpl(url);

    ws.addEventListener("open", () => {
      backoffMs = 2000;
    });

    ws.addEventListener("message", async (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
      } catch {
        return;
      }
      if (typeof msg.s === "number") seq = msg.s;

      switch (msg.op) {
        case 10: {
          // HELLO
          const interval = Number(msg.d?.heartbeat_interval) || 41250;
          clearHeartbeat();
          heartbeatAcked = true;
          heartbeatTimer = setInterval(() => {
            if (!heartbeatAcked) {
              log("WARN", "Discord Gateway heartbeat zombie, reconnecting");
              try {
                ws.close(4000, "heartbeat timeout");
              } catch {
                // ignore
              }
              return;
            }
            heartbeatAcked = false;
            sendJson({ op: 1, d: seq });
          }, interval);
          heartbeatTimer.unref?.();

          if (sessionId && seq !== null) {
            sendJson({ op: 6, d: { token: botToken, session_id: sessionId, seq } });
          } else {
            sendJson({
              op: 2,
              d: {
                token: botToken,
                intents: INTENT_GUILD_MESSAGE_REACTIONS,
                properties: { os: "linux", browser: "zefir-discord-bridge", device: "zefir-discord-bridge" },
              },
            });
          }
          break;
        }
        case 11: // HEARTBEAT_ACK
          heartbeatAcked = true;
          break;
        case 1: // HEARTBEAT request
          sendJson({ op: 1, d: seq });
          break;
        case 7: // RECONNECT
          try {
            ws.close(4001, "reconnect requested");
          } catch {
            // ignore
          }
          break;
        case 9: // INVALID_SESSION
          scheduleReconnect(!msg.d);
          try {
            ws.close(4002, "invalid session");
          } catch {
            // ignore
          }
          break;
        case 0: {
          // DISPATCH
          if (msg.t === "READY") {
            sessionId = msg.d?.session_id || null;
            resumeUrl = msg.d?.resume_gateway_url || null;
            selfBotId = msg.d?.user?.id || null;
            log("INFO", "Discord Gateway connected for reactions", {
              bot: msg.d?.user?.username || "unknown",
            });
          } else if (msg.t === "MESSAGE_REACTION_ADD" || msg.t === "MESSAGE_REACTION_REMOVE") {
            const d = msg.d || {};
            const user = d.member?.user || {};
            const displayName = d.member?.nick || user.global_name || user.username || "";
            const isBot = Boolean(user.bot || (selfBotId && d.user_id === selfBotId));
            try {
              await processor.handleDiscordReaction({
                action: msg.t === "MESSAGE_REACTION_ADD" ? "add" : "remove",
                messageId: d.message_id,
                emojiName: d.emoji?.name,
                userId: d.user_id,
                displayName,
                isBot,
              });
            } catch (err) {
              log("ERROR", "Reaction handler failed", { error: err?.message || String(err) });
            }
          }
          break;
        }
        default:
          break;
      }
    });

    ws.addEventListener("close", (ev) => {
      clearHeartbeat();
      // Non-resumable Discord close codes (4004 auth failed, 4013/4014 invalid intent)
      if ([4004, 4010, 4011, 4012, 4013, 4014].includes(ev.code)) {
        log("ERROR", "Discord Gateway fatal close code; stopping reaction listener", { code: ev.code });
        stopped = true;
        return;
      }
      scheduleReconnect(ev.code === 4007 || ev.code === 4009);
    });

    ws.addEventListener("error", (err) => {
      log("WARN", "Discord Gateway socket error", { error: err?.message || "socket_error" });
    });
  }

  connect();

  return {
    stop() {
      stopped = true;
      clearHeartbeat();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws) {
        try {
          ws.close(1000, "shutdown");
        } catch {
          // ignore
        }
      }
    },
  };
}

export function createServer({
  store,
  discord,
  catalog,
  teacherEmojis,
  allowedReactionUserIds,
  awtrixControllerUrl = "",
}) {
  const processor = createProcessor({
    store,
    discord,
    catalog,
    teacherEmojis,
    allowedReactionUserIds,
    awtrixControllerUrl,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok\n");
        return;
      }

      if (req.method === "POST" && url.pathname === "/fluentpet") {
        const chunks = [];
        let total = 0;
        for await (const chunk of req) {
          total += chunk.length;
          if (total > MAX_BODY_BYTES) {
            res.writeHead(413, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "payload_too_large" }));
            return;
          }
          chunks.push(chunk);
        }
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "invalid_json" }));
          return;
        }
        const result = await processor.handleEvent(body);
        res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    } catch (err) {
      log("ERROR", "Request failed", { error: err?.message || String(err) });
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "internal_error" }));
    }
  });

  return { server, processor };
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
  const dbPath = process.env.DB_PATH || "/data/interactions.sqlite";
  const catalogPath = process.env.BUTTONS_PATH || "/app/buttons.json";
  const embedWebhookUrl = (process.env.ZEFIR_WORDS_DISCORD_WEBHOOK_URL || "").trim();
  const wordOnlyWebhookUrl = (process.env.ZEFIR_WORDS_WORDONLY_DISCORD_WEBHOOK_URL || "").trim();
  const botToken = (process.env.ZEFIR_DISCORD_BOT_TOKEN || "").trim();
  const teacherEmojis = parseTeacherEmojis(process.env.TEACHER_REACTION_EMOJIS);
  const allowedReactionUserIds = parseAllowedUserIds(process.env.ALLOWED_REACTION_USER_IDS);
  const awtrixControllerUrl = (process.env.AWTRIX_CONTROLLER_URL || "").trim();

  if (!embedWebhookUrl || !wordOnlyWebhookUrl) {
    log("ERROR", "Missing required Discord webhook env vars");
    process.exit(1);
  }

  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const store = openStore(dbPath);
  const discord = createDiscordClient({ embedWebhookUrl, wordOnlyWebhookUrl });
  const { server, processor } = createServer({
    store,
    discord,
    catalog,
    teacherEmojis,
    allowedReactionUserIds,
    awtrixControllerUrl,
  });

  let gateway = null;
  if (botToken) {
    gateway = startDiscordGateway({ botToken, processor });
  } else {
    log("INFO", "ZEFIR_DISCORD_BOT_TOKEN not set; Discord reaction listener disabled");
  }

  const pruneTimer = setInterval(() => {
    try {
      store.pruneOldEvents();
    } catch (err) {
      log("WARN", "Failed pruning old events", { error: err?.message });
    }
  }, 6 * 60 * 60 * 1000);
  pruneTimer.unref();

  server.listen(port, "0.0.0.0", () => {
    log("INFO", `zefir-discord-bridge listening on :${port}`, {
      buttons: Object.keys(catalog).length,
      dbPath,
      reactionsEnabled: Boolean(botToken),
    });
  });

  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      log("INFO", `Received ${sig}, shutting down cleanly`);
      gateway?.stop();
      server.close(() => {
        store.close();
        process.exit(0);
      });
    });
  }
}
