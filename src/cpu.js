/* ---------- コンピューター（2027-01-02 あまねさん「コンピュータ対戦までを入れて」「ひとり＋コンピューター2台」） ----------
   リバーシ（2026-12-31）と同じく 8段階。勝つと次のレベルがひらく。
   CPU.move(盤の局面, 色, レベル, 乱数) → マス番号。局面は SB.replay の返り値（b・castle・turn）。
   Lv1 少なく返す手（85%）／Lv2 でたらめ／Lv3 たくさん返す（35% でたらめ）／Lv4 たくさん返す／Lv5 たくさん返す＋外周を好む
   Lv6 つぎの人の手まで読む（石の数だけ）／Lv7 同じく 石の数・置ける数・外周で／Lv8 Lv7＋終盤 10マスは 読みきる
   （3人だと 深く読んでも「2人とも 自分を ねらう」前提が 外れて 強くならない。2027-01-02 の 試しで 確かめた）（自分以外の2人が 自分に いちばん つらい手を打つと考える。2〜5手、alpha-beta）
   3人なので「相手2人の合計」ではなく「いちばん多い相手との差」を見る（1人だけ勝たせると負ける）。 */
const CPU = (() => {
  const N = SB.CELLS.length, EMPTY = SB.EMPTY, WILD = SB.WILD;
  const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  const STEP = SB.CELLS.map(c => DIRS.map(([dq, dr]) => SB.idx(c.q + dq, c.r + dr)));
  const EDGE = SB.CELLS.map((c, i) => STEP[i].some(x => x < 0));   // 外周のマス（返されにくい）
  function flips(b, p, i) {
    if (b[i] !== EMPTY) return null;
    let out = null;
    for (let d = 0; d < 6; d++) {
      let x = STEP[i][d], n = 0;
      while (x >= 0 && b[x] !== EMPTY && b[x] !== p && b[x] !== WILD) { n++; x = STEP[x][d]; }
      if (n && x >= 0 && (b[x] === p || b[x] === WILD)) {
        out = out || [];
        let y = STEP[i][d]; for (let k = 0; k < n; k++) { out.push(y); y = STEP[y][d]; }
      }
    }
    return out;
  }
  function moves(b, p) {
    const out = [];
    for (let i = 0; i < N; i++) { const f = flips(b, p, i); if (f) out.push([i, f]); }
    return out;
  }
  function apply(b, p, i, f) { const nb = b.slice(); nb[i] = p; for (const x of f) nb[x] = p; return nb; }
  const count = b => { const c = [0, 0, 0]; for (const v of b) if (v >= 0 && v < 3) c[v]++; return c; };
  // 次に打つ人（置けない人は とばす。だれも置けなければ -1）
  function nextTurn(b, p) { for (let k = 1; k <= 3; k++) { const c = (p + k) % 3; if (moves(b, c).length) return c; } return -1; }
  // 色 me から見た 局面の よさ
  function evalB(b, me, over, plain) {
    const c = count(b), opp = Math.max(c[(me + 1) % 3], c[(me + 2) % 3]);
    if (over) return (c[me] > opp ? 10000 : c[me] === opp ? 0 : -10000) + (c[me] - opp) * 10;
    if (plain) return c[me] - opp;
    let edge = 0; for (let i = 0; i < N; i++) if (EDGE[i] && b[i] >= 0 && b[i] < 3) edge += b[i] === me ? 1 : -0.5;
    const mob = moves(b, me).length;
    return (c[me] - opp) * 1.0 + mob * 0.6 + edge * 0.8;
  }
  // 先読み：手番 turn。me なら いちばん よい手、ほかの人なら me に いちばん つらい手
  function search(b, turn, me, depth, a, z, plain) {
    if (turn < 0) return evalB(b, me, true);
    if (depth === 0) return evalB(b, me, false, plain);
    const L = moves(b, turn);
    // よさそうな順に（返す数の多い順）。枝刈りが よく効く
    L.sort((x, y) => y[1].length - x[1].length);
    if (turn === me) {
      let best = -Infinity;
      for (const [i, f] of L) { const nb = apply(b, turn, i, f); const v = search(nb, nextTurn(nb, turn), me, depth - 1, a, z, plain); if (v > best) best = v; if (best > a) a = best; if (a >= z) break; }
      return best;
    }
    let best = Infinity;
    for (const [i, f] of L) { const nb = apply(b, turn, i, f); const v = search(nb, nextTurn(nb, turn), me, depth - 1, a, z, plain); if (v < best) best = v; if (best < z) z = best; if (a >= z) break; }
    return best;
  }
  function move(s, p, lv, rnd) {
    rnd = rnd || Math.random;
    const b = s.b, L = moves(b, p);
    if (!L.length) return -1;
    if (L.length === 1) return L[0][0];
    const pick = a => a[Math.floor(rnd() * a.length)];
    if (lv <= 1) {
      if (rnd() < 0.85) { const m = Math.min(...L.map(x => x[1].length)); return pick(L.filter(x => x[1].length === m))[0]; }
      return pick(L)[0];
    }
    if (lv === 2) return pick(L)[0];
    const most = () => { const m = Math.max(...L.map(x => x[1].length)); return pick(L.filter(x => x[1].length === m))[0]; };
    if (lv === 3) return rnd() < 0.35 ? pick(L)[0] : most();
    if (lv === 4) return most();
    const score = [];
    if (lv === 5) {
      for (const [i, f] of L) score.push([i, f.length + (EDGE[i] ? 2 : 0) + rnd() * 0.5]);
    } else {
      const empty = b.filter(v => v === EMPTY).length;
      let depth = 2;
      if (lv === 8 && empty <= 10) depth = empty;   // 終盤は 読みきる
      for (const [i, f] of L) { const nb = apply(b, p, i, f); score.push([i, search(nb, nextTurn(nb, p), p, depth - 1, -Infinity, Infinity, lv === 6) + rnd() * 0.01]); }
    }
    score.sort((x, y) => y[1] - x[1]);
    return score[0][0];
  }
  return { move, LEVELS: 8 };
})();
if (typeof module !== "undefined") module.exports = CPU;
