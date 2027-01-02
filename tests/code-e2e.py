"""お誘いの番号（2027-01-02）：A が 番号を 出す → B が 番号で 登録 → A に B が 出る。まちがい・自分の番号・使いきり も"""
import asyncio
from playwright.async_api import async_playwright
Q = "?ps=127.0.0.1:9000&relay=http://127.0.0.1:9100"
BASE = "http://127.0.0.1:8000/play.html" + Q
async def newp(b):
    c = await b.new_context(viewport={"width": 390, "height": 844}); p = await c.new_page(); p.errs = []; p.on("pageerror", lambda e: p.errs.append(str(e))); return p
async def names(p, n, base):
    for k in range(n): await p.fill(f"#nm{k}", f"{base}{k+1}" if n > 1 else base)
    await p.click("#nmOk")
async def redeem(p, code):
    await p.fill("#codeIn", code); await p.click("#codeGo")
async def main():
    ok = True
    async with async_playwright() as pw:
        b = await pw.chromium.launch()
        A = await newp(b); await A.goto(BASE); await A.click("#goFar"); await A.click("#p1"); await names(A, 1, "ばあば")
        await A.click("#goOther"); await A.wait_for_selector("#sLine")
        code = await A.evaluate("PEOPLE.myCode"); msg = await A.input_value("#msgT")
        print("番号:", code, "／文面に番号:", code in msg, "／リンクに c:", ("c=" + code) in await A.evaluate("PEOPLE.regURL()"))
        ok &= len(code) == 6 and code in msg
        await A.screenshot(path="shots/code-send.png")
        # 自分の番号
        await A.click("#sBack"); await A.click("#goCode2"); await redeem(A, code); await A.wait_for_timeout(800)
        t = await A.inner_text("#codeErr"); print("自分の番号:", t); ok &= "ご自分" in t
        B = await newp(b); await B.goto(BASE); await B.wait_for_selector("#goCode")
        await B.click("#goCode"); await B.click("#p2"); await names(B, 2, "まご"); await redeem(B, "000000"); await B.wait_for_timeout(800)
        t = await B.inner_text("#codeErr"); print("まちがい:", t[:20]); ok &= "見つかりません" in t
        await redeem(B, code)
        await B.wait_for_function("document.querySelector('#ov').textContent.includes('登録しました')", timeout=15000)
        print("B:", (await B.inner_text("#ov")).replace("\n", " ")[:40], await B.evaluate("PEOPLE.list().map(x=>x.names.join('・'))"))
        await B.screenshot(path="shots/code-done.png")
        got = await A.evaluate("PEOPLE.pending()"); print("A に 届いた:", got); ok &= got == ["まご1・まご2"]
        # 4人まで
        for k in range(4):
            C = await newp(b); await C.goto(BASE); await C.click("#goCode"); await C.click("#p1"); await names(C, 1, f"いとこ{k}"); await redeem(C, code)
            await C.wait_for_function("document.querySelector('#ov').textContent.includes('登録しました') || document.querySelector('#codeErr')?.textContent", timeout=15000)
        t = await C.inner_text("#ov"); print("5人目:", t.replace("\n", " ")[:50]); ok &= "使いきって" in t
        errs = A.errs + B.errs; print("エラー:", errs); ok &= not errs
        print("ALL OK" if ok else "NG")
asyncio.run(main())
