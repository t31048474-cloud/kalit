// Kalit Telegram bot logic (used by worker.js). No dependencies.
import D from "./data.js";
import { TX } from "./i18n.js";

const KEYS = ["price", "metro", "uni", "shop", "cafe", "park", "clinic", "school", "gym"];
const PRE = {
  student: { price: 3, metro: 3, uni: 3, shop: 1, cafe: 2, park: 0, clinic: 0, school: 0, gym: 1 },
  family: { price: 2, metro: 1, uni: 0, shop: 3, cafe: 0, park: 3, clinic: 2, school: 3, gym: 0 },
  center: { price: 1, metro: 3, uni: 0, shop: 2, cafe: 2, park: 1, clinic: 1, school: 0, gym: 2 },
  econ: { price: 3, metro: 1, uni: 0, shop: 1, cafe: 0, park: 0, clinic: 0, school: 0, gym: 0 }
};
const LVE = ["🟢", "🟩", "🟡", "🔴"];
const LI = { ru: 0, uz: 1, en: 2 };
const HOURS = [8, 9, 12, 18, 21];
const TZ = 5; // Tashkent, UTC+5, no daylight saving
const BYID = new Map(D.listings.map(l => [l.id, l]));

/* ---------- small helpers ---------- */
const clamp = v => Math.max(0, Math.min(1, v));
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fill = (s, v) => { for (const k in v) s = s.split("{" + k + "}").join(v[k]); return s; };
const hav = (a, b, c, d) => { const r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r, h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const tx = u => TX[u.lang] || TX.ru;
const cityName = (k, u) => { const c = D.cities.find(x => x.k === k); return c ? c.n[LI[u.lang] ?? 0] : tx(u).all_cities; };
const sum = (n, u) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, u.lang === "en" ? "," : " ") + " " + (u.lang === "uz" ? "so‘m" : u.lang === "en" ? "UZS" : "сум");
const mln = (n, u) => { const v = (n / 1e6).toFixed(1).replace(/\.0$/, ""); return u.lang === "en" ? v + "M UZS" : v.replace(".", ",") + (u.lang === "uz" ? " mln so‘m" : " млн сум"); };
const num = (x, u) => u.lang === "en" ? String(x) : String(x).replace(".", ",");
const tashNow = (ms = Date.now()) => new Date(ms + TZ * 3600e3); // use getUTC* on this
const ymd = d => d.toISOString().slice(0, 10);
const dateAgo = (days, u) => { const d = tashNow(Date.now() - days * 864e5); return d.getUTCDate() + " " + tx(u).months[d.getUTCMonth()]; };
const img = (id, k) => `${D.img}${id}-${k}.jpg`;
async function hash(s) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("").slice(0, 32); }

/* ---------- Telegram API ---------- */
async function tg(env, method, body) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok && !/message is not modified/.test(j.description || "")) console.log("tg", method, j.description);
    return j;
  } catch (e) { console.log("tg error", method, String(e)); return { ok: false }; }
}

/* ---------- users in KV ---------- */
const newUser = (from) => ({ lang: ["uz", "en"].includes((from && from.language_code || "").slice(0, 2)) ? from.language_code.slice(0, 2) : "ru", linked: 0, acc: null, name: (from && from.first_name) || "", p: { w: { ...PRE.student }, city: "tash", bud: 7500000, uni: "tuit", rooms: "any", both: 0, ac: 0, furn: 0, stud: 0, pets: 0 }, daily: { on: 0, h: 9, n: 3 }, favs: [], req: [], geo: null });
async function getUser(env, id, from) { const u = await env.KV.get("u:" + id, "json"); return u || newUser(from); }
async function saveUser(env, id, u) {
  await env.KV.put("u:" + id, JSON.stringify(u));
}
async function saveDaily(env, id, u, extra) {
  if (u.daily.on) {
    const old = (await env.KV.getWithMetadata("d:" + id)).metadata || {};
    await env.KV.put("d:" + id, "1", { metadata: { h: u.daily.h, last: old.last || "", s: old.s || [], ...(extra || {}) } });
  } else await env.KV.delete("d:" + id);
}

