// サンバーシ（3人のリバーシ）の「とうろく」と「よびだし」の中継。テレビ電話リバーシの rv-push を写して 3人向けにしたもの。表は sb_ だけ
// 端末は 自分で作った id と secret で名乗る（ログインなし）。相手の id は、一度つながった（とうろく・いっしょに遊んだ）相手だけが知っている。
//   POST {op:"reg",     id, secret, names, expo?}       … 自分の名前（1台で2人なら2つ）と アプリの通知の宛先（Expo トークン）を登録・更新
//   POST {op:"accept",  id, secret, to, names, url?}    … とうろくリンクを開いた：招待した人（to）に知らせる（通知を受けとれれば 通知も）
//   POST {op:"pending", id, secret}                     … 自分あての「とうろく」を受けとる（受けとったら消す）
//   POST {op:"call",    id, secret, to, title, body, url, tag} … 相手に「あそぼう」の通知を送る
//   POST {op:"wait",    id, secret, to:[id..], room, n, names} … to の人たちを 自分の部屋で 待っている（5秒ごとに 送りなおす）。
//                                                    to のうち 自分を待っている人（20秒以内）を others で返す
//   POST {op:"peek",    id, secret}                  … 自分を 待っている人 ぜんぶ（others：[{id, room, n, names}]）
//   POST {op:"unwait",  id, secret}                  … 待つのを やめた（2026-11-24：おなじころに よびあっても つながるように）
//   POST {op:"code",    id, secret, names}            … お誘いの番号（6けた・24時間・4人まで）を もらう。まだ使える番号が あれば 同じ番号（2027-01-02、リバーシから）
//   POST {op:"redeem",  id, secret, code, names}      … お誘いの番号を入れた：番号を出した人に「とうろく」を伝える（accept と同じ）。{pid, names} を返す
// 電話のような 着信（2027-01-02、iPhone だけ。リバーシ rv-push から）：
//   reg に voip（PushKit の 宛先）を のせると、call は 通知ではなく 電話の 着信（CallKit）に なる。鍵は rv_config（apns_p8・apns_key_id・apns_team_id。リバーシと 共用）
//   POST {op:"ringcheck", id, secret, from}           … 着信中の 端末：from は まだ よんでいるか（{live}）
//   POST {op:"decline"|"answered"|"note", id, secret, to, note?} … 着信の 端末から：いまは むり／でた／集中モードで 鳴らなかった（focusblock）
//   wait の 返事に rings（よんだ人ごとの ようす：phone／no／answered／focus）をつける。unwait で 鳴っている 着信は 止まる
// （Supabase に デプロイ済み：uchinoaji プロジェクトの sb-push。この控えと 中身は同じ）
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ORIGINS = ["https://amane1234567jp-crypto.github.io", "https://www.uchinoaji.com"];
const originOk = (o: string) => ORIGINS.includes(o) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
async function sha(s: string) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(h, b => b.toString(16).padStart(2, "0")).join("");
}
const ok = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(v);
const clip = (v: unknown, n: number) => String(v ?? "").slice(0, n);
const namesOf = (v: unknown) => (Array.isArray(v) ? v : []).slice(0, 2).map(x => clip(x, 12)).filter(Boolean);

async function me(id: string, secret: string) {
  if (!ok(id) || !ok(secret)) return null;
  const { data, error } = await db.from("sb_devices").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.secret_hash !== await sha(secret)) return null;
  return data;
}
async function expoSend(to: string, title: string, body: string, data: Record<string, unknown>, ttl: number) {
  const msg = { to, title, body, sound: "default", priority: "high", ttl, channelId: "call", interruptionLevel: "time-sensitive", data };
  const r = await fetch("https://exp.host/--/api/v2/push/send", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(msg) });
  const j = await r.json().catch(() => ({}));
  const t = j && j.data && (Array.isArray(j.data) ? j.data[0] : j.data);
  if (t && t.status === "ok") return "ok";
  return (t && t.details && t.details.error) || ("http " + r.status);
}
const joined = (n: string[]) => n.join("・") || "あいて";

