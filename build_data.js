// 將法務部「全國法規資料庫」開放資料轉成網頁用的精簡資料
//   法律：ChLaw.json   → laws.json.gz（含引用關係與關鍵詞）
//   命令：ChOrder.json → orders/index.json.gz（命令清單）＋ orders/pNNN.json.gz（條文，依主管機關分檔，用到才下載）
// 用法：node build_data.js <ChLaw.json 路徑> [ChOrder.json 路徑]
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const [lawSrc, orderSrc] = process.argv.slice(2);
if (!lawSrc) { console.error('usage: node build_data.js ChLaw.json [ChOrder.json]'); process.exit(1); }
const readJSON = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
const clean = s => (s || '').replace(/\r/g, '').replace(/[ \t　]+$/gm, '');
const gz = s => zlib.gzipSync(s, { level: 9 });
const outDir = __dirname;

const mapLaw = l => ({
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
  a: (l.LawArticles || []).map(a => [a.ArticleType, (a.ArticleNo || '').replace(/\s+/g, ''), a.ArticleType === 'C' ? (a.ArticleContent || '').trim() : clean(a.ArticleContent)])
});
const isAb = l => !!(l.ab || (l.c || '').startsWith('廢止法規'));
// 與網頁 agencyOf() 相同的主管機關歸類
function agencyOf(l) {
  const p = (l.c || '').split('＞').filter(x => x !== '廢止法規');
  if (!p.length) return '其他';
  let g = p[0] === '行政' ? (p[1] || '行政院') : p[0];
  if (g === '院本部') g = '行政院';
  if (g.startsWith('國民大會')) g = '國民大會';
  return g;
}

// 名稱索引：現行法規優先，同名時才用已廢止的
function nameIndex(list) {
  const idx = new Map();
  list.forEach((l, i) => { if (!isAb(l)) idx.set(l.n, i); });
  list.forEach((l, i) => { if (!idx.has(l.n)) idx.set(l.n, i); });
  const endChars = new Set([...idx.keys()].map(n => n[n.length - 1]));
  let maxLen = 0; for (const n of idx.keys()) maxLen = Math.max(maxLen, n.length);
  return { idx, endChars, maxLen };
}
// 掃描一段條文，找出出現的法規名稱（最長比對）
function scanNames(t, ni, self) {
  const found = new Set();
  for (let e = 1; e < t.length; e++) {
    if (!ni.endChars.has(t[e])) continue;
    for (let len = Math.min(ni.maxLen, e + 1); len >= 3; len--) {
      const j = ni.idx.get(t.slice(e + 1 - len, e + 1));
      if (j !== undefined) { if (j !== self) found.add(j); break; }
    }
  }
  return found;
}

/* ================= 法律 ================= */
const rawLaw = readJSON(lawSrc);
const laws = rawLaw.Laws.map(mapLaw);
const lawNI = nameIndex(laws);

// ---------- 引用關係：掃描條文中出現的其他法規名稱（最長比對） ----------
const refs = []; // [fromLaw, articleIndex, toLaw]
laws.forEach((l, li) => {
  l.a.forEach((a, ai) => {
    if (a[0] !== 'A') return;
    scanNames(a[2], lawNI, li).forEach(j => refs.push([li, ai, j]));
  });
});