/* ---------- link code from the website ---------- */
// k1 + acc(6) + weights(9 digits 0-3) + city(1, base36 index) + budget/100k (2, base36) + uni(1, base36 index) + rooms(a|1|2|3) + flags(1, base36) + lang(r|u|e)
function decode(code) {
  if (!/^k1[a-z0-9]{6}[0-3]{9}[0-9a-z][0-9a-z]{2}[0-9a-z][a123][0-9a-v][rue]$/.test(code || "")) return null;
  const acc = code.slice(2, 8), w = {}, ws = code.slice(8, 17);
  KEYS.forEach((k, i) => w[k] = +ws[i]);
  const city = code[17] === "z" ? { k: "all" } : D.cities[parseInt(code[17], 36)], bud = parseInt(code.slice(18, 20), 36) * 100000, uni = D.unis[parseInt(code[20], 36)], fl = parseInt(code[22], 36);
  if (!city || !uni || bud < 1e6 || bud > 4e7) return null;
  return { acc, lang: { r: "ru", u: "uz", e: "en" }[code[23]], p: { w, city: city.k, bud, uni: uni.id, rooms: code[21] === "a" ? "any" : code[21], both: fl & 1, ac: (fl >> 1) & 1, furn: (fl >> 2) & 1, stud: (fl >> 3) & 1, pets: (fl >> 4) & 1 } };
}

/* ---------- matching (same rules as the website) ---------- */
function uniFor(l, p) { const ids = Object.keys(l.unis); if (!ids.length) return null; if (l.unis[p.uni] != null) return p.uni; return ids.sort((a, b) => l.unis[a] - l.unis[b])[0]; }
function parts(l, p) {
  const tot = l.price + l.util, b = p.bud, uid = uniFor(l, p), km = uid ? l.unis[uid] : 10;
  return { price: clamp(1 - (tot - 0.75 * b) / (0.55 * b)), metro: clamp(1 - (l.mwalk - 5) / 20), uni: clamp(1 - (km - 0.8) / 7.2), shop: clamp(1 - (l.near.shop - 100) / 900), cafe: clamp(l.near.cafe / 10), park: clamp(1 - (l.near.park - 200) / 1600), clinic: clamp(1 - (l.near.clinic - 200) / 1800), school: clamp(1 - (l.near.school - 150) / 1250), gym: clamp(1 - (l.near.gym - 200) / 1600) };
}
function score(l, p) { const pr = parts(l, p); let a = 0, w = 0; KEYS.forEach(k => { a += p.w[k] * pr[k]; w += p.w[k]; }); return w ? Math.round(a / w * 100) : 50; }
function results(u, mode) {
  const p = u.p;
  if (mode === "f") return u.favs.map(id => BYID.get(id)).filter(Boolean);
  let list = D.listings.filter(l => (mode === "n" || p.city === "all" || l.city === p.city) && (p.rooms === "any" || (p.rooms === "3" ? l.rooms >= 3 : l.rooms === +p.rooms)) && (!p.both || (l.od != null && l.sd != null)) && (!p.ac || l.f.ac) && (!p.furn || l.f.furn) && (!p.stud || l.f.stud) && (!p.pets || l.f.pets));
  if (mode === "n" && u.geo) return list.map(l => [l, hav(u.geo[0], u.geo[1], l.lat, l.lon)]).sort((a, b) => a[1] - b[1]).slice(0, 30).map(x => x[0]);
  return list.map(l => [l, score(l, p)]).sort((a, b) => b[1] - a[1] || a[0].price - b[0].price).map(x => x[0]);
}
function reasons(l, u) {
  const t = tx(u), p = u.p, pr = parts(l, p), out = [];
  for (const k of KEYS.filter(k => p.w[k] > 0).sort((a, b) => p.w[b] * pr[b] - p.w[a] * pr[a]).slice(0, 3)) {
    if (k === "price") out.push(pr.price >= .6 ? t.w_bud : t.w_over);
    else if (k === "metro") out.push(fill(l.metro ? t.w_metro : t.w_bus, { v: l.mwalk }));
    else if (k === "uni") { const id = uniFor(l, p), un = D.unis.find(x => x.id === id); if (un) out.push(fill(t.w_uni, { u: un.n[LI[u.lang] ?? 0], v: num(l.unis[id], u) })); }
    else out.push(fill(t["w_" + k], { v: l.near[k] }));
  }
  return out;
}

