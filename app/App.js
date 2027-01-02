/* サンバーシ アプリ版の「殻」（Expo）。テレビ電話リバーシ（kotoba-tane/reversi/app）の殻を写したもの。
   ゲーム本体は Web 版とおなじ 1枚の HTML（assets/web.zip）。起動時に端末の中に展開し、
   端末の中だけの小さなサーバー（http://127.0.0.1:ポート）で配って WebView に表示する。
   ファイル直読み（file://）にしないのは、カメラ・マイク・fetch・crypto が「安全な文脈」でしか使えないため。
   殻がやること：カメラ・マイクの許可、通知（よびだし）の受けとり、共有（LINE）、画面を消さない、音の種類（マナーモードでも鳴る）。
   Web ↔ 殻：Web → postMessage(JSON)、殻 → window.RV.native(JSON) */
import React, { useEffect, useRef, useState, useCallback } from "react";
import { View, Text, Platform, Share, PermissionsAndroid, Linking, AppState, StyleSheet } from "react-native";
import { WebView } from "react-native-webview";
import { StatusBar } from "expo-status-bar";
import { useKeepAwake } from "expo-keep-awake";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as FS from "expo-file-system/legacy";
import { Asset } from "expo-asset";
import * as Notifications from "expo-notifications";
import { setAudioModeAsync } from "expo-audio";
import { unzip } from "react-native-zip-archive";
import Server from "@dr.pogodin/react-native-static-server";
import SbCall from "./modules/sb-call";   // iPhone の 電話のような 着信（2027-01-02）。Android・古いビルドでは null
const { storeScript } = require("./storeBridge");

const WEB_ZIP = require("./assets/web.zip");
const WEB_VER = require("./assets/web-version.json");
const PUSH_READY = !!(Constants.expoConfig && Constants.expoConfig.extra && Constants.expoConfig.extra.pushReady);
const APP_VER = (Constants.expoConfig && Constants.expoConfig.version) || "0";

// 前面でも通知を出す（対局中に よばれたとき）
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

