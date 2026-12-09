// Local test: simulates Telegram updates against the bot with an in-memory KV and a fake Telegram API.
// Run: node test/run.mjs
import { handlers, runDaily, decode } from "../src/core.js";
import assert from "node:assert/strict";

const kv = new Map();
const KV = {
  async get(k, type) { const v = kv.get(k); if (!v) return null; return type === "json" ? JSON.parse(v.value) : v.value; },
  async getWithMetadata(k) { const v = kv.get(k); return { value: v ? v.value : null, metadata: v ? v.metadata : null }; },
  async put(k, value, o = {}) { kv.set(k, { value, metadata: o.metadata || null }); },
  async delete(k) { kv.delete(k); },
  async list({ prefix }) { return { keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name, metadata: kv.get(name).metadata })), list_complete: true }; }
};
const env = { KV, TELEGRAM_BOT_TOKEN: "123:TEST" };
const calls = [];
globalThis.fetch = async (url, init) => {
  const method = String(url).split("/").pop(), body = JSON.parse(init.body);
  calls.push({ method, body });
  const caption = body.caption || "";
  if (caption.length > 1024) throw new Error("caption too long: " + caption.length);
  if ((body.text || "").length > 4096) throw new Error("text too long");
  const kb = body.reply_markup && body.reply_markup.inline_keyboard;
  if (kb) for (const row of kb) for (const b of row) if (b.callback_data && Buffer.byteLength(b.callback_data) > 64) throw new Error("callback_data too long " + b.callback_data);
  return { json: async () => ({ ok: true, result: { message_id: 77 } }) };
};
const waits = [];
const ctx = { waitUntil: p => waits.push(p) };
const hash = async s => { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("").slice(0, 32); };
const secret = await hash("hook:" + env.TELEGRAM_BOT_TOKEN);
let uid = 1;
async function send(update, ok = true) {
  calls.length = 0; waits.length = 0;
  const r = await handlers.fetch(new Request("https://bot.example/webhook", { method: "POST", headers: { "x-telegram-bot-api-secret-token": ok ? secret : "bad" }, body: JSON.stringify({ update_id: uid++, ...update }) }), env, ctx);
  await Promise.all(waits);
  return r;
}
const from = { id: 555, first_name: "Али", language_code: "ru" };
const chat = { id: 555, type: "private" };
const msg = text => ({ message: { message_id: uid, from, chat, text } });
const photoMsg = { message_id: 900, chat, photo: [{}] };
const textMsg = { message_id: 901, chat, text: "menu" };
const cb = (data, m = textMsg) => ({ callback_query: { id: "q" + uid, from, message: m, data } });
const last = name => calls.filter(c => c.method === name).pop();

