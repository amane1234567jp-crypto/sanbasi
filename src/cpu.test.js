// 強さの順と 1手の時間（node src/cpu.test.js [局数]）
global.SB_R = 6; global.SB_CW = false;
global.SB = require("./rules.js");
const CPU = require("./cpu.js");
const G = +process.argv[2] || 30;
let maxMs = [0,0,0,0,0,0,0,0,0];
function game(lvs, first) {
  const h = []; let s = SB.replay(h, first);
  while (!s.over) { const p = s.turn, t = Date.now(); const i = CPU.move(s, p, lvs[p]); maxMs[lvs[p]] = Math.max(maxMs[lvs[p]], Date.now() - t); h.push(i); s = SB.replay(h, first); }
  return SB.winners(SB.counts(s));
}
for (let lv = 1; lv < 8; lv++) {
  let w = 0, n = 0;
  for (let g = 0; g < G; g++) {
    const seat = g % 3, lvs = [lv, lv, lv]; lvs[seat] = lv + 1;
    const ws = game(lvs, (g * 7) % 3); if (ws.includes(seat)) w += 1 / ws.length; n++;
  }
  console.log(`Lv${lv + 1} 対 Lv${lv}×2：勝ち ${(100 * w / n).toFixed(0)}%（五分なら33%）`);
}
console.log("1手の最大ms", maxMs.slice(1).map((x, i) => `Lv${i + 1}:${x}`).join(" "));
