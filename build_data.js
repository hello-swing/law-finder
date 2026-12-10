// 將法務部「全國法規資料庫」開放資料 ChLaw.json 轉成網頁用的精簡資料 laws.json.gz
// 用法：node build_data.js <ChLaw.json 路徑>
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const src = process.argv[2];
if (!src) { console.error('usage: node build_data.js ChLaw.json'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(src, 'utf8').replace(/^﻿/, ''));
const clean = s => (s || '').replace(/\r/g, '').replace(/[ \t　]+$/gm, '');

const laws = raw.Laws.map(l => ({
  n: l.LawName,
  lv: l.LawLevel,
  c: l.LawCategory,
  m: l.LawModifiedDate,
  e: l.LawEffectiveDate,
  u: l.LawURL,
  en: l.EngLawName || '',
  ab: l.LawAbandonNote || '',
  h: clean(l.LawHistories),
  f: clean(l.LawForeword),
  a: (l.LawArticles || []).map(a => [a.ArticleType, (a.ArticleNo || '').replace(/\s+/g, ''), a.ArticleType === 'C' ? a.ArticleContent.trim() : clean(a.ArticleContent)])
}));

// ---------- 引用關係：掃描條文中出現的其他法規名稱（最長比對） ----------
const nameIdx = new Map();
const isAb = l => l.ab || (l.c || '').startsWith('廢止法規');
laws.forEach((l, i) => { if (!isAb(l)) nameIdx.set(l.n, i); });
laws.forEach((l, i) => { if (!nameIdx.has(l.n)) nameIdx.set(l.n, i); });
const endChars = new Set([...nameIdx.keys()].map(n => n[n.length - 1]));
let maxLen = 0; for (const n of nameIdx.keys()) maxLen = Math.max(maxLen, n.length);

const refs = []; // [fromLaw, articleIndex, toLaw]
laws.forEach((l, li) => {
  l.a.forEach((a, ai) => {
    if (a[0] !== 'A') return;
    const t = a[2];
    const found = new Set();
    for (let e = 1; e < t.length; e++) {
      if (!endChars.has(t[e])) continue;
      for (let len = Math.min(maxLen, e + 1); len >= 3; len--) {
        const s = t.slice(e + 1 - len, e + 1);
        const j = nameIdx.get(s);
        if (j !== undefined) { if (j !== li) found.add(j); break; }
      }
    }
    found.forEach(j => refs.push([li, ai, j]));
  });
});

// ---------- 特徵關鍵詞：每部法規的 2、3 字詞 TF-IDF ----------
const STOP = new Set('之及或其與於者為以並得應依本法條項款第一二三四五六七八九十百千零之規定前後但如有不經由所所該等並此'.split(''));
function grams(text, maxK) {
  const out = new Map();
  for (const seg of text.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let k = 2; k <= maxK; k++) {
      for (let i = 0; i + k <= seg.length; i++) {
        const g = seg.slice(i, i + k);
        if (STOP.has(g[0]) || STOP.has(g[k - 1])) continue;
        out.set(g, (out.get(g) || 0) + 1);
      }
    }
  }
  return out;
}
const texts = laws.map(l => l.a.filter(a => a[0] === 'A').map(a => a[2]).join('\n'));
// 第一輪：每部法規挑候選詞。某詞若幾乎總是出現在更長的詞裡（延伸一字的次數 ≥ 80%），視為片段略過
const cands = texts.map(t => {
  const tf = grams(t, 7);
  const longer = new Map();
  tf.forEach((c, g) => {
    if (g.length < 3) return;
    for (const sub of [g.slice(1), g.slice(0, -1)]) longer.set(sub, Math.max(longer.get(sub) || 0, c));
  });
  const keep = [];
  tf.forEach((c, g) => { if (c >= 2 && g.length <= 6 && (longer.get(g) || 0) < 0.8 * c) keep.push([g, c]); });
  return keep;
});
const candSet = new Set(); cands.forEach(cs => cs.forEach(([g]) => candSet.add(g)));
// 第二輪：只為候選詞計算文件頻率
const df = new Map();
texts.forEach(t => grams(t, 6).forEach((_, g) => { if (candSet.has(g)) df.set(g, (df.get(g) || 0) + 1); }));
const N = laws.length;
const shareBigram = (x, y) => { for (let i = 0; i + 2 <= x.length; i++) if (y.includes(x.slice(i, i + 2))) return true; return false; };
const kw = cands.map(cs => {
  const scored = cs.map(([g, c]) => [g, (1 + 0.08 * (g.length - 2)) * c * Math.log(N / df.get(g))]);
  scored.sort((a, b) => b[1] - a[1]);
  const pick = [];
  for (const [g, s] of scored) {
    if (pick.some(p => shareBigram(g, p[0]))) continue;
    pick.push([g, Math.round(s * 10) / 10]);
    if (pick.length >= 24) break;
  }
  return pick;
});
const out = { upd: raw.UpdateDate, src: '法務部全國法規資料庫開放資料', laws, refs, kw };
const outDir = __dirname;
fs.mkdirSync(outDir, { recursive: true });
const json = JSON.stringify(out);
fs.writeFileSync(path.join(outDir, 'laws.json.gz'), zlib.gzipSync(json, { level: 9 }));
console.log('laws', laws.length, 'articles', laws.reduce((s, l) => s + l.a.filter(a => a[0] === 'A').length, 0),
  'refs', refs.length, 'json', (json.length / 1e6).toFixed(1) + 'M chars',
  'gz', (fs.statSync(path.join(outDir, 'laws.json.gz')).size / 1e6).toFixed(2) + 'MB');