/* ---------- texts ---------- */
function prefsText(u) {
  const t = tx(u), p = u.p, imp = KEYS.filter(k => p.w[k] >= 2).sort((a, b) => p.w[b] - p.w[a]);
  return [fill(t.sum_city, { c: esc(cityName(p.city, u)) }), fill(t.sum_bud, { b: mln(p.bud, u) }), fill(t.sum_rooms, { r: p.rooms === "any" ? t.any : p.rooms === "3" ? "3+" : p.rooms }), fill(t.sum_prio, { x: imp.length ? imp.map(k => LVE[p.w[k]] + " " + t.k[k]).join(", ") : t.sum_none })].join("\n");
}
function caption(l, u) {
  const t = tx(u), lg = LI[u.lang] ?? 0, s = score(l, u.p);
  const am = ["furn", "ac", "wash", "net", "park", "gen"].filter(k => l.f[k]).map(k => t.am[k]);
  const lines = [
    `<b>${esc(fill(t.title, { r: l.rooms }))}</b> · №${l.id}`,
    fill(t.c_where, { d: esc(l.dist[lg] + (l.reg ? "" : t.dist_s)), c: esc(cityName(l.city, u)) }),
    `💰 <b>${sum(l.price, u)}</b>${t.pm} · ${esc(fill(t.total, { v: mln(l.price + l.util, u) }))}`,
    fill(t.c_specs, { r: l.rooms, a: l.area, f: l.floor, fs: l.floors, t: l.nw ? t.t_new : t.t_old }),
    l.metro ? fill(t.c_metro, { m: l.mwalk, s: esc(l.metro[u.lang === "ru" ? 0 : 1]) }) : fill(t.c_bus, { m: l.mwalk })
  ];
  if (u.geo && u._mode === "n") lines.push(fill(t.c_dist, { k: num(Math.round(hav(u.geo[0], u.geo[1], l.lat, l.lon) * 10) / 10, u) }));
  const rs = reasons(l, u);
  lines.push(fill(t.c_match, { v: s }) + (rs.length ? " — " + esc(rs.join(" · ")) : ""));
  lines.push(l.od != null ? fill(t.c_own, { d: dateAgo(l.od, u) }) : t.c_pend);
  if (l.sd != null) lines.push(fill(t.c_staff, { d: dateAgo(l.sd, u) })); else if (l.od != null) lines.push(t.c_staff_wait);
  lines.push(l.rating ? fill(t.c_rate, { r: num(l.rating.r, u), n: l.rating.n }) : t.c_norate);
  const extra = [am.length ? fill(t.c_has, { x: am.join(", ") }) : "", l.f.stud ? t.c_stud : "", l.f.pets ? t.c_pets : ""].filter(Boolean).join(" · ");
  if (extra) lines.push(extra);
  lines.push(fill(t.c_near, l.near));
  lines.push(t.c_demo);
  return lines.join("\n");
}