// iPhone の 電話のような 着信（PushKit の VoIP 通知）を APNs に 直接 送る
const BUNDLE = "com.uchinoaji.sanbasi";
const b64u = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let apnsJwt = "", apnsAt = 0;
async function apnsToken() {
  if (apnsJwt && Date.now() - apnsAt < 40 * 60e3) return apnsJwt;
  const { data } = await db.from("rv_config").select("k,v").in("k", ["apns_p8", "apns_key_id", "apns_team_id"]);
  const c = Object.fromEntries((data || []).map((r: any) => [r.k, r.v]));
  const pem = String(c.apns_p8 || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), ch => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const enc = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ alg: "ES256", kid: c.apns_key_id }), body = enc({ iss: c.apns_team_id, iat: Math.floor(Date.now() / 1000) });
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + body)));
  apnsJwt = head + "." + body + "." + b64u(sig); apnsAt = Date.now();
  return apnsJwt;
}
async function sendVoip(token: string, payload: Record<string, unknown>) {
  const r = await fetch(`https://api.push.apple.com/3/device/${token}`, { method: "POST", headers: {
    authorization: "bearer " + await apnsToken(), "apns-topic": BUNDLE + ".voip", "apns-push-type": "voip", "apns-priority": "10",
    "apns-expiration": String(Math.floor(Date.now() / 1000) + 45) }, body: JSON.stringify({ aps: {}, ...payload }) });
  const t = await r.text().catch(() => "");
  return { status: r.status, reason: (() => { try { return JSON.parse(t).reason || ""; } catch { return t.slice(0, 60); } })() };
}
const RING_ST: Record<string, string> = { decline: "no", answered: "answered", note: "focus" };

// 「とうろく」を 相手（to）に 伝える（accept と redeem で つかう）
async function pairUp(to: string, fromId: string, names: string[], url: string) {
  const { error } = await db.from("sb_pending").upsert({ to_id: to, from_id: fromId, names, at: new Date().toISOString() }, { onConflict: "to_id,from_id" });
  if (error) return error.message;
  const { data: t } = await db.from("sb_devices").select("expo").eq("id", to).maybeSingle();
  if (t && t.expo) { try { await expoSend(t.expo, "サンバーシ", `${joined(names)}が とうろく しました`, { url: clip(url, 400), tag: "sb-accept", from: fromId, at: Date.now() }, 3600); } catch (e) { } }
  return "";
}
const CODE_USES = 4;

