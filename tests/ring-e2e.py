"""電話のような 着信（2027-01-02）の ゲーム側：相手に voip が あると「電話で よびだし中…」、着信で ことわると「いまは むり」、
   やめると 着信が 止まる（ringcheck が false）。殻の 着信は にせ中継の op を 直接 送って まねる"""
import asyncio, json, urllib.request
from playwright.async_api import async_playwright
Q = "?ps=127.0.0.1:9000&relay=http://127.0.0.1:9100"
BASE = "http://127.0.0.1:8000/play.html" + Q
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"]
def relay(b):
    r = urllib.request.Request("http://127.0.0.1:9100/", data=json.dumps(b).encode(), headers={"content-type": "application/json"}); return json.load(urllib.request.urlopen(r))
async def newp(b):
    c = await b.new_context(viewport={"width": 390, "height": 844}, permissions=["camera", "microphone"]); p = await c.new_page(); p.errs = []; p.on("pageerror", lambda e: p.errs.append(str(e))); return p
async def names(p, n, base):
    for k in range(n): await p.fill(f"#nm{k}", f"{base}{k+1}" if n > 1 else base)
    await p.click("#nmOk")
async def main():
    ok = True
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=ARGS)
        A = await newp(b); await A.goto(BASE); await A.click("#goFar"); await A.click("#p1"); await names(A, 1, "ばあば")
        await A.click("#goOther"); await A.wait_for_selector("#sLine"); reg = await A.evaluate("PEOPLE.regURL()")
        # B・C：登録して、B は iPhone（voip あり）の ふり
        devs = []
        for nm in ["まご", "いとこ"]:
            p = await newp(b); await p.goto(reg); await p.click("#p1"); await names(p, 1, nm)
            await p.wait_for_function("document.querySelector('#ov').textContent.includes('登録しました')", timeout=15000); devs.append(p)
        B, C = devs
        bid, bsec = await B.evaluate("[CFG.pid, CFG.psec]")
        relay({"op": "reg", "id": bid, "secret": bsec, "names": ["まご"], "voip": "ab" * 32})
        await A.evaluate("PEOPLE.pending()"); await A.click("#sBack"); await A.wait_for_timeout(500)
        for p in devs:
            pid = await p.evaluate("PEOPLE.pid"); await A.click(f".person[data-pid='{pid}']")
        await A.click("#goPlay"); await A.wait_for_function("NET.peer && NET.peer.open", timeout=20000); await A.wait_for_timeout(2000)
        lob = await A.inner_text("#ov"); print("よんだ直後:", lob.replace("\n", " ")[:120]); ok &= "電話で よびだし中" in lob
        aid = await A.evaluate("PEOPLE.pid")
        print("鳴っているか:", relay({"op": "ringcheck", "id": bid, "secret": bsec, "from": aid}))
        relay({"op": "decline", "id": bid, "secret": bsec, "to": aid})
        await A.wait_for_timeout(6500)
        lob = await A.inner_text("#ov"); print("ことわった あと:", lob.replace("\n", " ")[:120]); ok &= "いまは むり" in lob
        await A.screenshot(path="shots/ring-decline.png")
        # もう一度 よんで、A が やめたら 着信が 止まる
        relay({"op": "reg", "id": bid, "secret": bsec, "names": ["まご"]})
        r0 = relay({"op": "call", "id": aid, "secret": await A.evaluate("CFG.psec"), "to": bid, "body": "x", "url": "u"})
        print("2回目:", r0, relay({"op": "ringcheck", "id": bid, "secret": bsec, "from": aid}))
        await A.evaluate("PEOPLE.unwait()"); await A.wait_for_timeout(500)
        rc = relay({"op": "ringcheck", "id": bid, "secret": bsec, "from": aid}); print("やめた あと:", rc); ok &= rc.get("live") is False
        errs = A.errs + B.errs; print("エラー:", errs); ok &= not errs
        print("ALL OK" if ok else "NG")
asyncio.run(main())