// ---------- 特徵關鍵詞：每部法規的 2、3 字詞 TF-IDF ----------
const STOP = new Set('之及或其與於者為以並得應依本法條項款第一二三四五六七八九十百千零之規定前後但如有不經由所所該等並此'.split(''));
function grams(text, maxK) {
  const out = new Map();
  for (const seg of text.match(/[一-鿿]+/g) || []) {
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
const out = { upd: rawLaw.UpdateDate, src: '法務部全國法規資料庫開放資料', laws, refs, kw };
const json = JSON.stringify(out);
fs.writeFileSync(path.join(outDir, 'laws.json.gz'), gz(json));
console.log('laws', laws.length, 'articles', laws.reduce((s, l) => s + l.a.filter(a => a[0] === 'A').length, 0),
  'refs', refs.length, 'json', (json.length / 1e6).toFixed(1) + 'M chars',
  'gz', (fs.statSync(path.join(outDir, 'laws.json.gz')).size / 1e6).toFixed(2) + 'MB');

/* ================= 命令 ================= */
if (orderSrc) {
  const rawOrd = readJSON(orderSrc);
  // 依主管機關、名稱排序，讓同一機關的命令落在同一個（或相鄰的）分檔
  const ords = rawOrd.Laws.map(mapLaw).map(o => ({ ...o, g: agencyOf(o) }))
    .sort((x, y) => x.g.localeCompare(y.g, 'zh-Hant') || x.n.localeCompare(y.n, 'zh-Hant'));

  // ---------- 分檔：每檔約 PART_CHARS 字元（gzip 後約 0.3～0.5 MB） ----------
  const PART_CHARS = 1.2e6;
  const parts = []; let curPart = null;
  ords.forEach((o, oi) => {
    const body = [o.h, o.f, o.a];
    const size = JSON.stringify(body).length;
    if (!curPart || (curPart.size + size > PART_CHARS && curPart.ids.length)) { curPart = { ids: [], d: [], size: 0 }; parts.push(curPart); }
    curPart.ids.push(oi); curPart.d.push(body); curPart.size += size; o.p = parts.length - 1;
  });

  // ---------- 命令引用的法律（例如「本辦法依○○法第○條規定訂定」） ----------
  const ln = [], lnIdx = new Map(); // 被引用的法律名稱（用名稱對應，網頁換資料時仍可用）
  const lr = []; // [命令序號, 條文序號, ln 序號]
  ords.forEach((o, oi) => {
    o.a.forEach((a, ai) => {
      if (a[0] !== 'A') return;
      scanNames(a[2], lawNI, -1).forEach(j => {
        const name = laws[j].n;
        if (!lnIdx.has(name)) { lnIdx.set(name, ln.length); ln.push(name); }
        lr.push([oi, ai, lnIdx.get(name)]);
      });
    });
  });

  // ---------- 寫檔 ----------
  const ordDir = path.join(outDir, 'orders');
  fs.mkdirSync(ordDir, { recursive: true });
  for (const f of fs.readdirSync(ordDir)) if (/^p\d{3}\.json\.gz$/.test(f)) fs.unlinkSync(path.join(ordDir, f));
  const partBytes = parts.map((p, k) => {
    const buf = gz(JSON.stringify({ ids: p.ids, d: p.d }));
    fs.writeFileSync(path.join(ordDir, `p${String(k).padStart(3, '0')}.json.gz`), buf);
    return buf.length;
  });
  const index = {
    upd: rawOrd.UpdateDate, src: '法務部全國法規資料庫開放資料（命令）',
    // 每部命令：[名稱, 類別, 修正日期, 生效日期, 網址, 英文名稱, 廢止註記, 條數, 分檔序號]
    o: ords.map(o => [o.n, o.c, o.m, o.e, o.u, o.en, o.ab, o.a.filter(a => a[0] === 'A').length, o.p]),
    parts: partBytes, ln, lr
  };
  const idxBuf = gz(JSON.stringify(index));
  fs.writeFileSync(path.join(ordDir, 'index.json.gz'), idxBuf);
  const total = partBytes.reduce((s, b) => s + b, 0);
  console.log('orders', ords.length, 'current', ords.filter(o => !isAb(o)).length,
    'articles', ords.reduce((s, o) => s + o.a.filter(a => a[0] === 'A').length, 0),
    'law refs', lr.length, 'index gz', (idxBuf.length / 1e6).toFixed(2) + 'MB',
    'parts', parts.length, 'parts gz', (total / 1e6).toFixed(2) + 'MB',
    'largest part', (Math.max(...partBytes) / 1e6).toFixed(2) + 'MB');
}