async function handle(b: Record<string, any>, ip: string) {
  if (b.op === "reg") {
    if (!ok(b.id) || !ok(b.secret)) return [400, { error: "bad id" }];
    const h = await sha(b.secret);
    const { data: cur, error: e1 } = await db.from("sb_devices").select("secret_hash").eq("id", b.id).maybeSingle();
    if (e1) return [500, { error: e1.message }];
    if (cur && cur.secret_hash !== h) return [403, { error: "secret" }];
    const row: Record<string, unknown> = { id: b.id, secret_hash: h, names: namesOf(b.names), updated_at: new Date().toISOString() };
    if (typeof b.expo === "string" && /^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/.test(b.expo)) row.expo = b.expo;
    else if (b.clear) row.expo = null;
    if (typeof b.voip === "string" && /^[0-9a-f]{64,200}$/.test(b.voip)) row.voip = b.voip;
    const { error: e2 } = await db.from("sb_devices").upsert(row);
    if (e2) return [500, { error: e2.message }];
    return [200, { ok: true, push: !!row.expo || (!!cur && !b.clear) }];
  }
  if (b.op === "accept") {
    const from = await me(b.id, b.secret);
    if (!from) return [403, { error: "who" }];
    if (!ok(b.to) || b.to === from.id) return [400, { error: "bad to" }];
    const names = namesOf(b.names).length ? namesOf(b.names) : namesOf(from.names);
    const err = await pairUp(b.to, from.id, names, b.url);
    if (err) return [500, { error: err }];
    return [200, { ok: true }];
  }
  if (b.op === "code") {
    const m = await me(b.id, b.secret);
    if (!m) return [403, { error: "who" }];
    await db.from("sb_codes").delete().lt("at", new Date(Date.now() - 24 * 3600e3).toISOString());
    const names = namesOf(b.names).length ? namesOf(b.names) : namesOf(m.names);
    // あと1時間 以上 使える番号が あれば それを返す（何度 さそう画面を 開いても 同じ番号）
    const { data: cur } = await db.from("sb_codes").select("code,uses").eq("host_id", m.id).lt("uses", CODE_USES).gt("at", new Date(Date.now() - 23 * 3600e3).toISOString()).order("at", { ascending: false }).limit(1).maybeSingle();
    if (cur) { await db.from("sb_codes").update({ names }).eq("code", cur.code); return [200, { ok: true, code: cur.code }]; }
    for (let i = 0; i < 8; i++) {
      const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
      const { error } = await db.from("sb_codes").insert({ code, host_id: m.id, names });
      if (!error) return [200, { ok: true, code }];
    }
    return [500, { error: "code" }];
  }
  if (b.op === "redeem") {
    const from = await me(b.id, b.secret);
    if (!from) return [403, { error: "who" }];
    const code = String(b.code || "").replace(/\D/g, "");
    if (!/^[0-9]{6}$/.test(code)) return [400, { error: "bad code" }];
    // 当てずっぽう よけ：まちがいは 通信元ごとに 1時間 20回まで
    await db.from("sb_code_tries").delete().lt("at", new Date(Date.now() - 3600e3).toISOString());
    const { count } = await db.from("sb_code_tries").select("id", { count: "exact", head: true }).eq("ip", ip);
    if ((count || 0) >= 20) return [429, { error: "too many" }];
    const { data: row } = await db.from("sb_codes").select("code,host_id,names,uses").eq("code", code).gt("at", new Date(Date.now() - 24 * 3600e3).toISOString()).maybeSingle();
    if (!row) { await db.from("sb_code_tries").insert({ ip }); return [200, { ok: false, reason: "nocode" }]; }
    if (row.host_id === from.id) return [200, { ok: false, reason: "self" }];
    if (row.uses >= CODE_USES) return [200, { ok: false, reason: "used" }];
    await db.from("sb_codes").update({ uses: row.uses + 1 }).eq("code", code);
    const names = namesOf(b.names).length ? namesOf(b.names) : namesOf(from.names);
    const err = await pairUp(row.host_id, from.id, names, "");
    if (err) return [500, { error: err }];
    return [200, { ok: true, pid: row.host_id, names: row.names || [] }];
  }
  if (b.op === "pending") {
    const m = await me(b.id, b.secret);
    if (!m) return [403, { error: "who" }];
    const { data } = await db.from("sb_pending").select("from_id,names,at").eq("to_id", m.id).order("at", { ascending: true }).limit(20);
    if (data && data.length) await db.from("sb_pending").delete().eq("to_id", m.id).in("from_id", data.map((r: any) => r.from_id));
    return [200, { ok: true, list: (data || []).map((r: any) => ({ pid: r.from_id, names: r.names })) }];
  }
  if (b.op === "wait" || b.op === "peek" || b.op === "unwait") {
    const m = await me(b.id, b.secret);
    if (!m) return [403, { error: "who" }];
    if (b.op === "unwait") {
      await db.from("sb_waits").delete().eq("host_id", m.id);
      await db.from("sb_rings").update({ state: "cancel" }).eq("from_id", m.id).eq("state", "ring");
      return [200, { ok: true }];
    }
    const fresh = new Date(Date.now() - 20e3).toISOString();
    let q = db.from("sb_waits").select("host_id,room,n,names,at").contains("to_ids", [m.id]).gt("at", fresh).neq("host_id", m.id);
    if (b.op === "wait") {
      const to = (Array.isArray(b.to) ? b.to : []).filter(ok).filter((x: string) => x !== m.id).slice(0, 4);
      if (!to.length) return [400, { error: "bad to" }];
      if (!/^[a-z0-9]{4,40}$/.test(String(b.room || ""))) return [400, { error: "bad room" }];
      const { error } = await db.from("sb_waits").upsert({ host_id: m.id, to_ids: to, room: b.room, n: Math.max(0, Math.min(3, b.n | 0)), names: namesOf(b.names), at: new Date().toISOString() });
      if (error) return [500, { error: error.message }];
      q = q.in("host_id", to);
    }
    // ついでに 古い待ちを そうじ（1時間より前）
    if (Math.random() < 0.05) await db.from("sb_waits").delete().lt("at", new Date(Date.now() - 3600e3).toISOString());
    const { data } = await q.order("at", { ascending: false }).limit(5);
    let rings: unknown[] = [];
    if (b.op === "wait") {
      const { data: rg } = await db.from("sb_rings").select("to_id,state").eq("from_id", m.id).gt("at", new Date(Date.now() - 10 * 60e3).toISOString());
      rings = (rg || []).map((r: any) => ({ id: r.to_id, st: r.state === "ring" ? "phone" : r.state }));
    }
    return [200, { ok: true, others: (data || []).map((r: any) => ({ id: r.host_id, room: r.room, n: r.n, names: r.names })), rings }];
  }
  if (b.op === "call") {
    const from = await me(b.id, b.secret);
    if (!from) return [403, { error: "who" }];
    if (!ok(b.to)) return [400, { error: "bad to" }];
    // いたずら防止：1時間に 60回まで（3人なので リバーシの倍）
    const since = new Date(from.calls_since).getTime(), now = Date.now();
    const fresh = now - since > 3600e3, calls = fresh ? 1 : from.calls + 1;
    if (calls > 60) return [429, { error: "too many" }];
    await db.from("sb_devices").update({ calls, calls_since: fresh ? new Date().toISOString() : from.calls_since }).eq("id", from.id);
    const { data: to } = await db.from("sb_devices").select("id,expo,voip").eq("id", b.to).maybeSingle();
    if (to && to.voip) {
      // iPhone：電話のような 着信。だめな 宛先（アプリを 消した など）なら 消して 通知へ
      try {
        const r = await sendVoip(to.voip, { sbcall: 1, from: from.id, name: joined(namesOf(from.names)), url: clip(b.url, 400), at: now });
        if (r.status === 200) {
          await db.from("sb_rings").upsert({ from_id: from.id, to_id: to.id, state: "ring", at: new Date().toISOString() }, { onConflict: "from_id,to_id" });
          return [200, { ok: true, how: "phone" }];
        }
        if (r.status === 410 || r.reason === "BadDeviceToken" || r.reason === "Unregistered" || r.reason === "DeviceTokenNotForTopic") await db.from("sb_devices").update({ voip: null }).eq("id", to.id);
        console.log(JSON.stringify({ op: "voip", status: r.status, reason: r.reason, to: String(to.id).slice(0, 6) }));
      } catch (e) { console.log(JSON.stringify({ op: "voip", error: String(e).slice(0, 120) })); }
    }
    if (!to || !to.expo) return [200, { ok: false, reason: "nosub" }];
    try {
      const res = await expoSend(to.expo, clip(b.title, 60) || "サンバーシ", clip(b.body, 120), { url: clip(b.url, 400), tag: clip(b.tag, 40), from: from.id, at: now }, 600);
      if (res === "ok") return [200, { ok: true }];
      if (res === "DeviceNotRegistered") { await db.from("sb_devices").update({ expo: null }).eq("id", to.id); return [200, { ok: false, reason: "gone" }]; }
      return [200, { ok: false, reason: "expo " + res }];
    } catch (e) { return [200, { ok: false, reason: "expo net" }]; }
  }
  if (b.op === "ringcheck") {
    const m = await me(b.id, b.secret);
    if (!m) return [403, { error: "who" }];
    if (!ok(b.from)) return [400, { error: "bad from" }];
    const { data } = await db.from("sb_rings").select("state,at").eq("from_id", b.from).eq("to_id", m.id).maybeSingle();
    const live = !!data && data.state === "ring" && Date.now() - new Date(data.at).getTime() < 60e3;
    return [200, { ok: true, live }];
  }
  if (b.op === "decline" || b.op === "answered" || b.op === "note") {
    const m = await me(b.id, b.secret);
    if (!m) return [403, { error: "who" }];
    if (!ok(b.to)) return [400, { error: "bad to" }];
    if (b.op === "note" && b.note !== "focusblock") return [200, { ok: true }];
    await db.from("sb_rings").update({ state: RING_ST[b.op] }).eq("from_id", b.to).eq("to_id", m.id);
    return [200, { ok: true }];
  }
  return [400, { error: "op" }];
}

Deno.serve(async req => {
  const o = req.headers.get("origin") || "";
  const cors = { "Access-Control-Allow-Origin": originOk(o) ? o : ORIGINS[0], "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "Vary": "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return new Response("", { status: 405, headers: cors });
  let status = 500, body: unknown = { error: "server" };
  try {
    const b = await req.json();
    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60);
    [status, body] = (await handle(b, ip)) as [number, unknown];
    if (status >= 400) console.log(JSON.stringify({ op: b && b.op, status, error: (body as any) && (body as any).error, id: String((b && b.id) || "").slice(0, 6), to: String((b && b.to) || "").slice(0, 6) }));
  } catch (e) { body = { error: String(e).slice(0, 200) }; console.log(JSON.stringify({ status: 500, error: String(e).slice(0, 200) })); }
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
});
