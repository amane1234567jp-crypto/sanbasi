"""映像の 見はり（2027-01-02、リバーシ 2026-12-08〜10 から）：対局中に 映像の線が 切れても かけなおして もどるか。
   3台（全員ひとり）。①あとのゲストが 自分から 線を 切る ②ホストが ゲストとの 線を 切る ③ NotAllowedError の 案内（アプリの ふり）"""
import asyncio
from playwright.async_api import async_playwright
import types
r = types.SimpleNamespace()
r.BASE = "http://127.0.0.1:8000/index.html?ps=127.0.0.1:9000"
r.ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"]
async def _names(p, n, base):
    for k in range(n): await p.fill(f"#nm{k}", f"{base}{k+1}")
    await p.click("#nmOk")
async def _page(b, errs, tag):
    c = await b.new_context(viewport={"width": 390, "height": 844}, permissions=["camera", "microphone"])
    p = await c.new_page(); p.on("pageerror", lambda e: errs.append(f"{tag}: {e}")); return p
r.names = _names; r.page = _page
PLAY = "[...document.querySelectorAll('.tile:not(.self) video')].map(v=>v.videoWidth>0&&!v.paused)"
async def main():
    ok = True
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=r.ARGS); errs = []
        host = await r.page(b, errs, "host"); await host.goto(r.BASE); await host.click("#goFar")
        await host.click("#p1"); await r.names(host, 1, "ホスト"); await host.wait_for_selector("#goOther"); await host.evaluate("SANBASI.linkHost()")
        await host.wait_for_function("NET.room && NET.peer && NET.peer.open", timeout=20000)
        url = await host.evaluate("NET.inviteURL()")
        gs = []
        for k in range(2):
            g = await r.page(b, errs, f"g{k}"); await g.goto(url); await g.click("#p1"); await r.names(g, 1, f"ゲスト{k}の"); gs.append(g)
            await g.wait_for_function("NET.open", timeout=30000)
        allp = [host] + gs
        for p in allp: await p.wait_for_function("SANBASI.started", timeout=30000)
        await host.wait_for_timeout(4000)
        print("はじめ:", [await p.evaluate(PLAY) for p in allp])
        # ① あとのゲストが 線を ぜんぶ 切る
        await gs[1].evaluate("[...NET.calls.values()].forEach(c=>c.close())")
        await host.wait_for_timeout(1500)
        print("切った直後 g1:", await gs[1].evaluate(PLAY))
        await host.wait_for_timeout(12000)
        a = [await p.evaluate(PLAY) for p in allp]; print("① 12秒後:", a)
        ok &= all(all(x) and len(x) == 2 for x in a)
        # ② ホストが g0 との 線を 切る
        g0id = await gs[0].evaluate("NET.peer.id")
        await host.evaluate(f"NET.calls.get('{g0id}').close()")
        await host.wait_for_timeout(14000)
        a = [await p.evaluate(PLAY) for p in allp]; print("② 14秒後:", a)
        ok &= all(all(x) and len(x) == 2 for x in a)
        print("エラー:", errs)
        ok &= not errs
        # ③ アプリの ふりで、カメラ・マイクを ことわられた とき
        c = await b.new_context(viewport={"width": 390, "height": 844})
        p = await c.new_page()
        await p.add_init_script("window.RVNative={platform:'ios',version:'1.0.1',push:false};window.ReactNativeWebView={postMessage:m=>{(window.__posted=window.__posted||[]).push(m)}};navigator.mediaDevices.getUserMedia=async()=>{const e=new Error('x');e.name='NotAllowedError';throw e}")
        await p.goto(url); await p.click("#p1"); await r.names(p, 1, "ことわり")
        await p.wait_for_function("document.getElementById('permOpen')", timeout=20000)
        t = await p.evaluate("document.getElementById('note').innerText")
        print("③ 案内:", t.replace("\n", " / ")[:120])
        await p.click("#permOpen")
        posted = await p.evaluate("window.__posted||[]")
        print("③ 殻へ:", [m for m in posted if "appSettings" in m])
        ok &= any("appSettings" in m for m in posted)
        print("ALL OK" if ok else "NG")
asyncio.run(main())