const strip = u => u.replace(/^file:\/\//, "");

// 端末の中のサーバーの番号（ポート）は固定する。番号が変わると WebView の保存場所が変わり、
// 名前や「とうろくした ひと」が毎回消える（1.0.3 までの不具合）。ふさがっていたときだけ 空いている番号で。
const PORT = 47913;
// WebView の localStorage の控え（storeBridge.js）
const STORE_FILE = FS.documentDirectory + "webstore.json";
async function readStore() { try { const o = JSON.parse(await FS.readAsStringAsync(STORE_FILE)); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } }
async function writeStore(o) { try { await FS.writeAsStringAsync(STORE_FILE + ".tmp", JSON.stringify(o)); await FS.moveAsync({ from: STORE_FILE + ".tmp", to: STORE_FILE }); } catch (e) { try { await FS.writeAsStringAsync(STORE_FILE, JSON.stringify(o)); } catch (e2) { } } }

// ゲーム本体を端末の中に展開（アプリの版か中身の版が変わったときだけ やりなおす）
// ゲームは 版ごとに べつの フォルダ（web/<版>/）に 展開して、その パスで ひらく（2026-11-21）。
// サーバーの番号を固定（1.0.4）してから、WebView が 前の版の index.html を キャッシュから 出してしまい、
// 更新しても 古いゲームのままに なることがあった。パスが変われば キャッシュは使われない。
// 保存場所（オリジン＝ http://127.0.0.1:番号）は 変わらないので、名前や とうろくした ひと は そのまま。
const WEB_WANT = APP_VER + "|" + WEB_VER.ver + "|" + WEB_VER.at;
const WEB_SUB = "v" + (APP_VER + "-" + WEB_VER.at).replace(/[^0-9A-Za-z]/g, "");
async function ensureWeb() {
  const dir = FS.documentDirectory + "web/";
  const stamp = dir + ".ver";
  try { const cur = await FS.readAsStringAsync(stamp); if (cur === WEB_WANT) return dir; } catch (e) { /* まだない */ }
  try { await FS.deleteAsync(dir, { idempotent: true }); } catch (e) { }
  await FS.makeDirectoryAsync(dir + WEB_SUB + "/", { intermediates: true });
  const asset = Asset.fromModule(WEB_ZIP);
  await asset.downloadAsync();
  await unzip(strip(asset.localUri || asset.uri), strip(dir + WEB_SUB + "/"));
  await FS.writeAsStringAsync(stamp, WEB_WANT);
  return dir;
}

export default function App() {
  useKeepAwake();
  const web = useRef(null);
  const server = useRef(null);
  const [origin, setOrigin] = useState(null);
  const [query, setQuery] = useState("");
  const [err, setErr] = useState("");
  const [key, setKey] = useState(0);
  const snap = useRef({});
  // 中の サーバー（127.0.0.1）の 見はり（リバーシ 2026-12-04：電話の 着信の あとや しばらく 裏に いたあと、
  // iPhone が サーバーの 受け口を 止めて「Error loading page（-1004）」に なる）。もどったら たしかめ、止まっていたら 同じ番号で 起こしなおす
  const dirRef = useRef(""), originRef = useRef(""), restarting = useRef(null), retry = useRef(0);
  const serverOk = async () => {
    const o = originRef.current; if (!o) return true;
    try {
      const c = new AbortController(), t = setTimeout(() => c.abort(), 1500);
      const r = await fetch(o + "/" + WEB_SUB + "/index.html", { method: "HEAD", cache: "no-store", signal: c.signal });
      clearTimeout(t); return r.ok;
    } catch (e) { return false; }
  };
  const ensureServer = async force => {
    if (!originRef.current || !dirRef.current) return;
    if (!force && await serverOk()) return;
    if (restarting.current) return restarting.current;
    restarting.current = (async () => {
      try { server.current && await server.current.stop(); } catch (e) { }
      const port = +((originRef.current.match(/:(\d+)$/) || [])[1]) || PORT;   // 番号が かわると 記録（localStorage）が 別に なるので 同じ 番号で
      for (let i = 0; i < 4; i++) {
        try { const s2 = new Server({ fileDir: strip(dirRef.current), hostname: "127.0.0.1", port, stopInBackground: false }); await s2.start(); server.current = s2; return; }
        catch (e) { await new Promise(r => setTimeout(r, 400 + 300 * i)); }
      }
    })();
    try { await restarting.current; } finally { restarting.current = null; }
  };
  useEffect(() => {
    const a = AppState.addEventListener("change", st => { if (st === "active") ensureServer().catch(() => { }); });
    return () => a.remove();
  }, []);

  // 起動：音の種類 → 展開 → サーバー
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // マナーモードでも鳴らす。マイクを使う設定（PlayAndRecord）は ここでは入れない＝通話のときに WebView が自分で切り替える
        await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false, interruptionMode: "mixWithOthers", shouldPlayInBackground: false, shouldRouteThroughEarpiece: false });
      } catch (e) { }
      try {
        if (Platform.OS === "android") {
          await Notifications.setNotificationChannelAsync("call", {
            name: "よびだし", importance: Notifications.AndroidImportance.MAX, sound: "default",
            vibrationPattern: [0, 400, 200, 400, 200, 400], lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC, bypassDnd: false,
          });
        }
      } catch (e) { }
      try {
        snap.current = await readStore();
        const dir = await ensureWeb();
        let s = new Server({ fileDir: strip(dir), hostname: "127.0.0.1", port: PORT, stopInBackground: false });
        let o;
        try { o = await s.start(); }
        catch (e) {
          try { s.stop(); } catch (e2) { }
          s = new Server({ fileDir: strip(dir), hostname: "127.0.0.1", port: 0, stopInBackground: false });
          o = await s.start();
        }
        server.current = s;
        dirRef.current = dir; originRef.current = o.replace(/\/$/, "");
        if (alive) setOrigin(originRef.current);
      } catch (e) { if (alive) setErr(String(e && e.message || e)); }
    })();
    return () => { alive = false; try { server.current && server.current.stop(); } catch (e) { } };
  }, []);

  // 通知をタップして開いたとき：その URL の ?以降 を持って ゲームを開きなおす
  const openFromNotification = useCallback(resp => {
    try {
      const d = resp && resp.notification && resp.notification.request.content.data;
      const url = d && d.url; if (!url) return;
      const q = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      if (d.at && Date.now() - d.at > 90000) return;   // 古い よびだしは ひらかない
      ensureServer().catch(() => { }).then(() => { setQuery(q); setKey(k => k + 1); });
    } catch (e) { }
  }, []);
  // 招待リンクから開いたとき（sanbasi://join?r=部屋&n=名前）：その部屋につなぐ
  const openFromLink = useCallback(url => {
    try {
      if (!url || !url.includes("?")) return;
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      // ?r=部屋（あそぶ。inv=1 は よびだし）か、?m=reg&fd=（とうろく）
      if (!q.get("r") && !(q.get("m") === "reg" && q.get("fd"))) return;
      const keep = new URLSearchParams();
      for (const k of ["r", "n", "inv", "fp", "m", "fd", "fn", "c"]) if (q.get(k)) keep.set(k, q.get(k));
      ensureServer().catch(() => { }).then(() => { setQuery("?" + keep.toString()); setKey(k => k + 1); });
    } catch (e) { }
  }, []);
  // 電話の 着信に 出た（CallKit）：その よびだしの URL で ゲームを 開きなおす
  const openFromAnswer = useCallback(async () => {
    try {
      const url = SbCall && SbCall.takeAnswer ? SbCall.takeAnswer() : "";
      if (!url) return;
      const q = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      await ensureServer().catch(() => { });   // 着信で 起きた ときは サーバーが 止まって いることが ある
      setQuery(q); setKey(k => k + 1);
    } catch (e) { }
  }, []);
  useEffect(() => {
    openFromAnswer();
    const a = AppState.addEventListener("change", st => { if (st === "active") openFromAnswer(); });
    let e1 = null, e2 = null;
    try {
      if (SbCall && SbCall.addListener) {
        e1 = SbCall.addListener("onAnswer", () => setTimeout(openFromAnswer, 300));
        e2 = SbCall.addListener("onToken", ev => send({ t: "voip", voip: (ev && ev.voip) || "" }));
      }
    } catch (e) { }
    return () => { a.remove(); try { e1 && e1.remove(); e2 && e2.remove(); } catch (e) { } };
  }, [openFromAnswer]);
  useEffect(() => {
    Linking.getInitialURL().then(openFromLink).catch(() => { });
    const sub = Linking.addEventListener("url", e => openFromLink(e && e.url));
    return () => sub.remove();
  }, [openFromLink]);
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(openFromNotification);
    Notifications.getLastNotificationResponseAsync().then(r => { if (r) openFromNotification(r); }).catch(() => { });
    return () => sub.remove();
  }, [openFromNotification]);

  const send = m => { try { web.current && web.current.injectJavaScript(`window.RV && window.RV.native(${JSON.stringify(m)}); true;`); } catch (e) { } };

  async function getPushToken(askIfNeeded) {
    if (!PUSH_READY || !Device.isDevice) return null;
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted" && askIfNeeded) status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== "granted") { send({ t: "denied" }); return null; }
    const projectId = Constants.easConfig && Constants.easConfig.projectId || (Constants.expoConfig && Constants.expoConfig.extra && Constants.expoConfig.extra.eas && Constants.expoConfig.extra.eas.projectId);
    const tok = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : {});
    send({ t: "token", expo: tok.data });
    return tok.data;
  }

  async function askMedia() {
    if (Platform.OS === "android") {
      try { await PermissionsAndroid.requestMultiple([PermissionsAndroid.PERMISSIONS.CAMERA, PermissionsAndroid.PERMISSIONS.RECORD_AUDIO]); } catch (e) { }
    }
    send({ t: "media" });
  }

  const onMessage = async e => {
    let m = null; try { m = JSON.parse(e.nativeEvent.data); } catch (err) { return; }
    if (!m) return;
    if (m.t === "store") { if (m.data && typeof m.data === "object") { snap.current = m.data; await writeStore(m.data); } return; }
    // 共有画面：送ったか（sharedAction）・閉じただけか（dismissedAction）を ゲームへ返す。どのアプリか（activityType）は iPhone だけ
    if (m.t === "share") { let r = null; try { r = await Share.share({ message: m.text }); } catch (err) { } send({ t: "shared", ok: !!r && r.action === Share.sharedAction, act: (r && r.activityType) || "" }); }
    else if (m.t === "needPush") { try { await getPushToken(true); } catch (err) { send({ t: "denied" }); } }
    else if (m.t === "pushIfGranted") { try { await getPushToken(false); } catch (err) { } }
    else if (m.t === "needMedia") { await askMedia(); }
    else if (m.t === "voip") { let v = ""; try { v = SbCall ? SbCall.voipToken() : ""; } catch (err) { } send({ t: "voip", voip: v }); }
    else if (m.t === "cred") { try { SbCall && SbCall.setCred(String(m.id || ""), String(m.secret || ""), String(m.api || "")); } catch (err) { } }
    else if (m.t === "endCall") { try { SbCall && SbCall.endCall(); } catch (err) { } }
    else if (m.t === "appSettings") { try { await Linking.openSettings(); } catch (err) { } }
    else if (m.t === "open") { try { await Linking.openURL(m.url); } catch (err) { } }
  };

  const boot = `window.RVNative = ${JSON.stringify({ platform: Platform.OS, version: APP_VER, push: PUSH_READY, phone: !!SbCall })};` + storeScript(snap.current) + " true;";

  if (err) return <View style={st.center}><Text style={st.msg}>ゲームを よみこめませんでした。{"\n"}アプリを いちど とじて、もう一度ひらいてください。{"\n\n"}{err}</Text></View>;
  if (!origin) return <View style={st.center}><Text style={st.msg}>じゅんびちゅう…</Text></View>;
  return (
    <View style={st.root}>
      <StatusBar style="dark" hidden />
      <WebView
        key={key}
        ref={web}
        source={{ uri: origin + "/" + WEB_SUB + "/index.html" + query }}
        style={st.web}
        originWhitelist={["*"]}
        injectedJavaScriptBeforeContentLoaded={boot}
        onMessage={onMessage}
        onLoad={() => { retry.current = 0; }}
        onError={() => {
          // ページが 読めなかった（中の サーバーが 止まっていた など）：サーバーを 起こしなおして 読みなおす（3回まで）
          if (retry.current >= 3) return;
          retry.current++;
          ensureServer(true).catch(() => { }).then(() => setTimeout(() => setKey(k => k + 1), 300));
        }}
        renderError={() => <View style={st.center}><Text style={st.msg}>じゅんびちゅう…</Text></View>}
        // 裏に いる間に 画面の 部品（WebView）が 落とされたら 読みなおす
        onContentProcessDidTerminate={() => { ensureServer().catch(() => { }).then(() => setKey(k => k + 1)); }}
        onRenderProcessGone={() => { ensureServer().catch(() => { }).then(() => setKey(k => k + 1)); return true; }}
        javaScriptEnabled domStorageEnabled
        allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        allowsBackForwardNavigationGestures={false}
        bounces={false} overScrollMode="never"
        setSupportMultipleWindows={false}
        allowsFullscreenVideo={false}
        textZoom={100}
        applicationNameForUserAgent={"Sanbasi/" + APP_VER}
        onShouldStartLoadWithRequest={req => {
          // ゲーム以外のリンク（ライセンスなど）は 外のブラウザで
          if (req.url.startsWith(origin) || req.url.startsWith("about:")) return true;
          Linking.openURL(req.url).catch(() => { }); return false;
        }}
      />
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F7F1E6" },
  web: { flex: 1, backgroundColor: "#F7F1E6" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#F7F1E6", padding: 24 },
  msg: { fontSize: 18, color: "#2B2A33", textAlign: "center", lineHeight: 28 },
});
