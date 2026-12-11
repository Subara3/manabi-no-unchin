// 経路計算と「行って帰ってこられるか」の判定。
// 乗換計算は Connection Scan Algorithm（全便を出発時刻順に1回なめる方式）。

const DETOUR = 1.3;          // 直線距離を道のりに直す係数
const TRANSFER_BUFFER = 60;  // バスからバスへ乗り換えるときの余裕（秒）

const TRANSFER_RADIUS_M = 300;

/**
 * 複数事業者のデータを1つにまとめる。ID は「事業者ID:元のID」にして衝突を避ける。
 * parts: [{ id, raw }]
 */
export function mergeFeeds(parts) {
  const out = { stops: [], routes: {}, services: [], trips: [], conns: [], foot: [], fares: {}, defaultFares: {} };
  for (const { id, raw } of parts) {
    const so = out.stops.length, svo = out.services.length, to = out.trips.length;
    const p = (x) => (x ? `${id}:${x}` : '');
    raw.stops.forEach(s => out.stops.push({ ...s, id: p(s.id), zone: p(s.zone), feed: id }));
    for (const [r, name] of Object.entries(raw.routes)) out.routes[p(r)] = name;
    raw.services.forEach(s => out.services.push({ id: p(s.id), dates: s.dates }));
    raw.trips.forEach(t => out.trips.push({
      ...t, route: p(t.route), feed: id,
      service: t.service < 0 ? -1 : t.service + svo,
      stops: t.stops ? t.stops.map(s => s + so) : undefined,
    }));
    raw.conns.forEach(c => out.conns.push([c[0] + so, c[1] + so, c[2], c[3], c[4] + to, c[5], c[6]]));
    raw.foot.forEach(f => out.foot.push(f.map(([j, m]) => [j + so, m])));
    for (const [k, v] of Object.entries(raw.fares)) {
      const [r, o, d] = k.split('|');
      out.fares[`${p(r)}|${p(o)}|${p(d)}`] = v;
    }
    if (raw.defaultFare !== null && raw.defaultFare !== undefined) out.defaultFares[id] = raw.defaultFare;
  }
  out.conns.sort((a, b) => a[2] - b[2] || a[3] - b[3]);

  // 事業者をまたぐ徒歩乗り換え
  if (parts.length > 1) {
    const cell = 0.005, grid = new Map();
    out.stops.forEach((s, i) => {
      const k = `${Math.floor(s.lat / cell)},${Math.floor(s.lon / cell)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    });
    out.stops.forEach((a, i) => {
      const gy = Math.floor(a.lat / cell), gx = Math.floor(a.lon / cell);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        for (const j of grid.get(`${gy + dy},${gx + dx}`) || []) {
          if (j <= i || out.stops[j].feed === a.feed) continue;
          const m = distM(a, out.stops[j]);
          if (m <= TRANSFER_RADIUS_M) { out.foot[i].push([j, Math.round(m)]); out.foot[j].push([i, Math.round(m)]); }
        }
      }
    });
  }
  return out;
}

export function prepareFeed(raw) {
  const n = raw.conns.length;
  const c = {
    from: new Int32Array(n), to: new Int32Array(n),
    dep: new Int32Array(n), arr: new Int32Array(n),
    trip: new Int32Array(n), pick: new Uint8Array(n), drop: new Uint8Array(n),
  };
  raw.conns.forEach((x, i) => {
    c.from[i] = x[0]; c.to[i] = x[1]; c.dep[i] = x[2]; c.arr[i] = x[3];
    c.trip[i] = x[4]; c.pick[i] = x[5]; c.drop[i] = x[6];
  });
  const dateServices = new Map();
  raw.services.forEach((s, i) => s.dates.forEach(d => {
    if (!dateServices.has(d)) dateServices.set(d, []);
    dateServices.get(d).push(i);
  }));
  // earliestArrival で「その便に乗った接続」を覚える作業用の配列。呼ぶたびに便の数だけ作り直すと遅いので、
  // 世代の番号を付けて使い回す（boardGen[ti] が今の世代でなければ、まだ乗っていない）
  const tripService = Int32Array.from(raw.trips, t => t.service);
  return { ...raw, c, n, dateServices, tripService, boardVal: new Int32Array(raw.trips.length), boardGen: new Uint32Array(raw.trips.length), gen: 0, nearCache: new Map() };
}

export function distM(a, b) {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos((a.lat + b.lat) / 2 * k);
  const y = (b.lat - a.lat) * k;
  return Math.hypot(x, y) * 6371000;
}

function walkSec(m, speed) { return Math.round(m * DETOUR / speed); }

function nearStops(feed, p, maxWalkM, speed) {
  const key = `${p.lat},${p.lon},${maxWalkM},${speed}`;
  if (feed.nearCache && feed.nearCache.has(key)) return feed.nearCache.get(key);
  const out = [];
  feed.stops.forEach((s, i) => {
    const m = distM(p, s) * DETOUR;
    if (m <= maxWalkM) out.push([i, Math.round(m / speed), Math.round(m)]);
  });
  if (feed.nearCache) {
    if (feed.nearCache.size > 500) feed.nearCache.clear();  // 地域カルテの一括計算でメモリを使いすぎないように
    feed.nearCache.set(key, out);
  }
  return out;
}

function activeMask(feed, ymd) {
  const mask = new Uint8Array(feed.services.length);
  (feed.dateServices.get(ymd) || []).forEach(i => { mask[i] = 1; });
  return mask;
}

// その日に走る便の接続だけを、出発時刻の順に並べた番号の一覧（日ごとに1回だけ作る）
function activeConns(feed, ymd) {
  if (!feed.activeCache) feed.activeCache = new Map();
  if (feed.activeCache.has(ymd)) return feed.activeCache.get(ymd);
  const mask = activeMask(feed, ymd);
  const out = new Int32Array(feed.n);
  let m = 0;
  for (let i = 0; i < feed.n; i++) if (mask[feed.tripService[feed.c.trip[i]]]) out[m++] = i;
  const list = out.slice(0, m);
  if (feed.activeCache.size > 14) feed.activeCache.clear();
  feed.activeCache.set(ymd, list);
  return list;
}
function firstConnAt(feed, list, t) {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (feed.c.dep[list[mid]] < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// 運賃の引き方：区間ごと（路線つき→路線なし）→ 路線ごとの均一 → 全線均一
export function fareOf(feed, routeId, boardStop, alightStop) {
  const z1 = feed.stops[boardStop].zone, z2 = feed.stops[alightStop].zone;
  for (const k of [`${routeId}|${z1}|${z2}`, `|${z1}|${z2}`, `${routeId}||`]) {
    if (feed.fares[k] !== undefined) return feed.fares[k];
  }
  const f = feed.stops[boardStop].feed;
  const d = feed.defaultFares && f !== undefined ? feed.defaultFares[f] : undefined;
  return d === undefined ? null : d;
}

/**
 * origin から t0 以降に出て dest へいちばん早く着く行き方。
 * opts: { speed: m/s, maxWalk: m, ymd: 'YYYYMMDD' }
 */
const MAX_RIDES = 4;

// その停留所にたどり着くまでの直前の徒歩（バスを降りてそのまま乗るなら0）
function walkBefore(p) {
  if (!p) return Infinity;
  return p.type === 'bus' ? 0 : p.sec;
}

export function earliestArrival(feed, origin, dest, t0, opts) {
  const { speed, maxWalk, ymd } = opts;
  const list = activeConns(feed, ymd);
  const S = feed.stops.length;
  const c = feed.c;

  // 乗車回数 k ごとに到着時刻を持つ（k=0 は歩きだけ）。同じ時刻に着くなら乗車の少ない経路を選ぶため
  const arrK = [new Float64Array(S).fill(Infinity)];
  const prevK = [new Array(S)];
  for (const [s, sec, m] of nearStops(feed, origin, maxWalk, speed)) {
    arrK[0][s] = t0 + sec;
    prevK[0][s] = { type: 'access', sec, m, round: 0 };
  }
  const egress = new Map(nearStops(feed, dest, maxWalk, speed).map(([s, sec, m]) => [s, [sec, m]]));

  const directM = distM(origin, dest) * DETOUR;
  // バスに乗らずに歩くのは、直線×DETOUR が歩ける距離以内のときだけ
  const bestK = [directM <= maxWalk ? t0 + directM / speed : Infinity];
  const bestStopK = [-1];

  for (let k = 1; k <= MAX_RIDES; k++) {
    const before = arrK[k - 1], pBefore = prevK[k - 1];
    const arr = Float64Array.from(before);
    const prev = pBefore.slice();
    const gen = ++feed.gen, bGen = feed.boardGen, bVal = feed.boardVal;
    const boardOf = (ti) => (bGen[ti] === gen ? bVal[ti] : -1);
    const setBoard = (ti, i) => { bGen[ti] = gen; bVal[ti] = i; };
    let best = bestK[k - 1], bestStop = bestStopK[k - 1];
    const relax = (s) => {
      const e = egress.get(s);
      if (e && arr[s] + e[0] < best) { best = arr[s] + e[0]; bestStop = s; }
    };
    let improved = false;
    for (let li = firstConnAt(feed, list, t0); li < list.length; li++) {
      const i = list[li];
      if (c.dep[i] > best) break;
      const ti = c.trip[i];
      {
        const from = c.from[i];
        const p = pBefore[from];
        const buf = p && p.type === 'bus' ? TRANSFER_BUFFER : 0;
        const canBoard = c.pick[i] && before[from] + buf <= c.dep[i];
        // 同じ便なら、歩く距離がいちばん短い停留所から乗る（歩くより待合室で待つほうが楽なため）
        const b0 = boardOf(ti);
        if (b0 === -1) {
          if (!canBoard) continue;
          setBoard(ti, i);
        } else if (canBoard && walkBefore(pBefore[from]) < walkBefore(pBefore[c.from[b0]])) {
          setBoard(ti, i);
        }
      }
      if (!c.drop[i]) continue;
      const to = c.to[i];
      if (c.arr[i] < arr[to]) {
        arr[to] = c.arr[i];
        prev[to] = { type: 'bus', trip: ti, boardConn: boardOf(ti), alightConn: i, round: k };
        improved = true;
        relax(to);
        for (const [j, m] of feed.foot[to]) {
          const t = c.arr[i] + walkSec(m, speed);
          if (t < arr[j]) {
            arr[j] = t;
            prev[j] = { type: 'walk', from: to, sec: walkSec(m, speed), m: Math.round(m * DETOUR), round: k };
            relax(j);
          }
        }
      }
    }
    arrK.push(arr); prevK.push(prev); bestK.push(best); bestStopK.push(bestStop);
    if (!improved) break;
  }

  const bestAll = Math.min(...bestK);
  if (bestAll === Infinity) return null;
  // opts.byRides：乗車回数ごとに、それより少ない回数より早く着ける経路をすべて返す（乗り換えの少ない安い経路も比べるため）
  if (opts.byRides) {
    const out = [];
    let prevBest = Infinity;
    for (let k = 0; k < bestK.length; k++) {
      if (bestK[k] < prevBest) { out.push(rebuild(k)); prevBest = bestK[k]; }
    }
    return out;
  }
  return rebuild(bestK.findIndex(b => b <= bestAll));  // いちばん早く着く中で、乗車回数が最少のもの

  function rebuild(k0) {
  const best = bestK[k0], bestStop = bestStopK[k0];
  if (bestStop === -1) {
    const sec = Math.round(directM / speed);
    return { depart: t0, arrive: t0 + sec, legs: [{ type: 'walk', sec, m: Math.round(directM) }], fare: 0, bus: false };
  }

  // 経路の復元
  const legs = [];
  const [eSec, eM] = egress.get(bestStop);
  legs.push({ type: 'walk', sec: eSec, m: eM, to: 'dest', from: bestStop });
  let s = bestStop, k = k0;
  while (prevK[k][s] && prevK[k][s].type !== 'access') {
    const p = prevK[k][s];
    k = p.round;
    if (p.type === 'bus') {
      const b = p.boardConn, a = p.alightConn;
      const trip = feed.trips[p.trip];
      legs.push({
        type: 'bus', trip: p.trip, route: trip.route, routeName: feed.routes[trip.route] || trip.route,
        headsign: trip.headsign, from: c.from[b], to: c.to[a], dep: c.dep[b], arr: c.arr[a],
        fare: fareOf(feed, trip.route, c.from[b], c.to[a]),
      });
      s = c.from[b];
      k = k - 1;
    } else {
      legs.push({ type: 'walk', sec: p.sec, m: p.m, from: p.from, to: s });
      s = p.from;
    }
  }
  const a0 = prevK[k][s];
  legs.push({ type: 'walk', sec: a0.sec, m: a0.m, from: 'origin', to: s });
  legs.reverse();

  const firstBus = legs.find(l => l.type === 'bus');
  if (!firstBus) {
    // 停留所を経由して歩くだけ（バスに乗らない）
    const m = legs.reduce((x, l) => x + (l.m || 0), 0);
    return { depart: t0, arrive: Math.round(best), legs: [{ type: 'walk', sec: Math.round(best - t0), m }], fare: 0, bus: false };
  }
  const depart = firstBus.dep - legs[0].sec;  // 停留所で無駄に待たないように家を出る時刻
  const fares = legs.filter(l => l.type === 'bus').map(l => l.fare);
  const fare = fares.includes(null) ? null : fares.reduce((x, y) => x + y, 0);
  return { depart, arrive: Math.round(best), legs, fare, bus: true };
  }
}

/**
 * ある日に、家から行き先へ行って用事を済ませ、帰ってこられるかを調べる。
 * place: { lat, lon, stayMin, arriveBy(秒) }
 * cfg:   { leaveAfter(秒), homeBy(秒), speed, maxWalk }
 * 戻り値: { options: [...], best, reason }
 */
// 割引を反映した運賃。adjust(leg) は割引後の1区間の運賃（不明なら null）を返す
export function journeyFare(j, adjust) {
  if (!j) return null;
  let sum = 0;
  for (const l of j.legs) {
    if (l.type !== 'bus') continue;
    const v = adjust ? adjust(l) : l.fare;
    if (v === null) return null;
    sum += v;
  }
  return sum;
}

export function evaluateDay(feed, ymd, home, place, cfg) {
  const opts = { speed: cfg.speed, maxWalk: cfg.maxWalk, ymd };
  const fareOfJ = (j) => journeyFare(j, cfg.adjustFare);
  const options = [];
  let t = cfg.leaveAfter;
  let reason = null;
  let lastTrip = -1;
  for (let guard = 0; guard < 80; guard++) {
    const out = earliestArrival(feed, home, place, t, opts);
    if (!out) { if (!options.length) reason = 'no-route'; break; }
    if (out.arrive > place.arriveBy) { if (!options.length) reason = 'too-late'; break; }
    const first = out.legs.find(l => l.type === 'bus');
    if (first && first.trip === lastTrip) {
      // 同じ便に別の停留所から乗るだけの候補は飛ばして、次の便を探す
      t = first.dep - out.legs[0].sec + 60;
      continue;
    }
    lastTrip = first ? first.trip : -1;
    const ready = out.arrive + place.stayMin * 60;
    const back = earliestArrival(feed, place, home, ready, opts);
    const ok = !!back && back.arrive <= cfg.homeBy;
    options.push({
      out, back, ok,
      waitBack: back ? back.depart - ready : null,
      away: back ? back.arrive - out.depart : null,
      fare: !back || fareOfJ(out) === null || fareOfJ(back) === null ? null : fareOfJ(out) + fareOfJ(back),
      fareRaw: !back || out.fare === null || back.fare === null ? null : out.fare + back.fare,
    });
    if (!out.bus) break;
    if (cfg.firstOnly && options[options.length - 1].ok) break;  // 往復できる便が1つ見つかれば十分なとき
    t = out.depart + 60;
  }
  const good = options.filter(o => o.ok);
  if (!good.length && options.length && !reason) reason = 'no-return';
  const best = good.sort((a, b) => a.away - b.away)[0] || null;
  return { options, good: options.filter(o => o.ok), best, reason };
}

export function fmt(sec) {
  if (sec === null || sec === undefined || !isFinite(sec)) return '—';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

export function fmtDur(sec) {
  const m = Math.round(sec / 60);
  return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + '分' : ''}`;
}
