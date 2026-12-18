// Backtest the projection model on gameweeks that have already been played.
// For each target GW it rebuilds what the FPL API looked like just before that deadline
// (season totals and the last 4 GWs from event/{gw}/live only), runs the engine, and
// compares the predicted points with what really happened. Nothing from the target GW leaks in.
//
// Usage: node scripts/backtest.js <dir> [fromGw] [toGw]
//   <dir> holds boot.json (current bootstrap-static), fixtures.json and live1.json … liveN.json
//   (fetch them through /api/fpl?path=bootstrap-static/, fixtures/, event/N/live/).
const fs = require('fs'), path = require('path');
require(path.join(__dirname, '..', 'engine.js'));
const E = globalThis.Engine;
const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/backtest.js <dir> [fromGw] [toGw]'); process.exit(1); }
const J = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const boot = J('boot.json'), fixtures = J('fixtures.json');
const live = {};
for (let g = 1; g <= 38; g++) { const f = path.join(dir, `live${g}.json`); if (fs.existsSync(f)) live[g] = J(`live${g}.json`); }
const lastGw = Math.max(...Object.keys(live).map(Number));
const from = +process.argv[3] || 5, to = +process.argv[4] || lastGw;

const SUM = ['bps', 'penalties_missed', 'own_goals', 'penalties_saved', 'minutes', 'starts', 'goals_scored', 'assists', 'clean_sheets', 'goals_conceded', 'saves', 'bonus', 'yellow_cards', 'red_cards', 'defensive_contribution', 'total_points'];
const FLT = ['expected_goals', 'expected_assists', 'expected_goal_involvements', 'expected_goals_conceded'];

/* bootstrap-static as it would have looked right before GW g's deadline */
function snapshot(g) {
  const tot = {}, recentPts = {};
  for (let k = 1; k < g; k++) for (const el of (live[k] && live[k].elements) || []) {
    const s = el.stats, t = tot[el.id] = tot[el.id] || {};
    for (const f of SUM) t[f] = (t[f] || 0) + (+s[f] || 0);
    for (const f of FLT) t[f] = (t[f] || 0) + (+s[f] || 0);
    if (k >= g - 4) recentPts[el.id] = (recentPts[el.id] || 0) + (+s.total_points || 0);
  }
  const elements = boot.elements.map(e => {
    const t = tot[e.id] || {}, m = t.minutes || 0, p90 = v => m ? (v || 0) * 90 / m : 0;
    const x = { ...e, status: 'a', chance_of_playing_next_round: null, news: '' };
    for (const f of SUM) x[f] = t[f] || 0;
    for (const f of FLT) x[f] = String(t[f] || 0);
    x.expected_goals_per_90 = p90(t.expected_goals); x.expected_assists_per_90 = p90(t.expected_assists);
    x.expected_goal_involvements_per_90 = p90(t.expected_goal_involvements); x.expected_goals_conceded_per_90 = p90(t.expected_goals_conceded);
    x.defensive_contribution_per_90 = p90(t.defensive_contribution); x.saves_per_90 = p90(t.saves); x.clean_sheets_per_90 = p90(t.clean_sheets);
    x.points_per_game = String(t.starts || m ? (t.total_points || 0) / Math.max(1, countApps(e.id, g)) : 0);
    x.form = String((recentPts[e.id] || 0) / Math.min(4, g - 1));
    return x;
  });
  const events = boot.events.map(ev => ({ ...ev, is_next: ev.id === g, is_current: ev.id === g - 1, finished: ev.id < g }));
  const fx = fixtures.map(f => f.event >= g ? { ...f, finished: false, finished_provisional: false, started: false } : f);
  return { boot: { ...boot, elements, events }, fixtures: fx };
}
function countApps(id, g) { let n = 0; for (let k = 1; k < g; k++) { const el = ((live[k] && live[k].elements) || []).find(x => x.id === id); if (el && el.stats.minutes > 0) n++; } return n; }