/* ---------- keyboards ---------- */
const btn = (text, data) => ({ text, callback_data: data });
const url = (text, u) => ({ text, url: u });
function replyKb(u) { const t = tx(u); return { keyboard: [[{ text: t.kb_list }, { text: t.kb_fav }], [{ text: t.kb_flt }, { text: t.kb_set }], [{ text: t.kb_near, request_location: true }]], resize_keyboard: true, is_persistent: true }; }
function cardKb(l, u, mode, i, total) {
  const t = tx(u), fav = u.favs.includes(l.id);
  return { inline_keyboard: [
    [btn("◀️", `c:${mode}:${(i - 1 + total) % total}`), btn(`${i + 1} / ${total}`, "noop"), btn("▶️", `c:${mode}:${(i + 1) % total}`)],
    [btn(fav ? t.b_unfav : t.b_fav, `fv:${l.id}:${mode}:${i}`), btn(t.b_photos, `ph:${l.id}`)],
    [btn(t.b_map, `mp:${l.id}`), btn(t.b_book, `bk:${l.id}`)],
    [url(t.b_site, `${D.site}#listing-${l.id}`), btn(t.back, "menu")]
  ] };
}
function digestKb(l, u) { const t = tx(u), fav = u.favs.includes(l.id); return { inline_keyboard: [[btn(fav ? t.b_unfav : t.b_fav, `fv:${l.id}`), btn(t.b_photos, `ph:${l.id}`)], [btn(t.b_map, `mp:${l.id}`), url(t.b_site, `${D.site}#listing-${l.id}`)]] }; }
function menuKb(u) {
  const t = tx(u);
  return { inline_keyboard: [[btn(t.m_list, "c:a:0")], [btn(t.m_set, "set")], [btn(fill(t.m_fav, { n: u.favs.length }), "c:f:0"), btn(t.m_flt, "flt")], [btn(t.m_prio, "prs"), btn(t.m_near, "near")], [btn(t.m_lang, "lng"), btn(t.m_help, "help")], [url(t.m_site, D.site)]] };
}
function setKb(u) {
  const t = tx(u), d = u.daily;
  return { inline_keyboard: [
    [btn(d.on ? t.d_on : t.d_off, "dly:t")],
    HOURS.map(h => btn((d.h === h ? "• " : "") + String(h).padStart(2, "0") + ":00", `dly:h:${h}`)),
    [btn(t.d_cnt + ":", "noop"), ...[1, 3, 5].map(n => btn((d.n === n ? "• " : "") + n, `dly:n:${n}`))],
    [btn(t.d_now, "dly:now")],
    [btn(t.m_lang, "lng"), url(t.d_relink, D.site + "#profile")],
    ...(u.linked === 1 ? [[btn(t.d_unlink, "unl")]] : []),
    [btn(t.back, "menu")]
  ] };
}
function fltKb(u) {
  const t = tx(u), p = u.p, on = v => v ? " ✓" : "";
  return { inline_keyboard: [
    Object.keys(PRE).slice(0, 2).map(k => btn(t.pre[k], "pre:" + k)), Object.keys(PRE).slice(2).map(k => btn(t.pre[k], "pre:" + k)),
    [btn(fill(t.f_city, { c: cityName(p.city, u) }) + " ▾", "cty")],
    [btn("− 0,5", "bud:-"), btn("💰 " + mln(p.bud, u), "noop"), btn("+ 0,5", "bud:+")],
    [["any", t.any], ["1", "1"], ["2", "2"], ["3", "3+"]].map(([k, v]) => btn((p.rooms === k ? "• " : "") + "🛏 " + v, "rm:" + k)),
    [btn(fill(t.f_both, { v: p.both ? t.yes : t.no }), "ft:both")],
    [btn(t.f_ac + on(p.ac), "ft:ac"), btn(t.f_furn + on(p.furn), "ft:furn")],
    [btn(t.f_stud + on(p.stud), "ft:stud"), btn(t.f_pets + on(p.pets), "ft:pets")],
    [btn(t.m_prio, "prs")],
    [btn(t.f_show, "c:a:0"), btn(t.back, "menu")]
  ] };
}
function prioKb(u) { const t = tx(u), rows = []; for (let i = 0; i < KEYS.length; i += 2) rows.push(KEYS.slice(i, i + 2).map(k => btn(`${LVE[u.p.w[k]]} ${t.k[k]}`, "pr:" + k))); rows.push([btn(t.f_show, "c:a:0"), btn(t.back, "menu")]); return { inline_keyboard: rows }; }
function cityKb(u) { const t = tx(u), rows = []; for (let i = 0; i < D.cities.length; i += 3) rows.push(D.cities.slice(i, i + 3).map(c => btn((u.p.city === c.k ? "• " : "") + c.n[LI[u.lang] ?? 0], "cty:" + c.k))); rows.push([btn((u.p.city === "all" ? "• " : "") + t.all_cities, "cty:all")], [btn("⬅️", "flt")]); return { inline_keyboard: rows }; }
const langKb = () => ({ inline_keyboard: [[btn("🇷🇺 Русский", "lng:ru"), btn("🇺🇿 O‘zbekcha", "lng:uz"), btn("🇬🇧 English", "lng:en")]] });