// wrong secret is rejected
assert.equal((await send(msg("/start"), false)).status, 403);
// 1. /start without code asks to connect the website account
await send(msg("/start"));
assert.match(last("sendMessage").body.text, /подключите аккаунт сайта/i);
// other commands also ask to connect first
await send(msg("/menu"));
assert.match(last("sendMessage").body.text, /подключите аккаунт/i);
// 2. /start with a code from the website links the account and imports settings
const code = "k1ab12cd" + "333120001" + "0" + (75).toString(36).padStart(2, "0") + "0" + "a" + "1" + "r";
assert.ok(decode(code), "code decodes");
assert.equal(decode(code.slice(0,17)+"z"+code.slice(18)).p.city, "all", "all cities code");
assert.equal(decode("k1bad"), null);
await send(msg("/start " + code));
const u = JSON.parse(kv.get("u:555").value);
assert.equal(u.linked, 1); assert.equal(u.acc, "ab12cd"); assert.equal(u.p.bud, 7500000); assert.equal(u.p.both, 1);
assert.match(calls[0].body.text, /подключён/);
assert.ok(calls.some(c => c.body.reply_markup && c.body.reply_markup.inline_keyboard), "menu shown");
// 3. /menu: first button is apartments, second is settings
await send(msg("/menu"));
const kb = last("sendMessage").body.reply_markup.inline_keyboard;
assert.equal(kb[0][0].callback_data, "c:a:0"); assert.equal(kb[1][0].callback_data, "set");
// 4. apartments: a photo with full details
await send(cb("c:a:0"));
const p = last("sendPhoto").body;
assert.match(p.photo, /bot-img\/\d+-c\.jpg$/);
for (const re of [/Комнат: \d/, /м²/, /📍/, /Оценка жильцов|Оценок жильцов/, /сум/, /Совпадение/]) assert.match(p.caption, re);
console.log("--- card caption ---\n" + p.caption + "\n--------------------");
// flip to the next flat edits the same message
await send(cb("c:a:1", photoMsg));
assert.ok(last("editMessageMedia"), "carousel edits in place");
// all photos, map, favourite, booking
const id = +p.reply_markup.inline_keyboard[1][1].callback_data.split(":")[1];
await send(cb("ph:" + id, photoMsg)); assert.equal(last("sendMediaGroup").body.media.length, 3);
await send(cb("mp:" + id, photoMsg)); assert.ok(last("sendVenue").body.latitude);
await send(cb(`fv:${id}:a:0`, photoMsg)); assert.ok(JSON.parse(kv.get("u:555").value).favs.includes(id));
await send(cb("c:f:0")); assert.ok(last("sendPhoto"), "favorites carousel");
await send(cb("bk:" + id, photoMsg)); await send(cb(`bk:${id}:1`)); await send(cb(`bk:${id}:1:16`));
assert.match(last("editMessageText").body.text, /Заявка/);
// 5. settings: daily on/off, time, count, send now
await send(cb("set")); assert.match(last("editMessageText").body.text, /Ежедневная подборка/);
await send(cb("dly:t")); assert.ok(kv.has("d:555"), "daily index created");
await send(cb("dly:h:12")); assert.equal(kv.get("d:555").metadata.h, 12);
await send(cb("dly:n:1"));
await send(cb("dly:now")); assert.ok(last("sendPhoto"), "digest sent now");
// cron at 12:00 Tashkent sends the digest once a day
const noonUTC = Date.UTC(2026, 11, 10, 7, 0);
calls.length = 0; await runDaily(env, noonUTC);
assert.equal(calls.filter(c => c.method === "sendPhoto").length, 1, "one flat in digest");
calls.length = 0; await runDaily(env, noonUTC + 15 * 60e3);
assert.equal(calls.length, 0, "not sent twice the same day");
calls.length = 0; await runDaily(env, noonUTC + 3600e3);
assert.equal(calls.length, 0, "other hours skipped");
await send(cb("dly:t")); assert.ok(!kv.has("d:555"), "daily off removes index");
// 6. filters, priorities, presets, city, language
await send(cb("flt")); await send(cb("pre:family")); await send(cb("pr:gym")); await send(cb("bud:+")); await send(cb("rm:2")); await send(cb("ft:ac")); await send(cb("cty")); await send(cb("cty:sam"));
const u2 = JSON.parse(kv.get("u:555").value);
assert.equal(u2.p.city, "sam"); assert.equal(u2.p.rooms, "2"); assert.equal(u2.p.bud, 8000000); assert.equal(u2.p.w.gym, 1);
await send(cb("c:a:0")); assert.ok(last("sendPhoto") || last("sendMessage"));
// 7. near me with a location in Bukhara
await send({ message: { message_id: 5, from, chat, location: { latitude: 39.77, longitude: 64.42 } } });
assert.match(calls[0].body.text, /Бухара/); assert.match(last("sendPhoto").body.caption, /км от вас/);
// 8. reply keyboard buttons and language switch
await send(msg("❤️ Избранное")); assert.ok(last("sendPhoto") || last("sendMessage"));
await send(cb("lng:uz")); assert.match(calls.find(c => c.method === "sendMessage").body.text, /O‘zbekcha/);
await send(msg("🏠 Kvartiralar")); assert.match(last("sendPhoto").body.caption, /so‘m/);
await send(msg("/help")); assert.match(last("sendMessage").body.text, /Kalit/);
// every listing in every language fits Telegram limits
const { default: D } = await import("../src/data.js");
const { caption } = await import("../src/core.js");
for (const lang of ["ru", "uz", "en"]) for (const l of D.listings) { const c = caption(l, { lang, p: u2.p, favs: [], geo: [41.3, 69.2], _mode: "n" }); assert.ok(c.length <= 1024, `caption ${l.id} ${lang} ${c.length}`); }
// setup endpoint is protected
assert.equal((await handlers.fetch(new Request("https://bot.example/setup?key=x"), env, ctx)).status, 403);
const sk = await hash("setup:" + env.TELEGRAM_BOT_TOKEN); calls.length = 0;
const sr = await handlers.fetch(new Request("https://bot.example/setup?key=" + sk), env, ctx);
assert.equal(sr.status, 200); assert.equal(calls[0].method, "setWebhook"); assert.equal(calls[0].body.url, "https://bot.example/webhook");
console.log("All bot tests passed ✓");