/* /api/recent payload for the 4 GWs before g */
function recentFeed(g) {
  const gws = []; for (let k = Math.max(1, g - 4); k < g; k++) gws.push(k);
  const p = {}, teamGames = {};
  for (const k of gws) {
    const tg = teamGames[k] = {};
    for (const f of fixtures) if (f.event === k && (f.finished || f.started)) { tg[f.team_h] = (tg[f.team_h] || 0) + 1; tg[f.team_a] = (tg[f.team_a] || 0) + 1; }
    for (const el of live[k].elements) { const s = el.stats; if (!s.minutes) continue; (p[el.id] = p[el.id] || {})[k] = [s.minutes, s.starts || 0, +s.expected_goals || 0, +s.expected_assists || 0, s.defensive_contribution || 0, s.bonus || 0, s.goals_scored || 0, s.assists || 0]; }
  }
  return { gws, teamGames, p };
}

const actual = (g, id) => { const el = ((live[g] && live[g].elements) || []).find(x => x.id === id); return el ? el.stats : null; };
const spearman = (a, b) => { const rk = v => { const o = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]); const r = new Array(v.length); o.forEach(([, i], k) => { r[i] = k; }); return r; }; const ra = rk(a), rb = rk(b), n = a.length, ma = (n - 1) / 2; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (ra[i] - ma) * (rb[i] - ma); va += (ra[i] - ma) ** 2; vb += (rb[i] - ma) ** 2; } return c / Math.sqrt(va * vb); };
const pearson = (a, b) => { const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return c / Math.sqrt(va * vb); };

const SNAP = {};
function evaluate(cfg, a = from, z = to) {
const rows = [], caps = [], tops = [];
for (let g = a; g <= z; g++) {
  const { boot: b, fixtures: f } = SNAP[g] = SNAP[g] || { ...snapshot(g), rf: recentFeed(g) };
  const src = n => { const fp = path.join(dir, `${n}${g}.json`); return process.env.NOSRC || !fs.existsSync(fp) ? null : J(`${n}${g}.json`); };
  const m = E.build(b, f, src('creators'), src('sites'), SNAP[g].rf, cfg);
  /* only players who were "in the game" before the deadline (had played, or start for a team) */
  const pool = m.players.filter(p => p.minutes > 0);
  for (const p of pool) {
    const a = actual(g, p.id), pts = a ? a.total_points : 0, mins = a ? a.minutes : 0;
    let n5 = 0, n5ok = true; for (let k = g; k < g + 5; k++) { if (!live[k]) { n5ok = false; break; } const s = actual(k, p.id); n5 += s ? s.total_points : 0; }
    rows.push({ p: process.env.FEAT ? p : undefined, g, id: p.id, name: p.name, pos: p.pos, xp: p.xp1, cap: p.capX, ai: p.aiRaw, nBuy: p.src.creatorsBuy.length, nPick: p.src.sitesPick.length, nWarn: p.src.creatorsAvoid.length + p.src.sitesAvoid.length, form: p.form, ppg: p.ppg, pts, mins, n5: n5ok ? n5 : null, startP: p.startP });
  }
  const gr = rows.filter(r => r.g === g);
  const capPick = gr.slice().sort((x, y) => y.cap - x.cap)[0], best = gr.slice().sort((x, y) => y.pts - x.pts)[0];
  const formCap = gr.slice().sort((x, y) => y.form - x.form)[0];
  caps.push({ g, model: capPick.name, modelPts: capPick.pts, form: formCap.name, formPts: formCap.pts, best: best.name, bestPts: best.pts });
  const top20 = gr.slice().sort((x, y) => y.xp - x.xp).slice(0, 20), top20f = gr.slice().sort((x, y) => y.form - x.form).slice(0, 20);
  tops.push({ g, model: top20.reduce((s, r) => s + r.pts, 0) / 20, form: top20f.reduce((s, r) => s + r.pts, 0) / 20 });
}
return { rows, caps, tops };
}
module.exports = { evaluate, pearson, spearman };
if (require.main !== module) return;
const { rows, caps, tops } = evaluate(process.env.CFG ? JSON.parse(process.env.CFG) : undefined);