/* ---------- screens ---------- */
async function screen(env, chat, msg, text, kb) {
  // edit a text message in place; a photo message gets a new message instead
  if (msg && !msg.photo) { const r = await tg(env, "editMessageText", { chat_id: chat, message_id: msg.message_id, text, parse_mode: "HTML", reply_markup: kb, disable_web_page_preview: true }); if (r.ok || /not modified/.test(r.description || "")) return; }
  await tg(env, "sendMessage", { chat_id: chat, text, parse_mode: "HTML", reply_markup: kb, disable_web_page_preview: true });
}
const showMenu = (env, chat, u, msg) => screen(env, chat, msg, fill(tx(u).menu_t, { p: prefsText(u) }), menuKb(u));
const showSettings = (env, chat, u, msg) => { const t = tx(u); return screen(env, chat, msg, fill(t.set_t, { on: u.daily.on ? t.on : t.off, h: String(u.daily.h).padStart(2, "0"), n: u.daily.n, a: u.linked === 1 ? "#" + u.acc : t.not_linked }), setKb(u)); };
const showFilters = (env, chat, u, msg) => screen(env, chat, msg, fill(tx(u).flt_t, { p: prefsText(u) }), fltKb(u));
const showPrio = (env, chat, u, msg) => screen(env, chat, msg, tx(u).prio_t, prioKb(u));
async function askLink(env, chat, u) { const t = tx(u); await tg(env, "sendMessage", { chat_id: chat, text: fill(t.hello_new, { n: esc(u.name || "") }), parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: [[url(t.btn_link, D.site + "#profile")], [btn(t.btn_skip, "skip")]] } }); }
async function showCard(env, chat, u, mode, i, msg) {
  u._mode = mode;
  const list = results(u, mode), t = tx(u);
  if (!list.length) return screen(env, chat, msg && !msg.photo ? msg : null, mode === "f" ? t.fav_empty : t.empty, { inline_keyboard: [[btn(t.m_flt, "flt"), btn(t.back, "menu")]] });
  i = ((i % list.length) + list.length) % list.length;
  const l = list[i], cap = caption(l, u), kb = cardKb(l, u, mode, i, list.length);
  if (msg && msg.photo) { const r = await tg(env, "editMessageMedia", { chat_id: chat, message_id: msg.message_id, media: { type: "photo", media: img(l.id, "c"), caption: cap, parse_mode: "HTML" }, reply_markup: kb }); if (r.ok || /not modified/.test(r.description || "")) return; }
  await tg(env, "sendPhoto", { chat_id: chat, photo: img(l.id, "c"), caption: cap, parse_mode: "HTML", reply_markup: kb });
}
async function sendDigest(env, chat, u, recent) {
  const t = tx(u), skip = new Set(recent || []);
  let picks = results(u, "a").filter(l => !skip.has(l.id)).slice(0, u.daily.n);
  if (!picks.length) picks = results(u, "a").slice(0, u.daily.n);
  if (!picks.length) { await tg(env, "sendMessage", { chat_id: chat, text: t.daily_none }); return []; }
  await tg(env, "sendMessage", { chat_id: chat, text: fill(t.daily_h, { n: picks.length }), parse_mode: "HTML", reply_markup: { inline_keyboard: [[btn(t.b_more, "c:a:0")]] } });
  for (const l of picks) { u._mode = "a"; await tg(env, "sendPhoto", { chat_id: chat, photo: img(l.id, "c"), caption: caption(l, u), parse_mode: "HTML", reply_markup: digestKb(l, u) }); }
  return picks.map(l => l.id);
}

