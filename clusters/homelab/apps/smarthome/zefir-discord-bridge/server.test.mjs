import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createDiscordClient, createProcessor, openStore } from "./server.mjs";

const catalog = JSON.parse(
  fs.readFileSync(new URL("./buttons.json", import.meta.url), "utf8")
);

function makeFakeDiscordFetch() {
  const calls = [];
  let seq = 1000;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    if (method === "POST") {
      const id = String(++seq);
      return new Response(JSON.stringify({ id }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (method === "PATCH") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  };
  return { calls, fetchImpl };
}

test("single press -> multi-word sentence -> teacher attribution -> learner revert", async () => {
  const store = openStore(":memory:");
  const { calls, fetchImpl } = makeFakeDiscordFetch();
  const discord = createDiscordClient({
    embedWebhookUrl: "https://discord.com/api/webhooks/111/embed-tok",
    wordOnlyWebhookUrl: "https://discord.com/api/webhooks/222/wordonly-tok",
    fetchImpl,
  });
  const processor = createProcessor({ store, discord, catalog });

  // 1. First button press: Play (position 0)
  const r1 = await processor.handleEvent({
    id: "evt-1",
    type: "press.created",
    occurred_at: "2026-12-24T20:54:21.039Z",
    payload: {
      button: { id: "btn_play", name: "Play", normalized_word: "play" },
      pusher: null,
      interaction: { id: "int_abc", position: 0 },
    },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.action, "posted");
  assert.equal(r1.is_sentence, false);
  assert.equal(r1.awtrix_text, "PLAY!");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body.content, "PLAY!");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].body.embeds.length, 1);
  assert.equal(calls[1].body.embeds[0].title, "Play");
  assert.match(calls[1].body.embeds[0].image.url, /671ffb924cdb9c1818e2724c_100\.png$/);

  // 2. Second button press in same sentence: Carpet (position 1) -> edits BOTH messages in place
  const r2 = await processor.handleEvent({
    id: "evt-2",
    type: "press.created",
    occurred_at: "2026-12-24T20:54:25.107Z",
    payload: {
      button: { id: "btn_carpet", name: "Carpet", normalized_word: "carpet" },
      pusher: null,
      interaction: { id: "int_abc", position: 1 },
    },
  });
  assert.equal(r2.action, "edited_sentence");
  assert.equal(r2.is_sentence, true);
  assert.equal(r2.word_count, 2);
  assert.equal(r2.awtrix_text, "PLAY! + Carpet 🧶");
  assert.equal(calls.length, 4);
  assert.equal(calls[2].method, "PATCH");
  assert.equal(calls[2].body.content, "PLAY! → Carpet 🧶");
  assert.equal(calls[3].method, "PATCH");
  assert.equal(calls[3].body.embeds.length, 2); // 2-image gallery grid!
  assert.equal(calls[3].body.embeds[0].title, "Play → Carpet");
  assert.equal(calls[3].body.embeds[0].url, calls[3].body.embeds[1].url);

  // 3. Third button press: Now (position 2) -> edits BOTH messages to 3-word sentence
  const r3 = await processor.handleEvent({
    id: "evt-3",
    type: "press.created",
    occurred_at: "2026-12-24T20:54:26.736Z",
    payload: {
      button: { id: "btn_now", name: "Now", normalized_word: "now" },
      pusher: null,
      interaction: { id: "int_abc", position: 2 },
    },
  });
  assert.equal(r3.word_count, 3);
  assert.equal(calls.length, 6);
  assert.equal(calls[4].body.content, "PLAY! → Carpet 🧶 → NOW!! 🔥");
  assert.equal(calls[5].body.embeds.length, 3);
  assert.match(calls[5].body.embeds[0].description, /1\. \*\*Play\*\*/);
  assert.match(calls[5].body.embeds[0].description, /2\. \*\*Carpet\*\*/);
  assert.match(calls[5].body.embeds[0].description, /3\. \*\*Now\*\*/);

  // 4. Settled interaction.updated with identical presses & null pusher -> noop!
  const r4 = await processor.handleEvent({
    id: "evt-4",
    type: "interaction.updated",
    payload: {
      pusher: null,
      interaction: {
        id: "int_abc",
        press_count: 3,
        presses: [
          { name: "Play", normalized_word: "play", press_order: 0 },
          { name: "Carpet", normalized_word: "carpet", press_order: 1 },
          { name: "Now", normalized_word: "now", press_order: 2 },
        ],
      },
    },
  });
  assert.equal(r4.action, "noop");
  assert.equal(calls.length, 6);

  // 5. Human assigns interaction to Bruno (teacher) -> strikethrough word-only + DELETE big embed!
  const r5 = await processor.handleEvent({
    id: "evt-5",
    type: "interaction.updated",
    payload: {
      pusher: { id: "psh_bruno", name: "Bruno", type: "teacher" },
      interaction: {
        id: "int_abc",
        press_count: 3,
        presses: [
          { name: "Play", normalized_word: "play", press_order: 0 },
          { name: "Carpet", normalized_word: "carpet", press_order: 1 },
          { name: "Now", normalized_word: "now", press_order: 2 },
        ],
      },
    },
  });
  assert.equal(r5.action, "strikethrough_and_deleted_embed");
  assert.equal(r5.is_teacher, true);
  assert.equal(calls.length, 8);
  assert.equal(calls[6].method, "PATCH");
  assert.equal(calls[6].body.content, "~~PLAY! → Carpet 🧶 → NOW!! 🔥~~ *(said by Bruno)*");
  assert.equal(calls[7].method, "DELETE");
  assert.match(calls[7].url, /\/messages\/1002$/);

  // 6. Reassign back to Zefir (learner) -> un-strikes word-only and re-posts big embed!
  const r6 = await processor.handleEvent({
    id: "evt-6",
    type: "interaction.updated",
    payload: {
      pusher: { id: "psh_zefir", name: "Zefir", type: "learner" },
      interaction: {
        id: "int_abc",
        press_count: 3,
        presses: [
          { name: "Play", normalized_word: "play", press_order: 0 },
          { name: "Carpet", normalized_word: "carpet", press_order: 1 },
          { name: "Now", normalized_word: "now", press_order: 2 },
        ],
      },
    },
  });
  assert.equal(r6.action, "posted");
  assert.equal(r6.is_teacher, false);
  assert.equal(calls.length, 10);
  assert.equal(calls[8].method, "PATCH");
  assert.equal(calls[8].body.content, "PLAY! → Carpet 🧶 → NOW!! 🔥");
  assert.equal(calls[9].method, "POST");
  assert.equal(calls[9].body.embeds[0].title, "Play → Carpet → Now");

  // 7. Duplicate webhook retry -> ignored cleanly
  const rDup = await processor.handleEvent({
    id: "evt-6",
    type: "interaction.updated",
    payload: { interaction: { id: "int_abc", presses: [] } },
  });
  assert.equal(rDup.duplicate, true);
  assert.equal(calls.length, 10);

  store.close();
});

