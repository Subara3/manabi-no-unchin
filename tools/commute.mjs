// 通学カルテ：15〜19歳が住む500mメッシュごとに、最寄りの公立高校へ通う1年間の費用を推計する。
// - バス（と時刻表データのある鉄道）：時刻表で、始業に間に合い放課後に帰れる便を探し、いちばん安い経路の片道運賃から推計
// - 鉄道（JR・私鉄など）：時刻表データがないので、国土数値情報の線路から駅間の距離を出し、各社の高校生の通学定期の表（data/fares）で推計（便があるかは確かめていない）
// 使い方: node tools/commute.mjs [市区町村コード ...]   （省略で全国）
// 出力: web/data/commute/<市区町村コード>.json と web/data/commute/index.json

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { Worker, isMainThread, parentPort } from 'worker_threads';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const KSJ = path.join(ROOT, 'data', 'ksj');
// 試算のときは COMMUTE_OUT で別のフォルダに書く（公開用の結果を上書きしない）
const OUT = process.env.COMMUTE_OUT ? path.resolve(process.env.COMMUTE_OUT) : path.join(WEB, 'data', 'commute');

// 判定と推計の条件（画面と資料にもこのまま書く）
export const RULES = {
  day: process.env.COMMUTE_DAY || '20261215',  // 火曜（都営バスの新ダイヤが12/10から、北海道中央バスが12/11からのため、12/8から移した）
  leaveAfter: 5.5 * 3600,
  arriveBy: 8 * 3600 + 20 * 60,     // 始業の前
  backAfter: 15 * 3600 + 40 * 60,   // 放課後
  homeBy: 20 * 3600,
  speed: 1.2, maxWalk: 1200,        // 高校生の歩く速さ（m/秒）と、停留所まで歩く上限
  walkSchoolM: 2000,                // 学校まで道のりでこれ以内なら「歩いて通える」
  railHomeKm: 2.0,                  // 家から駅まで（直線、自転車も含めて）
  railSchoolKm: +(process.env.RAIL_SCHOOL_KM || 1.5), // 駅から学校まで（直線）。試算は RAIL_SCHOOL_KM で変える
  maxKm: 40, feedMarginDeg: 0.02,
  refBusM: 300, refRailM: 400,
  // バスの通学定期の年額 ÷ 片道の普通運賃（地方バス13社の通学定期の表から。中央値と幅）
  busYear: { mid: 280, low: 200, high: 360 },
  schoolKinds: [1, 2, 3],           // 国立・公立
  schoolCands: 3,                   // 近い順に3校までのうち、いちばん安く通える学校の費用を出す
  // 近い3校のほかに、家の近くの駅から同じ鉄道会社で行ける高校（40km以内、近い順に5校まで）も候補にする。
  // 川の向こうの学校が近い3校になる地域（千葉県東庄町など）で、鉄道で通える高校が外れないようにするため。所要時間の上限は付けない
  railExtra: 5,
  // 男女別学の高校（data/single_sex_schools.json）が近くにある区画は、男女で候補の3校が変わるので行を分ける。
  // 人口メッシュに男女別がないため、15〜19歳の男子の割合を一律で当てる（出生の男女比 約105:100 から）
  maleShare: 0.512,
};
const DETOUR = 1.3;
const EXCLUDED = fs.existsSync(path.join(ROOT, 'data', 'excluded_routes.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'excluded_routes.json'), 'utf8')) : {};

// バス会社ごとの通学定期の決まり（data/bus_pass_rules.json）。行きと帰りのバスがすべて同じ1社のときだけ、
// 片道×280倍の代わりに使う。sanko：早見表の3か月定期×4／tiers12：片道運賃の段階ごとの1か月定期×12／cap：片道×280を年の上限で頭打ち
const BUS_PASS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'bus_pass_rules.json'), 'utf8'));
delete BUS_PASS._説明;
// 画面で出典と決め方を出すため、index.json の rules にも入れる
RULES.busPass = Object.fromEntries(Object.entries(BUS_PASS).map(([k, r]) => [k, { name: r.name, label: r.label, url: r.source.url, ...(r.caution ? { caution: r.caution } : {}) }]));
// 通学定期が1か月の額しか公開されていない鉄道会社（school_hs.monthly_only）。1年は1か月×12なので、画面でそう書き添える
RULES.railMonthly = fs.readdirSync(path.join(ROOT, 'data', 'fares', 'rail')).filter(f => f.endsWith('.json'))
  .map(f => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'fares', 'rail', f), 'utf8')))
  .filter(d => d.school_hs?.monthly_only).map(d => d.operator);