/* ---------- updates ---------- */
async function onMessage(env, m) {
  const chat = m.chat.id, u = await getUser(env, chat, m.from), t = tx(u), text = (m.text || "").trim();
  if (!u.name && m.from) u.name = m.from.first_name || "";
  if (m.location) {
    const { latitude: la, longitude: lo } = m.location; let best = D.cities[0], bd = 1e9;
    for (const c of D.cities) { const k = hav(la, lo, c.lat, c.lon); if (k < bd) { bd = k; best = c; } }
    u.geo = [Math.round(la * 1e4) / 1e4, Math.round(lo * 1e4) / 1e4]; u.p.city = best.k; await saveUser(env, chat, u);
    await tg(env, "sendMessage", { chat_id: chat, text: fill(t.near_ok, { c: esc(best.n[LI[u.lang] ?? 0]) }), parse_mode: "HTML", reply_markup: replyKb(u) });
    return showCard(env, chat, u, "n", 0);
  }
  const [cmd, arg] = text.split(/\s+/);
  if (cmd === "/start") {
    if (arg) {
      const d = decode(arg);
      if (!d) return tg(env, "sendMessage", { chat_id: chat, text: t.bad_code });
      const again = u.linked === 1 && u.acc === d.acc;
      Object.assign(u, { linked: 1, acc: d.acc, lang: d.lang || u.lang, p: d.p }); await saveUser(env, chat, u);
      const t2 = tx(u);
      await tg(env, "sendMessage", { chat_id: chat, text: fill(again ? t2.relinked : t2.linked, { a: esc(d.acc), p: prefsText(u) }), parse_mode: "HTML", reply_markup: replyKb(u) });
      return showMenu(env, chat, u);
    }
    if (!u.linked) return askLink(env, chat, u);
    await tg(env, "sendMessage", { chat_id: chat, text: "👋", reply_markup: replyKb(u) });
    return showMenu(env, chat, u);
  }
  if (!u.linked) return askLink(env, chat, u);
  const is = key => Object.values(TX).some(L => L[key] === text);
  if (cmd === "/menu") return showMenu(env, chat, u);
  if (cmd === "/apartments" || is("kb_list")) return showCard(env, chat, u, "a", 0);
  if (cmd === "/favorites" || is("kb_fav")) return showCard(env, chat, u, "f", 0);
  if (cmd === "/filters" || is("kb_flt")) return showFilters(env, chat, u);
  if (cmd === "/settings" || is("kb_set")) return showSettings(env, chat, u);
  if (cmd === "/near" || is("kb_near")) return tg(env, "sendMessage", { chat_id: chat, text: t.near_ask, reply_markup: { keyboard: [[{ text: t.near_btn, request_location: true }]], resize_keyboard: true, one_time_keyboard: true } });
  if (cmd === "/lang") return tg(env, "sendMessage", { chat_id: chat, text: t.lang_t, reply_markup: langKb() });
  if (cmd === "/help") return tg(env, "sendMessage", { chat_id: chat, text: t.help, parse_mode: "HTML" });
  return tg(env, "sendMessage", { chat_id: chat, text: t.unknown, reply_markup: replyKb(u) });
}

