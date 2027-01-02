"""コンピューターと あそぶ（2027-01-02）：入口・レベル選択・CPU が 打つ・勝ったら 次の レベルが ひらく"""
import asyncio
from playwright.async_api import async_playwright
BASE = "http://127.0.0.1:8000/play.html"
async def main():
    ok = True; errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(); p = await b.new_page(viewport={"width": 390, "height": 844})
        p.on("pageerror", lambda e: errs.append(str(e)))
        await p.goto(BASE); await p.wait_for_selector("#goCpu")
        print("入口:", (await p.inner_text("#goCpu")).replace("\n"," "))
        await p.click("#goCpu"); await p.wait_for_selector(".lv")
        lv = await p.evaluate("[...document.querySelectorAll('.lv')].map(b=>b.disabled)")
        print("ひらいている:", [not x for x in lv]); ok &= lv == [False] + [True] * 7
        await p.screenshot(path="shots/cpu-pick.png")
        await p.click(".lv[data-lv='1']")
        # 人（くろ）の 番なら 打つ。CPU は 自分で 打つ
        for _ in range(2000):
            st = await p.evaluate("({t:SANBASI.state.turn,over:SANBASI.state.over,busy:SANBASI.busy,n:SANBASI.hist.length})")
            if st["over"]: break
            if st["t"] == 0 and not st["busy"]:
                await p.evaluate("(()=>{const s=SANBASI.state;const L=SB.legal(s,0);let b=L[0],m=-1;for(const i of L){const f=SB.flipsFor(s,0,i).flat().length;if(f>m){m=f;b=i}}SANBASI.play(b)})()")
            await p.wait_for_timeout(300)
        await p.wait_for_selector("#sheet.show", timeout=20000)
        await p.screenshot(path="shots/cpu-result.png")
        card = await p.inner_text("#card"); print("結果:", card.replace("\n", " / ")[:160])
        cfg = await p.evaluate("JSON.parse(localStorage.getItem('sanbasi-cfg')).cpu")
        print("記録:", cfg)
        won = "あなたの かち" in card
        ok &= (cfg["open"] == 2) == won
        if won:
            await p.click("#cNext"); await p.wait_for_timeout(500)
            print("つぎ:", await p.inner_text("#gameNo")); ok &= "レベル 2" in await p.inner_text("#gameNo")
        print("エラー:", errs); ok &= not errs
        print("ALL OK" if ok else "NG")
asyncio.run(main())