const f2 = x => (Math.round(x * 100) / 100).toFixed(2);
const report = (label, rs) => {
  if (rs.length < 20) return;
  const mae = rs.reduce((s, r) => s + Math.abs(r.xp - r.pts), 0) / rs.length;
  const bias = rs.reduce((s, r) => s + (r.xp - r.pts), 0) / rs.length;
  console.log(`${label.padEnd(10)} n=${String(rs.length).padStart(5)}  MAE ${f2(mae)}  bias ${f2(bias)}  r(model) ${f2(pearson(rs.map(r => r.xp), rs.map(r => r.pts)))}  r(form) ${f2(pearson(rs.map(r => r.form), rs.map(r => r.pts)))}  r(ppg) ${f2(pearson(rs.map(r => r.ppg), rs.map(r => r.pts)))}  rank ${f2(spearman(rs.map(r => r.xp), rs.map(r => r.pts)))}`);
};
console.log(`\n== One-GW projection (xPts) vs real points, GW${from}-${to} ==`);
report('ALL', rows);
for (const pos of ['GK', 'DEF', 'MID', 'FWD']) report(pos, rows.filter(r => r.pos === pos));
report('played', rows.filter(r => r.mins > 0));

const r5 = rows.filter(r => r.n5 != null);
if (r5.length) {
  console.log(`\n== AI score (next 5 GWs, weighted) vs real points over those 5 GWs ==`);
  for (const pos of ['ALL', 'GK', 'DEF', 'MID', 'FWD']) { const rs = pos === 'ALL' ? r5 : r5.filter(r => r.pos === pos); if (rs.length > 20) console.log(`${pos.padEnd(10)} n=${String(rs.length).padStart(5)}  r(AI) ${f2(pearson(rs.map(r => r.ai), rs.map(r => r.n5)))}  r(form) ${f2(pearson(rs.map(r => r.form), rs.map(r => r.n5)))}  rank(AI) ${f2(spearman(rs.map(r => r.ai), rs.map(r => r.n5)))}`); }
}

console.log(`\n== Calibration: predicted vs real average, by predicted band ==`);
for (const [lo, hi] of [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 8], [8, 99]]) {
  const rs = rows.filter(r => r.xp >= lo && r.xp < hi); if (!rs.length) continue;
  console.log(`xP ${String(lo).padStart(2)}-${String(hi === 99 ? '+' : hi).padEnd(2)}  n=${String(rs.length).padStart(5)}  predicted ${f2(rs.reduce((s, r) => s + r.xp, 0) / rs.length)}  real ${f2(rs.reduce((s, r) => s + r.pts, 0) / rs.length)}  played ${Math.round(100 * rs.filter(r => r.mins > 0).length / rs.length)}%`);
}

console.log(`\n== Top 20 by projection: average real points (vs top 20 by form) ==`);
for (const t of tops) console.log(`GW${String(t.g).padStart(2)}  model ${f2(t.model)}  form ${f2(t.form)}`);
console.log(`avg   model ${f2(tops.reduce((s, t) => s + t.model, 0) / tops.length)}  form ${f2(tops.reduce((s, t) => s + t.form, 0) / tops.length)}`);

console.log(`\n== Captain: model's #1 vs best form player vs best possible ==`);
for (const c of caps) console.log(`GW${String(c.g).padStart(2)}  model ${c.model} ${c.modelPts}  ·  form ${c.form} ${c.formPts}  ·  best ${c.best} ${c.bestPts}`);
console.log(`total model ${caps.reduce((s, c) => s + c.modelPts, 0)}  form ${caps.reduce((s, c) => s + c.formPts, 0)}  best ${caps.reduce((s, c) => s + c.bestPts, 0)}`);
if (process.env.DUMP) fs.writeFileSync(process.env.DUMP, JSON.stringify(rows));