async function onCallback(env, q) {
  const chat = q.message.chat.id, msg = q.message, data = q.data || "", [a, b, c, d] = data.split(":");
  const u = await getUser(env, chat, q.from), t = tx(u);
  let note = "";
  const done = () => tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: note || undefined });
  if (a === "noop") return done();
  if (a === "skip") { u.linked = 2; await saveUser(env, chat, u); await done(); await tg(env, "sendMessage", { chat_id: chat, text: t.skipped, reply_markup: replyKb(u) }); return showMenu(env, chat, u); }
  if (!u.linked) { await done(); return askLink(env, chat, u); }
  switch (a) {
    case "menu": await done(); return showMenu(env, chat, u, msg);
    case "help": await done(); return screen(env, chat, msg, t.help, { inline_keyboard: [[btn(t.back, "menu")]] });
    case "c": await done(); return showCard(env, chat, u, b, +c || 0, msg.photo ? msg : null);
    case "fv": {
      const id = +b, i = u.favs.indexOf(id);
      if (i >= 0) u.favs.splice(i, 1); else u.favs.unshift(id);
      u.favs = u.favs.slice(0, 50); await saveUser(env, chat, u); note = i >= 0 ? t.unfaved : t.faved; await done();
      const l = BYID.get(id);
      if (c) { if (c === "f") return showCard(env, chat, u, "f", +d || 0, msg); const total = results(u, c).length || 1; return tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: msg.message_id, reply_markup: cardKb(l, u, c, +d || 0, total) }); }
      return tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: msg.message_id, reply_markup: digestKb(l, u) });
    }
    case "ph": { await done(); const l = BYID.get(+b); if (!l) return; return tg(env, "sendMediaGroup", { chat_id: chat, media: [1, 2, 3].map((k, i) => ({ type: "photo", media: img(l.id, k), ...(i === 0 ? { caption: `№${l.id} · ${esc(fill(t.title, { r: l.rooms }))}, ${esc(l.dist[LI[u.lang] ?? 0])}`, parse_mode: "HTML" } : {}) })) }); }
    case "mp": { await done(); const l = BYID.get(+b); if (!l) return; return tg(env, "sendVenue", { chat_id: chat, latitude: l.lat, longitude: l.lon, title: `№${l.id} · ${fill(t.title, { r: l.rooms })}`, address: `${l.dist[LI[u.lang] ?? 0]}, ${cityName(l.city, u)}` }); }
    case "bk": {
      await done();
      if (!c) return tg(env, "sendMessage", { chat_id: chat, text: fill(t.bk_day, { id: b }), reply_markup: { inline_keyboard: [t.days.map((x, i) => btn(x, `bk:${b}:${i + 1}`))] } });
      if (!d) return screen(env, chat, msg, t.bk_time, { inline_keyboard: [["10:00", "13:00", "16:00", "19:00"].map(x => btn(x, `bk:${b}:${c}:${x.slice(0, 2)}`))] });
      const day = tashNow(Date.now() + (+c) * 864e5), ds = day.getUTCDate() + " " + t.months[day.getUTCMonth()], ts = d + ":00";
      u.req = [{ id: +b, date: ymd(day), time: ts }, ...(u.req || [])].slice(0, 10); await saveUser(env, chat, u);
      return screen(env, chat, msg, fill(t.bk_ok, { d: ds, t: ts }), { inline_keyboard: [[btn(t.back, "menu")]] });
    }
    case "set": await done(); return showSettings(env, chat, u, msg);
    case "dly": {
      if (b === "now") { await done(); const meta = (await env.KV.getWithMetadata("d:" + chat)).metadata || {}; const sent = await sendDigest(env, chat, u, meta.s); if (u.daily.on && sent.length) await env.KV.put("d:" + chat, "1", { metadata: { h: u.daily.h, last: meta.last || "", s: [...sent, ...(meta.s || [])].slice(0, 15) } }); return; }
      if (b === "t") u.daily.on = u.daily.on ? 0 : 1;
      if (b === "h") { u.daily.h = +c; u.daily.on = 1; }
      if (b === "n") u.daily.n = +c;
      await saveUser(env, chat, u); await saveDaily(env, chat, u); await done();
      return showSettings(env, chat, u, msg);
    }
    case "unl": u.linked = 2; u.acc = null; await saveUser(env, chat, u); note = t.unlinked; await done(); return showSettings(env, chat, u, msg);
    case "lng": {
      if (!b) { await done(); return screen(env, chat, msg, t.lang_t, langKb()); }
      u.lang = b; await saveUser(env, chat, u); const t2 = tx(u); note = t2.lang_ok; await done();
      await tg(env, "sendMessage", { chat_id: chat, text: t2.lang_ok, reply_markup: replyKb(u) });
      return showMenu(env, chat, u);
    }
    case "flt": await done(); return showFilters(env, chat, u, msg);
    case "prs": await done(); return showPrio(env, chat, u, msg);
    case "pr": u.p.w[b] = ((u.p.w[b] || 0) + 1) % 4; await saveUser(env, chat, u); note = `${t.k[b]}: ${t.lv[u.p.w[b]]}`; await done(); return showPrio(env, chat, u, msg);
    case "pre": u.p.w = { ...PRE[b] }; await saveUser(env, chat, u); note = t.pre_ok; await done(); return showFilters(env, chat, u, msg);
    case "cty": if (!b) { await done(); return screen(env, chat, msg, t.city_t, cityKb(u)); } u.p.city = b; u.geo = null; await saveUser(env, chat, u); await done(); return showFilters(env, chat, u, msg);
    case "bud": u.p.bud = Math.max(1500000, Math.min(30000000, u.p.bud + (b === "+" ? 500000 : -500000))); await saveUser(env, chat, u); await done(); return showFilters(env, chat, u, msg);
    case "rm": u.p.rooms = b; await saveUser(env, chat, u); await done(); return showFilters(env, chat, u, msg);
    case "ft": u.p[b] = u.p[b] ? 0 : 1; await saveUser(env, chat, u); await done(); return showFilters(env, chat, u, msg);
    case "near": await done(); return tg(env, "sendMessage", { chat_id: chat, text: t.near_ask, reply_markup: { keyboard: [[{ text: t.near_btn, request_location: true }]], resize_keyboard: true, one_time_keyboard: true } });
    default: return done();
  }
}

