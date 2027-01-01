/* ---------- 遠隔対戦：3人ぶんのビデオ通話と手の同期 ----------
   テレビ電話リバーシ（reversi/src/net.js）の しくみを 3台まで に広げたもの。
   - 部屋を作った端末が「ホスト」。招待リンク（?r=部屋）を開いた端末が「ゲスト」（2台まで）。
   - 1台のスマホで 2人が遊べる：つなぐときに「ひとり／ふたり」を伝え、ホストが色（席）を わりあてる。
   - 盤は「手の履歴」で同期する。ホストの履歴が正。ゲストの手は ホストが確かめてから 全員に配る。
   - 映像・音声は 全員どうしで直接つなぐ（ゲスト→ホスト、あとから来たゲスト→先にいたゲスト）。
   - 紹介役は PeerJS の公開サーバー。直接つながらないときの 中継（TURN）は reversi と同じ Open Relay。 */
const NET = (() => {
  const q = new URLSearchParams(location.search);
  const ps = q.get("ps");   // 確認用：?ps=127.0.0.1:9000 で手元の紹介役サーバー
  const OPT = ps ? { host: ps.split(":")[0], port: +ps.split(":")[1], path: "/", secure: false } : {};
  const STUN = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
  const TURN_HOST = "staticauth.openrelay.metered.ca", TURN_SECRET = "openrelayprojectsecret";
  async function turnServers() {
    try {
      const user = `${Math.floor(Date.now() / 1000) + 12 * 3600}:sanbasi`;
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(TURN_SECRET), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
      const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(user)));
      return [{ urls: [`turn:${TURN_HOST}:80`, `turn:${TURN_HOST}:80?transport=tcp`, `turn:${TURN_HOST}:443`, `turns:${TURN_HOST}:443?transport=tcp`], username: user, credential: btoa(String.fromCharCode(...sig)) }];
    } catch (e) { return []; }
  }
  const idOf = room => "sanbasi-rm-" + room;
  const rndId = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, b => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join(""); };
  const DEV_KEY = "sanbasi-dev", ROOM_KEY = "sanbasi-room";
  let dev = null; try { dev = localStorage.getItem(DEV_KEY); } catch (e) { }
  if (!dev) { dev = rndId(12); try { localStorage.setItem(DEV_KEY, dev); } catch (e) { } }

  const N = {
    role: q.get("r") ? "guest" : null,   // null = 1台で遊ぶ
    room: q.get("r") || null, dev,
    peer: null, local: null, media: "", mediaErr: "",   // mediaErr：ことわられた 理由（NotAllowedError＝設定で オフ）
    conns: new Map(),    // ホスト：peerId → データの線
    hostConn: null,      // ゲスト：ホストへの線
    calls: new Map(),    // peerId → 通話
    heard: new Map(),    // peerId → 最後に便りがあった時刻
    open: false, handlers: {},
    on(type, fn) { this.handlers[type] = fn; },
    get available() { return typeof Peer !== "undefined" && !!navigator.mediaDevices; },
  };
  const emit = (type, ...a) => N.handlers[type]?.(...a);

  async function camera() {
    const V = { facingMode: "user", width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 12, max: 15 } };
    const A = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    N.local = null; N.media = ""; N.mediaErr = "";
    await NATIVE.media();
    for (const [c, label] of [[{ video: V, audio: A }, "both"], [{ audio: A }, "audio"], [{ video: V }, "video"]]) {
      try { N.local = await navigator.mediaDevices.getUserMedia(c); N.media = label; break; } catch (e) { if (e && e.name && N.mediaErr !== "NotAllowedError") N.mediaErr = e.name; /* 次をためす */ }
    }
    if (N.local) N.local.getTracks().forEach(t => t.addEventListener("ended", () => setTimeout(refreshMedia, 800)));
    emit("local", N.local);
  }
  // 止まった（ended / muted のままの）カメラ・マイクを取りなおして、通話中の線ぜんぶを 新しい線に差しかえる
  let refreshing = false;
  async function refreshMedia(force) {
    if (refreshing || !N.role) return false;
    const old = N.local;
    const dead = !old || !old.getTracks().length || old.getTracks().some(t => t.readyState === "ended" || t.muted);
    if (!dead && !force) return false;
    refreshing = true;
    try {
      await camera();
      for (const call of N.calls.values()) {
        const pc = call.peerConnection; if (!pc || !N.local) continue;
        for (const snd of pc.getSenders()) {
          const kind = snd.track && snd.track.kind, t = kind && N.local.getTracks().find(x => x.kind === kind);
          if (t) try { await snd.replaceTrack(t); } catch (e) { }
        }
      }
      if (old && old !== N.local) old.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
      // カメラ・マイクが あとから 使えるように なった（設定で オンに した など）：送る線が ない 相手とは かけなおす
      if (N.local) for (const [id, call] of [...N.calls]) {
        const pc = call.peerConnection, has = pc ? pc.getSenders().filter(x => x.track).map(x => x.track.kind) : [];
        if (!N.local.getTracks().some(t => !has.includes(t.kind))) continue;
        if (N.role === "guest") { N.calls.delete(id); try { call.close(); } catch (e) { } callPeer(id); }
        else N.sendTo(id, { t: "recall" });
      }
    } finally { refreshing = false; }
    return true;
  }
  N.refreshMedia = refreshMedia;
  // いまのつながり方（設定に出す）：直接／中継サーバー
  N.linkType = async () => {
    const out = [];
    for (const call of N.calls.values()) {
      try {
        const st = await call.peerConnection.getStats(); let pair = null, loc = {};
        st.forEach(r => { if (r.type === "candidate-pair" && r.state === "succeeded" && (r.nominated || r.selected)) pair = r; if (r.type === "local-candidate") loc[r.id] = r; });
        if (pair && loc[pair.localCandidateId]) out.push(loc[pair.localCandidateId].candidateType === "relay" ? "中継サーバー" : "直接");
      } catch (e) { }
    }
    return out.length ? out.join("・") : "まだ";
  };
  N.newRoom = () => { try { localStorage.removeItem(ROOM_KEY); } catch (e) { } };
  N.stop = () => { N.stopped = true; try { N.hostConn && N.hostConn.close(); } catch (e) { } };
  // 発熱対策（reversi と同じ）：H.264 を先に、映像の帯域に上限
  function tuneSdp(sdp) {
    try {
      const lines = sdp.split("\r\n"), h264 = [], rtxOf = {};
      lines.forEach(l => { let m = l.match(/^a=rtpmap:(\d+) H264\/90000/); if (m) h264.push(m[1]); m = l.match(/^a=fmtp:(\d+) apt=(\d+)/); if (m) rtxOf[m[2]] = m[1]; });
      const pref = h264.concat(h264.map(p => rtxOf[p]).filter(Boolean));
      let inVideo = false; const out = [];
      for (const l of lines) {
        if (l.startsWith("m=")) inVideo = l.startsWith("m=video");
        if (inVideo && l.startsWith("m=video") && pref.length) { const p = l.split(" "); out.push(p.slice(0, 3).concat(pref.filter(x => p.includes(x)), p.slice(3).filter(x => !pref.includes(x))).join(" ")); continue; }
        out.push(l);
        if (inVideo && l.startsWith("c=")) out.push("b=AS:250");
      }
      return out.join("\r\n");
    } catch (e) { return sdp; }
  }
  const CALL_OPT = { sdpTransform: tuneSdp };
  function watchCall(call) {
    const old = N.calls.get(call.peer);
    if (old && old !== call) try { old.close(); } catch (e) { }
    N.calls.set(call.peer, call);
    call.on("stream", s => { call.__s = s; emit("stream", call.peer, s); });
    call.on("close", () => { if (N.calls.get(call.peer) === call) { N.calls.delete(call.peer); emit("gone", call.peer); if (N.role === "guest" && want.has(call.peer)) watchMedia(3000); } });
  }
  // 相手の 映像・声が 来ているか（その相手との いまの 通話で）
  const liveFrom = id => { const c = N.calls.get(id), s = c && c.__s; return !!(s && s.getTracks().some(t => t.readyState === "live")); };
  N.liveFrom = liveFrom;
  /* 映像の 見はり（リバーシ 2026-12-08〜10 と 同じ 考え）：ゲームは つながるのに 映像が 来ないことが ある
     （長く 裏に いた あと など）。かける 側（ゲスト）が 8秒ごとに たしかめ、来ていなければ その相手だけ かけなおす（3回まで）。
     ホストは 受ける 側なので、12秒 たっても ゲストの 映像が 来なければ「recall」で かけなおしを たのむ */
  const want = new Set(), tries = new Map();
  let mediaT = 0;
  function watchMedia(delay) { clearTimeout(mediaT); mediaT = setTimeout(checkMedia, delay || 8000); }
  function checkMedia() {
    if (N.role !== "guest" || !N.open || !N.peer || N.peer.destroyed) return;
    let again = false;
    for (const id of want) {
      if (liveFrom(id)) continue;
      const n = tries.get(id) || 0; if (n >= 3) continue;
      tries.set(id, n + 1); again = true;
      const old = N.calls.get(id); if (old) { N.calls.delete(id); try { old.close(); } catch (e) { } }
      callPeer(id);
    }
    if (again) mediaT = setTimeout(checkMedia, 8000);
  }
  function callPeer(id) { if (!N.peer || N.calls.has(id)) return; try { watchCall(N.peer.call(id, N.local || new MediaStream(), CALL_OPT)); } catch (e) { } }
  function answer(c) { c.answer(N.local || undefined, CALL_OPT); watchCall(c); }
  function makePeer(id, opt) {
    const p = id ? new Peer(id, opt) : new Peer(opt);
    p.on("disconnected", () => setTimeout(() => { try { if (!p.destroyed) p.reconnect(); } catch (e) { } }, 1500));
    return p;
  }

  // ---- ホスト ----
  async function host(fresh) {
    N.role = "host";
    let saved = null; try { saved = JSON.parse(localStorage.getItem(ROOM_KEY)); } catch (e) { }
    // 部屋は端末に固定（一度送ったリンクが ずっと使える。設定「あたらしい へやに する」で作りなおす）
    N.room = (!fresh && saved && saved.room) ? saved.room : rndId(8);
    try { localStorage.setItem(ROOM_KEY, JSON.stringify({ room: N.room, at: Date.now() })); } catch (e) { }
    await camera();
    const opt = Object.assign({}, OPT, { config: { iceServers: [...STUN, ...(await turnServers())], iceTransportPolicy: CFG.relay ? "relay" : "all" } });
    const start = () => {
      N.peer = makePeer(idOf(N.room), opt);
      N.peer.on("open", () => emit("ready"));
      N.peer.on("connection", conn => {
        conn.on("open", () => {
          N.conns.set(conn.peer, conn); N.heard.set(conn.peer, Date.now());
          let asked = 0;
          const look = () => { if (N.conns.get(conn.peer) !== conn || liveFrom(conn.peer) || asked >= 2) return; asked++; N.sendTo(conn.peer, { t: "recall" }); setTimeout(look, 15000); };
          setTimeout(look, 14000);
        });
        conn.on("data", m => { N.heard.set(conn.peer, Date.now()); if (m && m.t !== "ping") emit("msg", m, conn.peer); });
        const bye = () => { if (N.conns.get(conn.peer) === conn) { N.conns.delete(conn.peer); emit("left", conn.peer); } };
        conn.on("close", bye); conn.on("error", bye);
      });
      N.peer.on("call", answer);
      N.peer.on("error", e => { if (e.type === "unavailable-id") { N.peer.destroy(); setTimeout(start, 3000); } else emit("error", e.type); });
    };
    start();
  }
  N.sendTo = (peerId, m) => { const c = N.conns.get(peerId); if (c && c.open) try { c.send(m); } catch (e) { } };
  N.broadcast = m => { for (const id of N.conns.keys()) N.sendTo(id, m); };

  // ---- ゲスト ----
  let hello = null;
  async function guest(seats, names, extra) {
    N.role = "guest"; hello = Object.assign({ t: "hello", dev, seats, names: names || [], pid: PEOPLE.pid }, extra || {});
    await camera();
    const opt = Object.assign({}, OPT, { config: { iceServers: [...STUN, ...(await turnServers())], iceTransportPolicy: CFG.relay ? "relay" : "all" } });
    N.peer = makePeer(null, opt);
    N.peer.on("open", dial);
    N.peer.on("call", answer);
    N.peer.on("error", e => { if (e.type === "peer-unavailable") setTimeout(dial, 3000); else emit("error", e.type); });
  }
  function dial() {
    if (N.open || N.stopped || !N.peer || N.peer.destroyed) return;
    if (N.peer.disconnected) { try { N.peer.reconnect(); } catch (e) { } setTimeout(dial, 3000); return; }
    const conn = N.peer.connect(idOf(N.room), { serialization: "json", reliable: true });
    N.hostConn = conn;
    conn.on("open", () => {
      N.open = true; N.heard.set("host", Date.now()); emit("open");
      conn.send(hello);   // 通話は ホストに受け入れられて（名簿が届いて）から かける
    });
    conn.on("data", m => {
      if (conn !== N.hostConn) return;
      N.heard.set("host", Date.now());
      if (!m || m.t === "ping") return;
      // ホストから「映像が 来ていない。かけなおして」
      if (m.t === "recall") { const h = idOf(N.room); tries.set(h, 0); if (!liveFrom(h)) { const old = N.calls.get(h); if (old) { N.calls.delete(h); try { old.close(); } catch (e) { } } callPeer(h); } return; }
      // 名簿：自分より前からいるゲストには、こちらから通話をかける
      if (m.t === "state" && m.roster) {
        if (!N.calls.has(idOf(N.room))) callPeer(idOf(N.room));
        const me = m.roster.findIndex(x => x.peer === N.peer.id);
        const ids = [idOf(N.room)];
        m.roster.forEach((x, k) => { if (k < me && x.peer && x.peer !== N.peer.id && x.role === "guest") { ids.push(x.peer); callPeer(x.peer); } });
        let added = false;
        for (const id of ids) if (!want.has(id)) { want.add(id); added = true; }
        for (const id of [...want]) if (!ids.includes(id)) { want.delete(id); tries.delete(id); }
        if (added) watchMedia(8000);
      }
      emit("msg", m, "host");
    });
    const lost = () => { if (conn !== N.hostConn || N.stopped) return; if (N.open) { N.open = false; emit("lost"); } setTimeout(dial, 1500); };
    conn.on("close", lost); conn.on("error", lost);
    setTimeout(() => { if (!N.open && conn === N.hostConn) { try { conn.close(); } catch (e) { } N.hostConn = null; dial(); } }, 7000);
  }
  N.hello = (seats, names) => { if (hello) { hello.seats = seats; if (names) hello.names = names; N.send(hello); } };
  // さそいを ことわる（「いまは むり」）：ホストの部屋に ちょっとだけ つないで 伝える
  N.decline = async names => {
    const opt = Object.assign({}, OPT, { config: { iceServers: STUN } });
    const p = makePeer(null, opt);
    const opened = await new Promise(res => { p.on("open", () => res(true)); p.on("error", () => res(false)); setTimeout(() => res(false), 8000); });
    let sent = false;
    if (opened) {
      const c = p.connect(idOf(N.room), { serialization: "json", reliable: true });
      sent = await new Promise(res => { c.on("open", () => { try { c.send({ t: "decline", pid: PEOPLE.pid, names }); res(true); } catch (e) { res(false); } }); c.on("error", () => res(false)); setTimeout(() => res(false), 8000); });
    }
    setTimeout(() => { try { p.destroy(); } catch (e) { } }, 1500);
    return sent;
  };
  N.send = m => { if (N.hostConn && N.open) try { N.hostConn.send(m); } catch (e) { } };

  // 生きているかの合図（12秒 便りがなければ 切れたとみなす）
  setInterval(() => {
    if (N.role === "host") {
      N.broadcast({ t: "ping" });
      for (const [id, c] of N.conns) if (Date.now() - (N.heard.get(id) || 0) > 12000) { N.conns.delete(id); try { c.close(); } catch (e) { } emit("left", id); }
    } else if (N.role === "guest" && N.open) {
      N.send({ t: "ping" });
      if (Date.now() - (N.heard.get("host") || 0) > 12000) { const c = N.hostConn; N.open = false; emit("lost"); try { c.close(); } catch (e) { } setTimeout(dial, 1000); }
    }
  }, 4000);

  // 長く（3分 以上）裏に いて もどったとき（リバーシ 2026-12-08）：カメラ・マイクを 取りなおし、映像を たしかめなおす。
  // 紹介役（PeerJS）との 線が 切れていたら つなぎなおす
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    const away = hiddenAt ? Date.now() - hiddenAt : 0; hiddenAt = 0;
    if (away < 3 * 60 * 1000 || !N.role) return;
    refreshMedia(true).catch(() => { });
    try { if (N.peer && !N.peer.destroyed && N.peer.disconnected) N.peer.reconnect(); } catch (e) { }
    if (N.role === "guest" && N.open) { tries.clear(); watchMedia(2500); }
  });

  N.host = host; N.guest = guest;
  // アプリの中（http://127.0.0.1…）から送るリンクは 公開中の Web 版を さす
  const PUBLIC = window.RVNative ? "https://amane1234567jp-crypto.github.io/sanbasi/" : location.origin + location.pathname;
  const relayQ = new URLSearchParams(location.search).get("relay");   // 手元の確認用の にせ中継も 引きつぐ
  N.inviteURL = () => PUBLIC + "?r=" + N.room + (ps ? "&ps=" + ps : "") + (relayQ ? "&relay=" + relayQ : "") + "&openExternalBrowser=1";
  return N;
})();