test("press already tagged as teacher posts strikethrough to word-only and skips embed", async () => {
  const store = openStore(":memory:");
  const { calls, fetchImpl } = makeFakeDiscordFetch();
  const discord = createDiscordClient({
    embedWebhookUrl: "https://discord.com/api/webhooks/111/embed-tok",
    wordOnlyWebhookUrl: "https://discord.com/api/webhooks/222/wordonly-tok",
    fetchImpl,
  });
  const processor = createProcessor({ store, discord, catalog });

  const r = await processor.handleEvent({
    id: "evt-t1",
    type: "press.created",
    payload: {
      button: { id: "btn_help", name: "Help", normalized_word: "help" },
      pusher: { id: "psh_t", name: "", type: "teacher" },
      interaction: { id: "int_teacher", position: 0 },
    },
  });
  assert.equal(r.action, "strikethrough_only");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body.content, "~~HELP!! 🆘~~ *(said by us)*");

  store.close();
});

test("concurrent rapid presses on same interaction serialize cleanly without duplicate posts", async () => {
  const store = openStore(":memory:");
  const { calls, fetchImpl } = makeFakeDiscordFetch();
  const slowFetch = async (url, init) => {
    await new Promise((r) => setTimeout(r, 15));
    return fetchImpl(url, init);
  };
  const discord = createDiscordClient({
    embedWebhookUrl: "https://discord.com/api/webhooks/111/embed-tok",
    wordOnlyWebhookUrl: "https://discord.com/api/webhooks/222/wordonly-tok",
    fetchImpl: slowFetch,
  });
  const processor = createProcessor({ store, discord, catalog });

  const [r0, r1] = await Promise.all([
    processor.handleEvent({
      id: "evt-race-0",
      type: "press.created",
      payload: {
        button: { id: "btn_1", name: "Puzzle", normalized_word: "puzzle" },
        pusher: null,
        interaction: { id: "int_race", position: 0 },
      },
    }),
    processor.handleEvent({
      id: "evt-race-1",
      type: "press.created",
      payload: {
        button: { id: "btn_2", name: "Together", normalized_word: "together" },
        pusher: null,
        interaction: { id: "int_race", position: 1 },
      },
    }),
  ]);

  assert.equal(r0.action, "posted");
  assert.equal(r1.action, "edited_sentence");
  assert.equal(calls.filter((c) => c.method === "POST").length, 2);
  assert.equal(calls.filter((c) => c.method === "PATCH").length, 2);
  store.close();
});