/* ---------- daily picks (cron every 15 min) ---------- */
export async function runDaily(env, ms = Date.now()) {
  const now = tashNow(ms), hour = now.getUTCHours(), today = ymd(now);
  let budget = 45, cursor;
  do {
    const page = await env.KV.list({ prefix: "d:", cursor }); budget--;
    for (const k of page.keys) {
      const m = k.metadata || {};
      if (m.h !== hour || m.last === today) continue;
      const u = await env.KV.get("u:" + k.name.slice(2), "json"); budget--;
      if (!u || !u.daily || !u.daily.on) { await env.KV.delete(k.name); budget--; continue; }
      if (budget < u.daily.n + 3) return;
      const sent = await sendDigest(env, +k.name.slice(2), u, m.s); budget -= sent.length + 1;
      await env.KV.put(k.name, "1", { metadata: { h: m.h, last: today, s: [...sent, ...(m.s || [])].slice(0, 15) } }); budget--;
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && budget > 8);
}

/* ---------- setup: webhook, commands, descriptions ---------- */
async function setup(env, origin) {
  const out = {};
  out.webhook = await tg(env, "setWebhook", { url: origin + "/webhook", secret_token: await hash("hook:" + env.TELEGRAM_BOT_TOKEN), allowed_updates: ["message", "callback_query"], max_connections: 20 });
  for (const lang of ["ru", "uz", "en"]) {
    const c = TX[lang].cmd, commands = Object.keys(c).map(k => ({ command: k, description: c[k] }));
    out["cmd_" + lang] = (await tg(env, "setMyCommands", { commands, ...(lang === "ru" ? {} : { language_code: lang }) })).ok;
    await tg(env, "setMyDescription", { description: TX[lang].desc, ...(lang === "ru" ? {} : { language_code: lang }) });
    await tg(env, "setMyShortDescription", { short_description: TX[lang].short, ...(lang === "ru" ? {} : { language_code: lang }) });
  }
  return out;
}

export const handlers = {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    if (req.method === "POST" && u.pathname === "/webhook") {
      if (req.headers.get("x-telegram-bot-api-secret-token") !== await hash("hook:" + env.TELEGRAM_BOT_TOKEN)) return new Response("forbidden", { status: 403 });
      const upd = await req.json().catch(() => null);
      if (upd) ctx.waitUntil((upd.callback_query ? onCallback(env, upd.callback_query) : upd.message ? onMessage(env, upd.message) : Promise.resolve()).catch(e => console.log("update error", e && e.stack || e)));
      return new Response("ok");
    }
    if (u.pathname === "/setup") {
      if (u.searchParams.get("key") !== await hash("setup:" + env.TELEGRAM_BOT_TOKEN)) return new Response("forbidden", { status: 403 });
      return Response.json(await setup(env, u.origin));
    }
    return new Response("Kalit bot is running ✓", { headers: { "content-type": "text/plain; charset=utf-8" } });
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(runDaily(env, event.scheduledTime)); }
};
export { decode, results, score, caption, onMessage, onCallback, setup };