export function busPassYear(oneway, feeds) {
  const ids = Object.keys(BUS_PASS).filter(k => [...feeds].every(f => BUS_PASS[k].feeds.some(p => f.startsWith(p))));
  // 共通定期（minOf）は、1社だけの決まりで足りないとき（会社をまたぐ乗り継ぎ）だけ使う
  const own = ids.filter(k => BUS_PASS[k].method !== 'minOf');
  if (own.length === 0 && ids.length === 1 && BUS_PASS[ids[0]].method === 'minOf') {
    const r = BUS_PASS[ids[0]];
    const ys = r.rules.map(k => busPassYear(oneway, new Set([BUS_PASS[k].feeds[0]]))).filter(([, kk]) => kk).map(([y]) => y);
    if (ys.length) return [Math.min(...ys), ids[0]];
  }
  if (own.length === 1 && ids.length > 1) ids.splice(0, ids.length, own[0]);
  const def = Math.round(oneway * RULES.busYear.mid);
  if (feeds.size === 0 || ids.length !== 1) return [def, null];
  const k = ids[0], r = BUS_PASS[k];
  if (r.from && oneway < r.from) return [def, null];   // 表を当てない安い区間（北海道中央バスの札幌市内の特殊区間など）
  if (r.method === 'table3x4') {
    const fares = Object.keys(r.table).map(Number).sort((a, b) => a - b);
    let f = fares.filter(x => x <= oneway).pop();
    if (f === undefined) f = fares[0];
    const v = r.table[String(f)][1] * 4;
    // 表にない運賃（表の端より外や、10円きざみでない運賃）は、近い行の倍率で直す
    return [Math.round(f === oneway ? v : v / f * oneway), k];
  }
  if (r.method === 'tiers12') {
    const t = r.tiers.find(([upTo]) => oneway <= upTo);
    return [t[1] * 12, k];
  }
  if (r.method === 'cap') return [Math.min(def, r.cap_year), k];
  if (r.method === 'fixed') return [r.year, k];
  if (r.method === 'tableYear') {   // 片道運賃ごとの年間定期の表（表にない運賃は近い行の比で直す）
    // 表の端より上は、beyond が 'ratio' なら最後の行の片道あたりの額で延ばし、なければ頭打ち（三重交通の通学フリー定期など）。
    // cap_year があれば、全線で使える学生向けのパスなどの1年の額を上限にする
    const fares = Object.keys(r.table).map(Number).sort((a, b) => a - b);
    const last = fares[fares.length - 1];
    let y;
    if (oneway >= last) y = r.beyond === 'ratio' ? Math.round(r.table[String(last)] / last * oneway) : r.table[String(last)];
    else {
      let f = fares.filter(x => x <= oneway).pop();
      if (f === undefined) f = fares[0];
      const v = r.table[String(f)];
      y = Math.round(f === oneway ? v : v / f * oneway);
    }
    return [r.cap_year ? Math.min(y, r.cap_year) : y, k];
  }   // 全線乗り放題の学生定期など、区間によらない1年の額
  return [def, null];
}

const km = (a, b) => {
  const k = Math.PI / 180;
  return Math.hypot((b.lon - a.lon) * k * Math.cos((a.lat + b.lat) / 2 * k), (b.lat - a.lat) * k) * 6371;
};

// テストで読み込んだときは計算を始めない（COMMUTE_NO_RUN=1）
if (!process.env.COMMUTE_NO_RUN) { if (isMainThread) await main(); else await worker(); }

async function main() {
  const only = process.argv.slice(2);
  fs.mkdirSync(OUT, { recursive: true });
  const byCity = new Map();
  for (const f of fs.readdirSync(path.join(KSJ, 'mesh15')).filter(f => f.endsWith('.csv'))) {
    const lines = fs.readFileSync(path.join(KSJ, 'mesh15', f), 'utf8').trim().split('\n').slice(1);
    for (const l of lines) {
      const [mesh, codes, lat, lon, y15] = l.trim().split(',');
      const code = codes.split('_')[0];
      if (+y15 <= 0) continue;
      if (only.length && !only.includes(code)) continue;
      if (!byCity.has(code)) byCity.set(code, []);
      byCity.get(code).push({ mesh, lat: +lat, lon: +lon, y15: +y15 });
    }
  }
  const tasks = [...byCity.entries()].sort((a, b) => b[1].length - a[1].length);
  console.log(`市区町村 ${tasks.length}、メッシュ ${tasks.reduce((s, t) => s + t[1].length, 0)}`);
  const n = Math.max(1, Math.min(+(process.env.KARTE_WORKERS || os.cpus().length - 2), tasks.length));
  let next = 0, done = 0;
  const t0 = Date.now();
  const summaries = [];
  await Promise.all(Array.from({ length: n }, () => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 3000 } });
    const feed = () => {
      if (next >= tasks.length) { w.postMessage(null); return; }
      const [code, meshes] = tasks[next++];
      w.postMessage({ code, meshes });
    };
    w.on('message', (m) => {
      summaries.push(m);
      done++;
      if (done % 100 === 0 || done === tasks.length) console.log(`${done}/${tasks.length} ${Math.round((Date.now() - t0) / 1000)}秒`);
      feed();
    });
    w.on('error', reject);
    w.on('exit', resolve);
    feed();
  })));
  const idxPath = path.join(OUT, 'index.json');
  const old = fs.existsSync(idxPath) && only.length ? JSON.parse(fs.readFileSync(idxPath, 'utf8')).cities : [];
  const merged = new Map(old.map(c => [c.code, c]));
  summaries.forEach(s => merged.set(s.code, s));
  const muni = new Map();
  for (const m of fs.readFileSync(path.join(ROOT, 'data', 'gsi', 'muni.js'), 'utf8').matchAll(/'(\d+),([^,]+),(\d+),([^']+)'/g)) {
    muni.set(m[3].padStart(5, '0'), { pref: m[2], name: m[4].replace(/　/g, '') });
  }
  // 人口メッシュ（2020年）の区分が、地名の表（いまの区分）にないもの（tools/karte.mjs と同じ）
  for (const [code, pref, name] of [
    ['07999', '福島県', '浜通りの一部（国の人口メッシュで市町村が分かれていない区域。いわき市・相馬市・南相馬市・新地町・双葉郡の町村）'],
    ['22131', '静岡県', '浜松市中区（2024年の区の再編前）'],
    ['22132', '静岡県', '浜松市東区（2024年の区の再編前）'],
    ['22133', '静岡県', '浜松市西区（2024年の区の再編前）'],
    ['22134', '静岡県', '浜松市南区（2024年の区の再編前）'],
    ['22135', '静岡県', '浜松市北区（2024年の区の再編前）'],
    ['22136', '静岡県', '浜松市浜北区（2024年の区の再編前）'],
    ['22137', '静岡県', '浜松市天竜区（2024年の区の再編前）'],
  ]) if (!muni.has(code)) muni.set(code, { pref, name });
  // 国の市区町村一覧にないコード（境界の変わった区域など）は、県名だけ付けて「その他の区域」にする
  const prefOf = new Map([...muni].map(([k, v]) => [k.slice(0, 2), v.pref]));
  for (const c of merged.values()) Object.assign(c, muni.get(c.code) || { pref: prefOf.get(c.code.slice(0, 2)) || '', name: `その他の区域（${c.code}）` });
  RULES.singleSex = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'single_sex_schools.json'), 'utf8')).schools.length;
  fs.writeFileSync(idxPath, JSON.stringify({ built: new Date().toISOString().slice(0, 10), rules: RULES, cities: [...merged.values()] }));
  console.log('完了');
}