test("stale untracked interaction.updated (>10m old) is ignored without spamming Discord", async () => {
  const store = openStore(":memory:");
  const { calls, fetchImpl } = makeFakeDiscordFetch();
  const discord = createDiscordClient({
    embedWebhookUrl: "https://discord.com/api/webhooks/111/embed-tok",
    wordOnlyWebhookUrl: "https://discord.com/api/webhooks/222/wordonly-tok",
    fetchImpl,
  });
  const processor = createProcessor({ store, discord, catalog });

  const r = await processor.handleEvent({
    id: "evt-old",
    type: "interaction.updated",
    payload: {
      pusher: { id: "psh_bruno", name: "Bruno", type: "teacher" },
      interaction: {
        id: "int_yesterday",
        occurred_at: "2020-01-01T00:00:00.000Z",
        press_count: 1,
        presses: [{ name: "Play", normalized_word: "play", press_order: 0 }],
      },
    },
  });
  assert.equal(r.ignored, true);
  assert.equal(r.reason, "stale_untracked_interaction_update");
  assert.equal(calls.length, 0);
  store.close();
});

test("Discord reaction marks interaction as said by human, survives delayed FluentPet null update, and un-reacting reverts it", async () => {
  const store = openStore(":memory:");
  const { calls, fetchImpl } = makeFakeDiscordFetch();
  const discord = createDiscordClient({
    embedWebhookUrl: "https://discord.com/api/webhooks/111/embed-tok",
    wordOnlyWebhookUrl: "https://discord.com/api/webhooks/222/wordonly-tok",
    fetchImpl,
  });
  const processor = createProcessor({ store, discord, catalog });

  // 1. Zefir presses Play -> Carpet
  const r1 = await processor.handleEvent({
    id: "evt-rx-1",
    type: "press.created",
    payload: {
      button: { id: "b1", name: "Play", normalized_word: "play" },
      pusher: null,
      interaction: { id: "int_rx", position: 0 },
    },
  });
  await processor.handleEvent({
    id: "evt-rx-2",
    type: "press.created",
    payload: {
      button: { id: "b2", name: "Carpet", normalized_word: "carpet" },
      pusher: null,
      interaction: { id: "int_rx", position: 1 },
    },
  });
  const wordOnlyId = r1.wordonly_msg_id;
  const embedId = r1.embed_msg_id;

  // 2. Unauthorized user reacting with 🧑 is strictly ignored
  const unauth = await processor.handleDiscordReaction({
    action: "add",
    messageId: embedId,
    emojiName: "🧑",
    userId: "999999999999999999",
    displayName: "RandomTroll",
    isBot: false,
  });
  assert.equal(unauth.ignored, true);
  assert.equal(unauth.reason, "unauthorized_reactor");
  assert.equal(calls.length, 4);

  // 2b. Unrelated reaction (😂) from authorized user is ignored
  const ignored = await processor.handleDiscordReaction({
    action: "add",
    messageId: embedId,
    emojiName: "😂",
    userId: "640892952914296842",
    displayName: "Bruno",
    isBot: false,
  });
  assert.equal(ignored.ignored, true);
  assert.equal(calls.length, 4);

  // 3. Authorized user (640892952914296842) reacts with 🧑 on BIG EMBED -> strikes word-only AND deletes embed!
  const marked = await processor.handleDiscordReaction({
    action: "add",
    messageId: embedId,
    emojiName: "🧑",
    userId: "640892952914296842",
    displayName: "Bruno",
    isBot: false,
  });
  assert.equal(marked.action, "strikethrough_and_deleted_embed");
  assert.equal(marked.is_teacher, true);
  assert.equal(calls.length, 6);
  assert.equal(calls[4].method, "PATCH");
  assert.equal(calls[4].body.content, "~~PLAY! → Carpet 🧶~~ *(said by Bruno)*");
  assert.equal(calls[5].method, "DELETE");
  assert.match(calls[5].url, new RegExp(`/messages/${embedId}$`));

  // 4. Delayed FluentPet interaction.updated with pusher: null MUST NOT undo Bruno's reaction!
  const delayed = await processor.handleEvent({
    id: "evt-rx-3",
    type: "interaction.updated",
    payload: {
      pusher: null,
      interaction: {
        id: "int_rx",
        press_count: 2,
        presses: [
          { name: "Play", normalized_word: "play", press_order: 0 },
          { name: "Carpet", normalized_word: "carpet", press_order: 1 },
        ],
      },
    },
  });
  assert.equal(delayed.action, "noop");
  assert.equal(delayed.is_teacher, true);
  assert.equal(calls.length, 6);

  // 5. Removing reaction on word-only message cleanly undoes it (un-strikes + re-posts embed)!
  const undone = await processor.handleDiscordReaction({
    action: "remove",
    messageId: wordOnlyId,
    emojiName: "🧑",
    userId: "640892952914296842",
    displayName: "Bruno",
    isBot: false,
  });
  assert.equal(undone.action, "posted");
  assert.equal(undone.is_teacher, false);
  assert.equal(calls.length, 8);
  assert.equal(calls[6].method, "PATCH");
  assert.equal(calls[6].body.content, "PLAY! → Carpet 🧶");
  assert.equal(calls[7].method, "POST");
  assert.equal(calls[7].body.embeds[0].title, "Play → Carpet");

  // 6. Second authorized user (557620143325446154) also works!
  const marked2 = await processor.handleDiscordReaction({
    action: "add",
    messageId: wordOnlyId,
    emojiName: "❌",
    userId: "557620143325446154",
    displayName: "Klaudia",
    isBot: false,
  });
  assert.equal(marked2.action, "strikethrough_and_deleted_embed");
  assert.equal(calls[8].body.content, "~~PLAY! → Carpet 🧶~~ *(said by Klaudia)*");

  store.close();
});

test("all 9 connected FluentPet buttons exist in catalog with valid bluemoji.io URLs", () => {
  const connected = [
    "all done",
    "carpet",
    "help",
    "later",
    "now",
    "play",
    "puzzle",
    "together",
    "training",
  ];
  for (const key of connected) {
    assert.ok(catalog[key], `Missing catalog entry for ${key}`);
    assert.match(catalog[key].image_url, /^https:\/\/bluemoji\.io\/cdn-proxy\/.+\.png$/);
  }
});