function makeGrid(points, cell = 0.01) {
  const g = new Map();
  points.forEach((p, i) => {
    const k = `${Math.floor(p.lat / cell)},${Math.floor(p.lon / cell)}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(i);
  });
  return {
    near(p, maxKm) {
      const r = Math.ceil(maxKm / 111 / cell / Math.cos(p.lat * Math.PI / 180)) + 1;
      const gy = Math.floor(p.lat / cell), gx = Math.floor(p.lon / cell);
      const out = [];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        for (const i of g.get(`${gy + dy},${gx + dx}`) || []) {
          const d = km(p, points[i]);
          if (d <= maxKm) out.push([d, points[i]]);
        }
      }
      return out.sort((a, b) => a[0] - b[0]);
    },
  };
}

function readCsv(file) {
  const [head, ...lines] = fs.readFileSync(file, 'utf8').trim().split('\n');
  const keys = head.trim().replace(/^﻿/, '').split(',');
  return lines.map(l => {
    const v = l.trim().split(',');
    const o = {};
    keys.forEach((k, i) => { o[k] = ['lat', 'lon'].includes(k) ? +v[i] : v[i]; });
    return o;
  });
}

// ---- JR：線路のグラフと運賃 ----
const JR = {
  '北海道旅客鉄道': { main: '北海道 幹線(ニの3)', local: '北海道 地方交通線(ホの3)' },
  '東日本旅客鉄道': { main: '本州3社 幹線(=ニ×0.9)', local: '本州3社 地方交通線(=ホ×0.9)' },
  '東海旅客鉄道': { main: '本州3社 幹線(=ニ×0.9)', local: '本州3社 地方交通線(=ホ×0.9)' },
  '西日本旅客鉄道': { main: '本州3社 幹線(=ニ×0.9)', local: '本州3社 地方交通線(=ホ×0.9)' },
  // 四国・九州の地方交通線は擬制キロ（係数は公表を確認できず）。営業キロ×1.1 で幹線の表を引く
  '四国旅客鉄道': { main: '四国(ニの9)', local: null },
  '九州旅客鉄道': { main: '九州(ニの21)', local: null },
};

function buildRail() {
  const key = (c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
  const sec = JSON.parse(fs.readFileSync(path.join(KSJ, 'n02', 'N02-24_RailroadSection.geojson'), 'utf8')).features;
  const sta = JSON.parse(fs.readFileSync(path.join(KSJ, 'n02', 'N02-24_Station.geojson'), 'utf8')).features;
  const adj = new Map();   // op -> Map(node -> [[node, km]])
  const pt = new Map();    // node -> {lat, lon}
  const link = (op, a, b) => {
    const ka = key(a), kb = key(b);
    const d = km({ lat: a[1], lon: a[0] }, { lat: b[1], lon: b[0] });
    if (!adj.has(op)) adj.set(op, new Map());
    const g = adj.get(op);
    if (!g.has(ka)) g.set(ka, []);
    if (!g.has(kb)) g.set(kb, []);
    g.get(ka).push([kb, d]); g.get(kb).push([ka, d]);
    pt.set(ka, { lat: a[1], lon: a[0] }); pt.set(kb, { lat: b[1], lon: b[0] });
  };
  for (const f of sec) {
    const p = f.properties;
    if (p.N02_002 === '1') continue;   // 新幹線
    const cs = f.geometry.coordinates;
    for (let i = 1; i < cs.length; i++) link(p.N02_004, cs[i - 1], cs[i]);
  }
  const stations = [];
  for (const f of sta) {
    const p = f.properties;
    if (p.N02_002 === '1') continue;
    const cs = f.geometry.coordinates;
    for (let i = 1; i < cs.length; i++) link(p.N02_004, cs[i - 1], cs[i]);
    const mid = cs[Math.floor(cs.length / 2)];
    stations.push({ name: p.N02_005, line: p.N02_003, op: p.N02_004, kind: p.N02_002, cls: p.N02_001, lat: mid[1], lon: mid[0], ends: [key(cs[0]), key(cs[cs.length - 1])] });
  }
  // 座標がわずかにずれて切れている線路をつなぐ（同じ事業者の端点どうしが60m以内）
  for (const [, g] of adj) {
    const cell = new Map();
    for (const n of g.keys()) {
      const p = pt.get(n); const k = `${Math.floor(p.lat / 0.001)},${Math.floor(p.lon / 0.001)}`;
      if (!cell.has(k)) cell.set(k, []);
      cell.get(k).push(n);
    }
    for (const [n, es] of g) {
      if (es.length !== 1) continue;
      const p = pt.get(n); const cy = Math.floor(p.lat / 0.001), cx = Math.floor(p.lon / 0.001);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        for (const m of cell.get(`${cy + i},${cx + j}`) || []) {
          if (m === n || es.some(([x]) => x === m)) continue;
          const d = km(p, pt.get(m));
          if (d * 1000 <= 60) { es.push([m, d]); g.get(m).push([n, d]); }
        }
      }
    }
  }
  // 国土数値情報（2024年版）のあとに廃止された駅と区間を外す（data/rail_closed.json。一次資料のURLつき）
  const closedPath = path.join(ROOT, 'data', 'rail_closed.json');
  if (fs.existsSync(closedPath)) {
    const closed = JSON.parse(fs.readFileSync(closedPath, 'utf8'));
    const sameLine = (st, line) => !line || st.line.includes(line) || line.includes(st.line);
    const find = (op, line, name) => stations.filter(st => st.op === op && st.name === name && sameLine(st, line));
    // 区間：両端の駅のあいだの線路を、その会社の線路網の最短の道でたどって切る
    for (const c of closed.sections || []) {
      const g = adj.get(c.operator); if (!g) continue;
      const [a0] = find(c.operator, c.line, c.from), [b0] = find(c.operator, c.line, c.to);
      if (!a0 || !b0) { console.error('廃止区間の端の駅が見つからない', c.operator, c.line, c.from, c.to); continue; }
      const src = a0.ends[0], dst = new Set(b0.ends);
      const dist = new Map([[src, 0]]), prev = new Map(), done = new Set(), q = [[0, src]];
      let hit = null;
      while (q.length) {
        q.sort((x, y) => x[0] - y[0]); const [d, n] = q.shift();
        if (done.has(n)) continue; done.add(n);
        if (dst.has(n)) { hit = n; break; }
        for (const [m, w] of g.get(n) || []) if (!done.has(m) && (!dist.has(m) || d + w < dist.get(m))) { dist.set(m, d + w); prev.set(m, n); q.push([d + w, m]); }
      }
      if (!hit) { console.error('廃止区間の線路がつながっていない', c.operator, c.line, c.from, c.to); continue; }
      let cut = 0;
      for (let n = hit; prev.has(n); n = prev.get(n)) {
        const m = prev.get(n);
        g.set(n, g.get(n).filter(([x]) => x !== m)); g.set(m, g.get(m).filter(([x]) => x !== n)); cut++;
      }
      console.error(`廃止区間を切った：${c.operator} ${c.line} ${c.from}～${c.to}（${cut}本の線分）`);
    }
    // 駅：廃止された駅（区間の廃止で廃止された駅を含む）を候補から外す
    const gone = new Set();
    for (const c of [...(closed.stations || []), ...(closed.sections || []).flatMap(x => (x.stations || []).map(station => ({ operator: x.operator, line: x.line, station })))]) {
      const hits = find(c.operator, c.line, c.station);
      if (!hits.length) console.error('廃止駅が国土数値情報にない', c.operator, c.line, c.station);
      hits.forEach(h => gone.add(h));
    }
    const before = stations.length;
    for (let i = stations.length - 1; i >= 0; i--) if (gone.has(stations[i])) stations.splice(i, 1);
    console.error(`廃止駅を外した：${before - stations.length}駅`);
  }
  return { adj, stations };
}

// 始点の集まりから、上限 limKm までの最短距離（ノード -> km）
function dijkstra(g, starts, limKm) {
  const dist = new Map(), prev = new Map();
  dist.prev = prev;   // ノード -> ひとつ手前のノード（線路の形をたどるため）
  const heap = [];
  const push = (d, n, from) => { heap.push([d, n, from]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  for (const s of starts) push(0, s, null);
  while (heap.length) {
    const [d, n, from] = pop();
    if (dist.has(n)) continue;
    dist.set(n, d);
    if (from !== null) prev.set(n, from);
    for (const [m, w] of g.get(n) || []) if (!dist.has(m) && d + w <= limKm) push(d + w, m, n);
  }
  return dist;
}

async function worker() {
  const { prepareFeed, mergeFeeds, earliestArrival } = await import(pathToFileURL(path.join(WEB, 'engine.js')).href);
  const index = JSON.parse(fs.readFileSync(path.join(WEB, 'data', 'index.json'), 'utf8')).feeds
    .filter(f => f.last && f.last >= RULES.day && f.first <= RULES.day);
  // GTFS-RUライセンスの時刻表：判定と運賃には使うが、発着時刻は結果に残さない（案内用途にしないため）
  const ruFeeds = new Set(index.filter(f => f.ru).map(f => f.id));
  const basicFeeds = new Set(index.filter(f => f.basic).map(f => f.id));  // ODPT基本ライセンス：結果に印を付ける
  const schools = [];
  for (const f of fs.readdirSync(path.join(KSJ, 'p29')).filter(f => f.endsWith('.json'))) {
    for (const s of JSON.parse(fs.readFileSync(path.join(KSJ, 'p29', f), 'utf8'))) if (RULES.schoolKinds.includes(s.kind)) schools.push(s);
  }
  const sexOf = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'single_sex_schools.json'), 'utf8')).schools.map(s => [s.name_p29, s.sex]));
  for (const s of schools) if (sexOf.has(s.name)) s.sex = sexOf.get(s.name);
  const schoolGrid = makeGrid(schools, 0.05);
  const refBus = makeGrid(readCsv(path.join(KSJ, 'busstops_ops.csv')));
  const refRail = makeGrid(readCsv(path.join(KSJ, 'stations_ops.csv')));
  const feedNames = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'feed_names.json'), 'utf8'));

  // JR
  const fareRows = readCsv(path.join(ROOT, 'data', 'fares', 'jr_fares_long.csv')).filter(r => r.kind === '高校通学');
  const fare6m = new Map();   // series -> [km] -> 6か月
  for (const r of fareRows) { if (!fare6m.has(r.series)) fare6m.set(r.series, []); fare6m.get(r.series)[+r.km] = +r['6m']; }
  const chiho = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'fares', 'jr_chiho_lines.json'), 'utf8')));
  const rail = buildRail();
  const railGrid = makeGrid(rail.stations, 0.02);
  const jrYear = (st0, st1, k) => {
    const t = JR[st0.op];
    const local = chiho.has(st0.line) && chiho.has(st1.line);
    let series = t.main, kk = k;
    if (local && t.local && k > 10) series = t.local;          // 地方交通線だけ（10km以下は営業キロで地方交通線の表）
    else if (local && t.local) series = t.local;
    else if (local && !t.local) kk = k * 1.1;                   // 四国・九州の地方交通線（擬制キロの近似）
    else if (!local && (chiho.has(st0.line) || chiho.has(st1.line))) kk = k * 1.05; // またぐ（運賃計算キロの近似）
    const c = Math.max(1, Math.ceil(kk));
    const tab = fare6m.get(series);
    if (!tab || c > 100) return null;
    return tab[c] * 2;
  };
  // 私鉄・第三セクター・公営（data/fares/rail/<事業者名>.json）。年額は 6か月×2、なければ 3か月×4、1か月×12
  const railTabs = new Map();
  const railDir = path.join(ROOT, 'data', 'fares', 'rail');
  const yearOf = (row) => row[3] ? row[3] * 2 : row[2] ? row[2] * 4 : row[1] ? row[1] * 12 : null;
  const pickBands = (t) => (t && (t.school_hs?.bands?.length ? t.school_hs.bands : t.school_univ?.bands?.length ? t.school_univ.bands : null)) || null;
  // 駅の組の表を Map にする（向きは問わない）
  const pairMap = (rows, val) => {
    const m = new Map();
    for (const r of rows || []) { m.set(`${r[0]}|${r[1]}`, val(r)); m.set(`${r[1]}|${r[0]}`, val(r)); }
    return m;
  };
  const bandOf = (bands, k) => { const c = Math.max(1, Math.ceil(k)); const x = bands.find(b => c <= b[0]); return x ? x[1] : null; };
  const toBands = (rows, fn) => rows.map(b => [b[0] === null || b[0] >= 999 ? Infinity : b[0], fn(b)]);
  const fareStep = (rows, fare, fn) => { const r = rows.find(r => fare <= r[0]) || rows[rows.length - 1]; return fn(r); };
  for (const f of fs.readdirSync(railDir).filter(f => f.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(railDir, f), 'utf8'));
    // 同じ線名が鉄道と軌道の両方にある会社（富山地方鉄道の「本線」）：本表は lines_detail の鉄道区分（N02_001）に限る
    const mainCls = d.lines_detail ? new Set(d.lines_detail.map(x => x.N02_001)) : null;
    const tabs = [];
    for (const t of [...(d.other_tables || []), d]) {   // 線ごとの表を先に見る
      const isMain = t === d;
      const hs = t.school_hs || (t.school_univ?.bands?.length ? t.school_univ : null);
      if (!hs) continue;
      const tab = { lines: t.lines || ['*'], cls: isMain ? mainCls : null, notCls: !isMain ? mainCls : null };
      // 駅の組ごとの通学定期そのもの（いすみ鉄道・のと鉄道・福井鉄道など）と、その例外
      const exact = [hs.pairs, hs.pairs_exact, hs.pairs_teiki, hs.pair_exceptions, hs.special_pairs].filter(Boolean).flat();
      if (exact.length) tab.exact = pairMap(exact, r => yearOf([null, r[2], r[3], r[4]]));
      // 駅の組の普通運賃（例外があれば上書き）→ 普通運賃ごとの通学定期
      if (t.ticket?.pairs?.length) {
        tab.fares = pairMap(t.ticket.pairs, r => r[2]);
        for (const r of t.ticket.exceptions || []) { tab.fares.set(`${r[0]}|${r[1]}`, r[2]); tab.fares.set(`${r[1]}|${r[0]}`, r[2]); }
      }
      if (t.ticket?.bands?.length) tab.fareBands = toBands(t.ticket.bands, b => b[1]);
      if (hs.by_fare?.length) tab.byFare = [...hs.by_fare].sort((x, y) => x[0] - y[0]);
      // 駅の組ごとのキロ（叡山電鉄・信楽高原鐵道）
      const pk = hs.pairs_km || t.ticket?.pairs_km;
      if (pk) tab.km = pairMap(pk, r => r[2]);
      if (hs.bands?.length) tab.bands = toBands(hs.bands, b => yearOf(b));
      // 12か月・年間の定期（6か月×2より安いときに使う）
      tab.annual = [];
      if (hs.annual_by_fare) tab.annual.push({ byFare: [...hs.annual_by_fare].sort((x, y) => x[0] - y[0]) });
      if (hs.annual_bands) tab.annual.push({ bands: toBands(hs.annual_bands, b => b[1]) });
      const y12 = isMain ? d.school_hs_12m : t.school_hs_12m;
      if (y12?.by_fare) tab.annual.push({ byFare: [...y12.by_fare].sort((x, y) => x[0] - y[0]) });
      if (y12?.bands) tab.annual.push({ bands: toBands(y12.bands, b => b[1]) });
      if (!tab.exact && !tab.bands && !(tab.byFare && (tab.fares || tab.fareBands))) continue;
      tabs.push(tab);
    }
    if (tabs.length) railTabs.set(d.operator, { tabs, checked: d.checked });
  }
  const railYear = (h, s, k) => {
    const o = railTabs.get(h.op);
    if (!o) return null;
    const fits = (t, st) => (t.lines.includes('*') || t.lines.includes(st.line))
      && (!t.cls || t.cls.has(st.cls)) && (!t.notCls || !t.notCls.has(st.cls) || !o.tabs.some(u => u.cls && u.lines.includes(st.line)));
    const t = o.tabs.find(t => fits(t, h) && fits(t, s)) || o.tabs.find(t => fits(t, h) || fits(t, s));
    if (!t) return null;
    const key = `${h.name}|${s.name}`;
    const kk = t.km?.get(key) ?? k;                       // 公式の駅間キロがあればそれを使う
    const fare = t.fares?.get(key) ?? (t.fareBands ? bandOf(t.fareBands, kk) : null);
    let y = t.exact?.get(key) ?? null;
    if (y === null && t.byFare && fare !== null && fare !== undefined) y = fareStep(t.byFare, fare, r => yearOf(r));
    if (y === null && t.bands) y = bandOf(t.bands, kk);
    for (const a of t.annual) {
      const v = a.bands ? bandOf(a.bands, kk) : fare !== null && fare !== undefined ? fareStep(a.byFare, fare, r => r[1]) : null;
      if (v !== null && (y === null || v < y)) y = v;
    }
    return y;
  };
  const schoolDist = new Map();   // school key -> {op -> Map(node -> km), stations}

  const m = RULES.feedMarginDeg;
  const covers = (f, p) => p.lat >= f.bbox[0] - m && p.lat <= f.bbox[2] + m && p.lon >= f.bbox[1] - m && p.lon <= f.bbox[3] + m;
  const cache = new Map();
  const loadFeed = (id) => {
    if (!cache.has(id)) {
      if (cache.size > 40) cache.delete(cache.keys().next().value);
      const raw = JSON.parse(fs.readFileSync(path.join(WEB, 'data', 'feeds', `${id}.json`), 'utf8'));
      if (raw.faresFile) raw.fares = JSON.parse(fs.readFileSync(path.join(WEB, 'data', 'feeds', raw.faresFile), 'utf8'));
      // 生徒専用のスクールバスなど、一般の人が運賃を払って乗れない路線を外す（data/excluded_routes.json。根拠のURLつき）
      const ex = (EXCLUDED[id] || []).map(x => x.route);
      if (ex.length) {
        const bad = new Set(raw.trips.map((t, i) => ex.includes(raw.routes[t.route]) ? i : -1).filter(i => i >= 0));
        raw.conns = raw.conns.filter(c => !bad.has(c[4]));
      }
      cache.set(id, raw);
    }
    return { id, raw: cache.get(id) };
  };
  const walkKm = RULES.maxWalk / DETOUR / 1000;
  const opts = { speed: RULES.speed, maxWalk: RULES.maxWalk, ymd: RULES.day };
  const byRides = { ...opts, byRides: true };

  parentPort.on('message', (task) => {
    if (!task) process.exit(0);
    const { code, meshes } = task;
    // 行き先の学校もふくめて、関わる時刻表を読む
    const targets = new Map();
    for (const ms of meshes) {
      const near = schoolGrid.near(ms, RULES.maxKm);
      // 候補は [直線距離, 学校, 近いほうから何番目か, 鉄道だけで調べるか]
      const homeOps = new Set(railGrid.near(ms, RULES.railHomeKm).map(([, h]) => h.op).filter(op => JR[op] || railTabs.has(op)));
      const pick = (not) => {
        const ok = near.map(([d, s], i) => [d, s, i]).filter(([, s]) => s.sex !== not);
        const extra = homeOps.size ? ok.slice(RULES.schoolCands)
          .filter(([, s]) => railGrid.near(s, RULES.railSchoolKm).some(([, st]) => homeOps.has(st.op)))
          .slice(0, RULES.railExtra).map(e => [...e, true]) : [];
        return [...ok.slice(0, RULES.schoolCands), ...extra];
      };
      const m = pick('female'), f = pick('male');
      const same = m.length === f.length && m.every(([, s], i) => s === f[i][1]);
      // 行の mesh 列に :m（男子）/:f（女子）を付けて分ける。同じなら分けない
      ms.vars = same ? [{ tag: '', share: 1, cands: m }]
        : [{ tag: ':m', share: RULES.maleShare, cands: m }, { tag: ':f', share: 1 - RULES.maleShare, cands: f }];
      for (const v of ms.vars) for (const [, sc, , railOnly] of v.cands) if (!railOnly) targets.set(sc.name + sc.lat, sc);
    }
    const pts = [...meshes, ...targets.values()];
    const ids = index.filter(f => pts.some(p => covers(f, p))).map(f => f.id);
    const feed = ids.length ? prepareFeed(mergeFeeds(ids.map(loadFeed))) : null;
    const tagged = ids.flatMap(id => loadFeed(id).raw.stops.map(s => ({ lat: s.lat, lon: s.lon, names: feedNames[id] || [] })));
    const stopGrid = tagged.length ? makeGrid(tagged) : null;
    const covered = (p, mm) => {
      if (!stopGrid) return false;
      const ns = stopGrid.near(p, mm / 1000);
      const ops = p.ops ? p.ops.split('|') : [];
      if (!ops.length) return ns.length > 0;
      return ns.some(([, s]) => s.names.some(n => ops.some(o => n.includes(o) || o.includes(n))));
    };

    // 1つの学校について、バスとJRで通う費用を調べる
    // カードの地図に描く行きの経路：[['w'|'b', [lat, lon, lat, lon, ...], 秒 or [発, 着, 路線名]], ...]
    const P = (x) => Math.round(x * 1e5) / 1e5;
    const pathOf = (ms, sc, j) => {
      const out = [];
      const pt = (x) => x === 'origin' ? [ms.lat, ms.lon] : x === 'dest' ? [sc.lat, sc.lon] : [feed.stops[x].lat, feed.stops[x].lon];
      for (const l of j.legs) {
        if (l.type === 'walk') { out.push(['w', [...pt(l.from), ...pt(l.to)].map(P), l.sec]); continue; }
        const st = feed.trips[l.trip].stops || [];
        const i0 = st.indexOf(l.from), i1 = st.indexOf(l.to, i0 + 1);
        let ids = i0 >= 0 && i1 > i0 ? st.slice(i0, i1 + 1) : [l.from, l.to];
        if (ids.length > 60) { const k = (ids.length - 1) / 59; ids = Array.from({ length: 60 }, (_, i) => ids[Math.round(i * k)]); }
        out.push(['b', ids.flatMap(i => pt(i)).map(P), [l.dep, l.arr, l.routeName]]);
      }
      return out;
    };
    const evalSchool = (ms, sc, railOnly) => {
      let bus = null, busWhy = 'no_route', busPath = null, jrPath = null;
      if (feed && !railOnly) {
        let t = RULES.leaveAfter;
        const gos = [];
        for (let g = 0; g < 40; g++) {
          // 乗る回数ごとのいちばん早い経路をすべて取り、あとでいちばん安いものを選ぶ（速いが乗り換えの多い高い経路だけを見ないため）
          const js = earliestArrival(feed, ms, sc, t, byRides) || [];
          const j = js[js.length - 1];
          if (!j || j.arrive > RULES.arriveBy) break;
          gos.push(...js.filter(x => x === j || (x.bus && x.arrive <= RULES.arriveBy)));
          if (!j.bus) break;
          t = j.depart + 60;
        }
        // バスに乗るより歩いたほうが早く着く（2km少し先の学校など）
        if (gos.some(j => !j.bus)) return { walk: true };
        if (!gos.length) busWhy = 'too_late';
        else {
          // 帰り：放課後から1時間後までに出る便のうち、帰宅の期限までに着くもの
          const backs = [];
          for (const t2 of [RULES.backAfter, RULES.backAfter + 1800, RULES.backAfter + 3600]) {
            const bs = earliestArrival(feed, sc, ms, t2, byRides) || [];
            for (const b of bs) if ((b === bs[bs.length - 1] || b.bus) && b.arrive <= RULES.homeBy) backs.push(b);
          }
          if (!backs.length) busWhy = 'no_return';
          else {
            const cheap = (js) => js.reduce((a, b) => (b.fare !== null && (a.fare === null || b.fare < a.fare) ? b : a));
            // 行きは、同じ運賃なら遅く出る便（8:20に間に合ういちばん遅い便）を見せる。早すぎる始発を「毎朝」と出さないため
            const lateCheap = (js) => js.reduce((a, b) => (b.fare !== null && (a.fare === null || b.fare < a.fare || (b.fare === a.fare && b.depart > a.depart)) ? b : a));
            const go = lateCheap(gos), back = cheap(backs);
            busPath = pathOf(ms, sc, go);
            // バスで行くより歩いたほうが早い（大きな遠回りの経路しかない）：費用は出さず「歩いたほうが早い」にする
            const walkSec = km(ms, sc) * 1000 * DETOUR / RULES.speed;
            // いちばん早く着ける便でも歩くより遅いときだけ「歩いたほうが早い」（見せる便の選び方に左右されないように）
            if (Math.min(...gos.map(j => j.arrive - j.depart)) > walkSec) return { walkFar: true };
            const oneway = go.fare === null || back.fare === null ? null : Math.round((go.fare + back.fare) / 2);
            const routes = [...new Set(go.legs.filter(l => l.type === 'bus').map(l => l.routeName))].slice(0, 3);
            const ru = [...go.legs, ...back.legs].some(l => l.type === 'bus' && ruFeeds.has(feed.trips[l.trip].feed));
            const basic = [...go.legs, ...back.legs].some(l => l.type === 'bus' && basicFeeds.has(feed.trips[l.trip].feed));
            const busFeeds = new Set([...go.legs, ...back.legs].filter(l => l.type === 'bus').map(l => feed.trips[l.trip].feed));
            const passRule = oneway === null ? null : busPassYear(oneway, busFeeds)[1];
            // GTFS-RU ライセンスの時刻表を使う経路は、時刻も停留所の並びも書き出さない
            if (ru) busPath = null;
            bus = ru ? [oneway, null, null, null, null, routes, 'ru'] : [oneway, go.depart, go.arrive, back.depart, back.arrive, routes, ...(basic ? ['basic'] : [])];
            // 8番目：会社ごとの定期の決まりを使ったとき、その名前と1年の額（7番目は時刻表のライセンスの印か null）
            if (passRule) { while (bus.length < 7) bus.push(null); bus.push([passRule, busPassYear(oneway, busFeeds)[0]]); }
          }
        }
      }
      // JR（時刻は確かめない）
      let jr = null, otherRail = null;
      const homeSt = railGrid.near(ms, RULES.railHomeKm);
      const schSt = railGrid.near(sc, RULES.railSchoolKm);
      for (const [dh, h] of homeSt) {
        for (const [ds, s] of schSt) {
          if (h.op !== s.op || h.name === s.name) continue;
          if (!JR[h.op] && !railTabs.has(h.op)) { if (!otherRail) otherRail = [h.op, h.name, s.name]; continue; }
          const sk = `${s.op}|${s.name}|${s.lat}`;
          if (!schoolDist.has(sk)) {
            if (schoolDist.size > 300) schoolDist.delete(schoolDist.keys().next().value);
            schoolDist.set(sk, dijkstra(rail.adj.get(s.op), s.ends, 100));
          }
          const dist = schoolDist.get(sk);
          const kk = Math.min(...h.ends.map(e => dist.get(e) ?? Infinity));
          if (!isFinite(kk)) continue;
          const y = JR[h.op] ? jrYear(h, s, kk) : railYear(h, s, kk);
          if (y !== null && (!jr || y < jr[0])) {
            jr = [y, h.name, s.name, Math.round(kk * 10) / 10, h.op, Math.round(dh * 1000), Math.round(ds * 1000)];
            // 線路の形：家の側の駅の端から、学校の側の駅までをたどる（点が多いときは間引く）
            const e0 = h.ends.reduce((a, b) => ((dist.get(b) ?? Infinity) < (dist.get(a) ?? Infinity) ? b : a));
            let track = [];
            for (let n = e0, i = 0; n !== undefined && i < 20000; n = dist.prev.get(n), i++) { const [lo, la] = n.split(',').map(Number); track.push(la, lo); }
            if (track.length > 240) { const k = (track.length / 2 - 1) / 119; track = Array.from({ length: 120 }, (_, i) => Math.round(i * k)).flatMap(i => [track[2 * i], track[2 * i + 1]]); }
            jrPath = [['w', [ms.lat, ms.lon, h.lat, h.lon].map(P)], ['r', [h.lat, h.lon, ...track, s.lat, s.lon].map(P)], ['w', [s.lat, s.lon, sc.lat, sc.lon].map(P)]];
          }
        }
      }
      const busYear = bus && bus[0] !== null ? (bus[7] ? bus[7][1] : Math.round(bus[0] * RULES.busYear.mid)) : null;
      let st = null;
      if (busYear !== null && jr) st = busYear <= jr[0] ? 'bus' : 'rail';
      else if (busYear !== null) st = 'bus';
      else if (jr) st = 'rail';
      const year = st === 'bus' ? busYear : st === 'rail' ? jr[0] : null;
      const way = st === 'bus' ? busPath : st === 'rail' ? jrPath : null;
      return { st, year, bus, jr, otherRail, busWhy, homeSt: homeSt.length, way };
    };

    // 列: mesh（男女で分けた区画は末尾に :m / :f）, lat, lon, 15〜19歳, 区分, [学校名, 直線m, 何番目に近いか], 年額, bus, rail[年額, 乗る駅, 降りる駅, km, 事業者, 家から駅m, 駅から学校m], 運賃のない鉄道, 時刻表のないバス停・駅の数, [最寄り校の名前, 直線m]
    // 男女で行を分けた区画は、同じ学校を2回調べないよう結果を覚えておく
    const evalMemo = new Map();
    const evalOnce = (ms, sc, railOnly) => {
      const k = ms.mesh + '|' + sc.name + sc.lat + (railOnly ? '|r' : '');
      if (!evalMemo.has(k)) evalMemo.set(k, evalSchool(ms, sc, railOnly));
      return { ...evalMemo.get(k) };
    };
    const ways = {};
    const rows = meshes.flatMap(ms => ms.vars.map(({ tag, share, cands }) => {
      const base = [ms.mesh + tag, ms.lat, ms.lon, Math.round(ms.y15 * share * 10) / 10];
      if (!cands.length) return [...base, 'none'];
      const [d0, s0] = cands[0];
      const nearest = [s0.name, Math.round(d0 * 1000)];
      if (d0 * 1000 * DETOUR <= RULES.walkSchoolM) { ways[base[0]] = [['w', [ms.lat, ms.lon, s0.lat, s0.lon].map(P)]]; return [...base, 'walk', [...nearest, 0]]; }
      let best = null, first = null;
      for (let i = 0; i < cands.length; i++) {
        const [d, sc, rank, railOnly] = cands[i];
        const r = evalOnce(ms, sc, railOnly);
        if (r.walk) return [...base, 'walk', [sc.name, Math.round(d * 1000), rank]];
        if (r.walkFar) return [...base, 'walk_far', [sc.name, Math.round(d * 1000), rank]];
        r.sch = [sc.name, Math.round(d * 1000), rank];
        if (!first) first = r;
        if (r.year !== null && (!best || r.year < best.year)) best = r;
      }
      const rb = refBus.near(ms, walkKm), rr = refRail.near(ms, walkKm);
      const missing = rb.filter(([, p]) => !covered(p, RULES.refBusM)).length + rr.filter(([, p]) => !covered(p, RULES.refRailM)).length;
      const anyStop = rb.length + rr.length > 0;
      // 近い高校へは行けるが運賃がわからず、遠い高校の運賃だけがわかるとき、その遠い高校で「年10万円以上」とは言わない
      // （遠回りの乗り継ぎで高い額が出ていた：上里町→藤岡工業、熊本市南区→甲佐など。2026-12-11 裏付けの調査で判明）
      if (best && best.year >= 100000) {
        const near = cands.map(([, sc, , railOnly]) => evalOnce(ms, sc, railOnly))
          .find(x => x.year === null && (x.bus || x.otherRail) && x.sch && x.sch[1] < best.sch[1]);
        if (near) return [...base, near.bus ? 'bus_nofare' : 'rail_other', near.sch, null, near.bus, null, near.otherRail, missing, nearest];
      }
      if (best) { if (best.way) ways[base[0]] = best.way; return [...base, best.st, best.sch, best.year, best.bus, best.jr, best.otherRail, missing, nearest]; }
      // どの学校にも費用を出せなかった：最寄り校の結果で理由を付ける
      const r = first;
      let st;
      if (r.bus) st = 'bus_nofare';
      else if (r.otherRail) st = 'rail_other';
      else if (missing) st = 'unknown';
      else if (!anyStop && !r.homeSt) st = 'no_stop';
      else st = r.busWhy;
      return [...base, st, r.sch, null, r.bus, null, r.otherRail, missing, nearest];
    }));

    const sum = {};
    const add = (k, v) => { sum[k] = Math.round(((sum[k] || 0) + v) * 10) / 10; };
    rows.forEach(r => add(r[4], r[3]));
    const costs = rows.filter(r => r[6] !== null && r[6] !== undefined).map(r => [r[6], r[3]]).sort((a, b) => a[0] - b[0]);
    const w = costs.reduce((s, c) => s + c[1], 0);
    let acc = 0, med = null;
    for (const [c, y] of costs) { acc += y; if (acc >= w / 2) { med = c; break; } }
    const over = (x) => Math.round(costs.filter(c => c[0] >= x).reduce((s, c) => s + c[1], 0));
    fs.writeFileSync(path.join(OUT, `${code}.json`), JSON.stringify({ code, feeds: ids, meshes: rows }));
    // カードの地図に描く経路は、別のファイルにする（市区町村のファイルを軽く保つ）
    fs.mkdirSync(path.join(OUT, 'way'), { recursive: true });
    fs.writeFileSync(path.join(OUT, 'way', `${code}.json`), JSON.stringify(ways));
    parentPort.postMessage({ code, meshes: rows.length, y15: Math.round(rows.reduce((s, r) => s + r[3], 0)), sum, med, over10: over(100000), over20: over(200000), feeds: ids.length });
  });
}
