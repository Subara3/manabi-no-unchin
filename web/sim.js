// まなびの運賃「試してみる」：全国の15〜19歳から人数に応じて1人を選び、その人の通学費を定期券の形で見せる。
// 時刻表のデータがなく判定できない人（区分 unknown）は、選ぶ対象から外す
// 行の形は commute.js と同じ：[メッシュ(:m/:f), 緯度, 経度, 人数, 区分, [高校, 直線m, 順位], 年額, バス[...], 鉄道[...], 運賃のない鉄道[...], 足りないバス停・駅, [いちばん近い高校, m], 補助後(一般), 補助後(低所得), [計算に入れた補助]]

// 古いURL（?city=…）は地図の画面へ
if (new URLSearchParams(location.search).has('city')) location.replace('map.html' + location.search);

const $ = (id) => document.getElementById(id);
// 国土数値情報の事業者名を、ふだん呼ばれる名前にする
const OP_NAMES = { 'WILLER　TRAINS': '京都丹後鉄道' };
const opName = (op) => OP_NAMES[op] || op;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => Math.round(v || 0).toLocaleString();
const yen = (v) => v >= 10000 ? `${(v / 10000).toFixed(1).replace(/\.0$/, '')}万円` : `${num(v)}円`;
const fmt = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}`;

// 集計の区分（色は地図の画面とそろえる）
const BANDS = [
  { key: 'free',  label: '0円（歩いて通える）',   color: '#8aa3b8', test: r => r.kind === 'walk' },
  { key: 'c3',    label: '3万円未満',             color: '#fbe3c8', test: r => r.kind === 'paid' && r.year < 30000 },
  { key: 'c5',    label: '3万〜5万円',            color: '#f6bd8a', test: r => r.kind === 'paid' && r.year < 50000 },
  { key: 'c10',   label: '5万〜10万円',           color: '#ec8a53', test: r => r.kind === 'paid' && r.year < 100000 },
  { key: 'c20',   label: '10万〜20万円',          color: '#cf4f2c', test: r => r.kind === 'paid' && r.year < 200000 },
  { key: 'c99',   label: '20万円以上',            color: '#8a1f17', test: r => r.kind === 'paid' },
  { key: 'nofare',label: '運賃のデータがない',     color: '#e3cf7a', test: r => r.kind === 'nofare' },
  { key: 'cannot',label: '判定できない',           color: '#b9b4cf', test: r => r.kind === 'cannot' || r.kind === 'unknown' },
];
// データで判定できない人：時刻表がない（unknown）に加えて、データでは停留所や便が見つからない人も含める。
// 町民バスやデマンド交通などデータにない交通で通えることがあるので、「通えない」とは言わず、選ぶ対象からも外す
const NODATA = new Set(['unknown', 'too_late', 'no_return', 'no_route', 'no_stop', 'none']);
const nodataOf = (sum) => Object.entries(sum || {}).reduce((a, [k, v]) => a + (NODATA.has(k) ? v : 0), 0);
const KIND = {
  walk: 'walk', walk_far: 'walk', bus: 'paid', rail: 'paid', bus_nofare: 'nofare', rail_other: 'nofare',
  too_late: 'cannot', no_return: 'cannot', no_route: 'cannot', no_stop: 'cannot', none: 'cannot', unknown: 'unknown',
};

let index, dist, supports, gaps, cumW, totalW, map, layer, tmap, tlayer;
// 選ぶ人の範囲。ふだんは公共交通（バス・鉄道）で通う計算になり、運賃を出せる人だけ。
// 詳しい条件で「歩いて通える人なども含める」を選ぶと、判定できる人全体から選ぶ
const TRANSIT = new Set(['bus', 'rail']);
let cumT, totalT, everyone = false;
const pickCity = () => everyone ? index.cities[pickIndex(cumW, totalW)] : index.cities[pickIndex(cumT, totalT)];
const counted = (st) => everyone ? !NODATA.has(st) : TRANSIT.has(st);
function setPopText() {
  $('popWho').textContent = everyone ? '通学費を判定できる' : '公共交通で高校に通う計算になる';
  $('popAll').textContent = `約${Math.round((everyone ? totalW : totalT) / 10000)}万人`;
}
const cityCache = new Map();
const JAPAN = [[30.5, 129.5], [45.3, 145.6]];  // 沖縄・離島は外れるが、本土が大きく見える範囲
const draws = [];
let serial = 0;

// 最初の画面：共有リンク・「試してみる」から来たとき・同じタブで2回目以降は出さない
const params = new URLSearchParams(location.search);
const landing = !location.hash && !params.has('p') && !params.has('start') && !sessionStorage.getItem('started');
let startPressed = Promise.resolve();
if (landing) {
  $('landing').hidden = false;
  // 最初の画面の後ろにある部分は、読み上げやタブ移動の対象から外しておく
  document.body.classList.add('has-landing');
  document.querySelectorAll('body > header, body > main').forEach(el => { el.inert = true; });
  startPressed = new Promise(res => {
    $('start').onclick = () => {
      sessionStorage.setItem('started', '1');
      $('landing').classList.add('leaving');
      document.body.classList.remove('has-landing');
      document.querySelectorAll('body > header, body > main').forEach(el => { el.inert = false; });
      setTimeout(() => { $('landing').hidden = true; }, 360);
      res();
    };
  });
}

init();

async function init() {
  [index, dist] = await Promise.all([
    fetch('data/commute/index.json').then(r => r.json()),
    fetch('data/commute/dist.json').then(r => r.json()),
  ]);
  // 時刻表の穴の集計（約140KB）は「判定できない」のカードでしか使わないので、最初の表示を待たせずに後から読む
  fetch('data/gaps.json').then(r => r.json()).then(g => { gaps = g; }).catch(() => {});
  worst = await fetch('data/worst.json').then(r => r.json()).catch(() => null);
  setupWorst();
  supports = new Map((index.supports || []).map(s => [s.id, s]));
  renderGood();
  // 市区町村を、判定できる人の数に応じて選ぶための累積
  const known = (c) => Math.max(0, (c.y15 || 0) - nodataOf(c.sum));
  let acc = 0;
  cumW = index.cities.map(c => (acc += known(c)));
  totalW = acc;
  acc = 0;
  cumT = index.cities.map(c => (acc += [...TRANSIT].reduce((a, k) => a + (c.sum?.[k] || 0), 0)));
  totalT = acc;
  $('everyone').onchange = (e) => { everyone = e.target.checked; setPopText(); };
  setPopText();
  $('unknownN').textContent = `約${Math.round(nodataOf(dist.groups) / 10000)}万人、全体の${Math.round(nodataOf(dist.groups) / dist.total * 100)}%`;
  if ($('draw1')) $('draw1').onclick = () => drawMany(1);
  $('drawAgain').onclick = () => drawMany(1);
  $('drawAgain').disabled = false;
  $('share').onclick = copyLink;
  setupPlace();
  $('addrForm').onsubmit = (e) => { e.preventDefault(); tryPlace(); };
  // スマホの幅では「ほかの試し方」を畳み、最初の1人のカードが画面に入るようにする

  drawMap(null);
  // 共有されたリンク（?p= または #p=市区町村コード/区画）なら、その例を出す。?p= はSNSでその例の題名と画像が出る形（src/index.js）
  const m = (params.get('p') ? `#p=${params.get('p')}` : location.hash).match(/^#p=(\d{5})\/([\d:mf]+)$/);
  if (m) {
    const city = index.cities.find(c => c.code === m[1]);
    const d = city && await loadCity(city.code);
    const row = d && d.meshes.find(x => String(x[0]) === m[2]);
    if (row) { const r = describe(city, row); r.no = 0; r.label = '共有された例'; show(r); return; }
  }
  if (landing) rotateHard();
  await startPressed;
  intro();
}

// 最初の画面に、通学が困難になる地域を1つずつ出す（tools/worst.py の hard）
function rotateHard() {
  const find = (code) => index.cities.find(c => c.code === code);
  // 根拠を人が確かめた市区町村だけ（data/verified_claims.json で confirmed）。
  // 通学費が重い地域（hard）と、補助で軽くしている地域（good）を同じ枠で交互に出す
  const heavy = (worst && worst.hard || []).map(([code, kind, p, src, links]) => ({ type: 'heavy', city: find(code), big: String(p), unit: '%', pre: '少なくとも',
    say: '判定できた15〜19歳のうち、公共交通で高校に通うと、県や市町村の補助を引いても<em>1年に10万円以上</em>かかる人の割合', src, links }));
  const light = (worst && worst.good || []).map(([code, big, unit, label, say, src, links, cmp]) => ({ type: 'good', city: find(code), big, unit, pre: label, say: esc(say), src, links, cmp }));
  const lists = [heavy.filter(h => h.city), light.filter(h => h.city)].filter(l => l.length);
  if (!lists.length) return;
  $('hardBox').hidden = false;
  const a = $('hardText');
  const cap = { heavy: '通学が困難になる地域があります', good: '補助で通学費を軽くしている地域' };
  // 根拠：台帳の資料の題名を、元の資料へのリンクにする（新しいタブで開く）
  const srcHtml = (h) => (h.links && h.links.length)
    ? '根拠：' + h.links.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t.split('（')[0])}</a>`).join('、')
    : (h.src ? `根拠：${esc(h.src)}` : '');
  // 補助の前と後の1年の額を、2本の棒で比べる（棒は左から伸びる）
  const man = (v) => `${(v / 10000).toFixed(1)}万円`;
  const cmpHtml = ([before, after, n, note]) => `<span class="hard-cmp">`
    + `<span class="row"><em>補助がないと</em><span class="track"><i class="before" style="--w:100%"></i></span><b>年${man(before)}</b></span>`
    + `<span class="row"><em>補助を引くと</em><span class="track"><i class="after" style="--w:${Math.max(2, after / before * 100).toFixed(1)}%"></i></span><b>年${man(after)}</b></span>`
    + `<small>${esc(cmpNote([before, after, n, note]))}</small></span>`;
  // 駅名標のように、地名と大きな数字を左右に並べる
  const text = (h) => `<span class="hard-cap">${cap[h.type]}</span>`
    + `<span class="hard-place"><span class="pref">${esc(h.city.pref)}</span><span class="city">${esc(h.city.name)}</span></span>`
    + `<span class="hard-num"><small>${esc(h.pre)}</small><b>${esc(h.big)}</b><i>${esc(h.unit)}</i></span>`
    + `<span class="hard-say">${h.say}</span>`
    + (h.cmp ? cmpHtml(h.cmp) : '')
    + `<span class="hard-src"><span>${srcHtml(h)}</span><a class="go" href="map.html?city=${h.city.code}">地図で見る →</a></span>`;
  // 文が入れ替わっても枠の高さが変わらないよう、いちばん高くなる文の高さを先に測って確保する
  const reserve = () => {
    const probe = a.cloneNode(false);
    probe.style.cssText = 'position:absolute;visibility:hidden;height:auto;min-height:0;';
    probe.style.width = `${a.clientWidth}px`;
    a.parentNode.appendChild(probe);
    let max = 0;
    for (const l of lists) for (const h of l) { probe.className = `hard-text ${h.type}`; probe.innerHTML = text(h); max = Math.max(max, probe.offsetHeight); }
    probe.remove();
    a.style.minHeight = `${max}px`;
  };
  let turn = Math.floor(Math.random() * lists.length), last = null;
  const put = () => {
    const l = lists[turn++ % lists.length];
    let h = l[Math.floor(Math.random() * l.length)];
    if (h === last && l.length > 1) h = l[(l.indexOf(h) + 1) % l.length];
    last = h;
    a.className = `hard-text ${h.type}`;
    a.innerHTML = text(h);
  };
  put();
  reserve();
  window.addEventListener('resize', reserve);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const timer = setInterval(() => {
    if ($('landing').hidden) { clearInterval(timer); return; }
    if (reduce) { put(); return; }
    a.classList.add('fading');
    setTimeout(() => { put(); }, 300);
  }, 6000);
}

// 地域でいちばん厳しい人：補助を引いたあとの負担がいちばん重い区画（tools/worst.py が選ぶ）
let worst = null;
function setupWorst() {
  const f = $('worstForm');
  if (!worst) { f.hidden = true; $('worstHint').hidden = true; return; }
  const ps = $('worstPref'), cs = $('worstCity');
  const prefs = prefOrder().filter(p => worst.prefs[p]);
  ps.insertAdjacentHTML('beforeend', prefs.map(p => `<option>${esc(p)}</option>`).join(''));
  ps.onchange = () => {
    const cities = citiesOf(ps.value).filter(c => worst.cities[c.code]);
    cs.innerHTML = '<option value="">都道府県全体</option>' + cities.map(c => `<option value="${c.code}">${esc(c.name.length > 14 ? c.name.slice(0, 14) + '…' : c.name)}</option>`).join('');
    cs.disabled = !ps.value;
  };
  f.onsubmit = (e) => { e.preventDefault(); showWorst(ps.value, cs.value); };
}

async function showWorst(pref, code) {
  const [c, mesh] = code ? [code, worst.cities[code][0]] : pref ? worst.prefs[pref] : worst.all;
  const city = index.cities.find(x => x.code === c);
  const d = await loadCity(c);
  const row = d.meshes.find(x => String(x[0]) === mesh);
  if (!row) return;
  const r = describe(city, row);
  const scope = code ? (city.name.length > 8 ? 'この市区町村' : city.name) : pref || '全国';
  r.no = 0; r.label = `${scope}でいちばん交通費がかかる可能性のある人`;
  show(r);
  const hint = $('worstHint');
  hint.textContent = `${city.pref}${city.name}：補助を引いたあとも1年 ${yen(r.net ?? r.year)}。${r.st === 'bus' && !r.bus?.[7] ? 'バスの通学定期の値段が公開されていないため、片道運賃をもとに推計した額です。実際の定期代は、バス会社によってこれより安いことも高いこともあります。' : ''}`;
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const sleep = (ms) => new Promise(res => setTimeout(res, ms));

// 最初に開いたとき：市区町村の名前を回して、1人を選ぶところを見せてから出す
async function intro() {
  const btns = [$('draw1'), $('drawAgain')].filter(Boolean);
  btns.forEach(b => { b.disabled = true; });
  try {
    const t = $('ticket');
    t.className = 'ticket empty intro';
    t.innerHTML = '<div class="empty-msg"><p class="cap">日本のどこかに住む15〜19歳を、1人選んでいます</p><p id="spin" class="spin">&nbsp;</p></div>';
    const pick = drawOne();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const spin = $('spin');
      for (const d of [55, 55, 55, 55, 60, 70, 80, 95, 115, 140, 175, 220]) {
        const c = pickCity();
        spin.textContent = `${c.pref}${c.name}`;
        await sleep(d);
      }
      const r = await pick;
      spin.textContent = `${r.city.pref}${r.city.name}`;
      spin.classList.add('hit');
      await sleep(450);
    }
    const r = await pick;
    r.no = ++serial; r.fly = true; draws.push(r);
    show(r);
    renderTally();
  } finally {
    btns.forEach(b => { b.disabled = false; });
  }
}

// 都道府県は北海道から沖縄の順（都道府県コード順）、市区町村もコード順に並べる
const prefOrder = () => {
  const first = {};
  for (const c of index.cities) if (!(c.pref in first) || c.code < first[c.pref]) first[c.pref] = c.code;
  return Object.keys(first).sort((a, b) => first[a].localeCompare(first[b]));
};
const citiesOf = (pref) => index.cities.filter(c => c.pref === pref).sort((a, b) => a.code.localeCompare(b.code));

// 任意の場所で試す：都道府県 → 市区町村を選び、町名（任意）を入れる
function setupPlace() {
  const ps = $('placePref'), cs = $('placeCity'), town = $('town'), btn = $('addrForm').querySelector('button');
  ps.insertAdjacentHTML('beforeend', prefOrder().map(p => `<option>${esc(p)}</option>`).join(''));
  ps.onchange = () => {
    cs.innerHTML = '<option value="">市区町村</option>' + citiesOf(ps.value).map(c => `<option value="${c.code}">${esc(c.name.length > 14 ? c.name.slice(0, 14) + '…' : c.name)}</option>`).join('');
    cs.disabled = !ps.value;
    cs.onchange();
  };
  cs.onchange = async () => {
    town.disabled = !cs.value; btn.disabled = !cs.value;
    town.value = ''; towns = []; $('townList').innerHTML = '';
    if (!cs.value) return;
    const code = cs.value;
    try {
      const list = await fetch(`data/towns/${code}.json`).then(r => r.ok ? r.json() : []);
      if (cs.value !== code) return;   // 待つあいだに選び直したとき
      towns = list;
      $('townList').innerHTML = list.map(t => `<option value="${esc(t[0])}">`).join('');
    } catch (e) { /* 一覧がなくても、入力した町名は住所検索で探す */ }
  };
}
let towns = [];   // [[町名, 緯度, 経度], ...]（大字・町丁目レベル位置参照情報）

async function tryPlace() {
  const city = index.cities.find(c => c.code === $('placeCity').value);
  if (!city) { $('placePref').focus(); return; }
  const town = $('town').value.trim();
  const hit = town && towns.find(t => t[0] === town);
  if (hit) return tryPoint(city, hit[1], hit[2], `${city.pref}${city.name}${hit[0]}`);
  return tryAddress(`${city.pref}${city.name}${town}`, city);
}

// 国土地理院の住所検索 → いちばん近い区画（選んだ市区町村の中で探す）
async function tryAddress(q, chosen) {
  const hint = $('addrHint'), btn = $('addrForm').querySelector('button');
  btn.disabled = true;
  hint.textContent = '探しています…';
  try {
    const hits = await fetch(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`).then(r => r.json());
    if (!hits.length) { hint.textContent = 'その町名は見つかりませんでした。町名を短くするか、空欄にして試してください。'; return; }
    const [lon, lat] = hits[0].geometry.coordinates;
    await tryPoint(chosen, lat, lon, hits[0].properties.title);
  } catch (e) {
    hint.textContent = '住所の検索に失敗しました。時間をおいて、もう一度試してください。';
  } finally {
    btn.disabled = false;
  }
}

// 選んだ市区町村の中で、その点にいちばん近い区画の人として出す
async function tryPoint(city, lat, lon, title) {
  const hint = $('addrHint');
  const d = await loadCity(city.code);
  let best = null, bd = Infinity;
  for (const m of d.meshes) {
    const dy = (m[1] - lat) * 111, dx = (m[2] - lon) * 91, dd = dx * dx + dy * dy;
    if (dd < bd) { bd = dd; best = m; }
  }
  // 男子と女子で分かれた区画は、両方のうち先に入っているほうを出し、カードで分かれることを書く
  const r = describe(city, best);
  r.no = 0; r.label = '選んだ場所';
  const far = Math.sqrt(bd);
  hint.textContent = `「${title}」で計算しました${far > 0.6 ? `（15〜19歳が住む区画がこの場所になく、約${far.toFixed(1)}km離れた、いちばん近い区画の結果です）` : ''}。`;
  show(r);
}

async function copyLink() {
  try {
    // SNSに貼ったときにその例の地域と額が出るよう、サーバーに届く ?p= の形で渡す
    const m = location.hash.match(/^#p=(.+)$/);
    await navigator.clipboard.writeText(m ? `${location.origin}/?p=${m[1]}` : location.href);
    $('share').textContent = 'コピーしました';
  } catch (e) {
    $('share').textContent = 'コピーできませんでした';
  }
  setTimeout(() => { $('share').textContent = 'この例のリンクをコピー'; }, 1800);
}

const pickIndex = (cum, total) => {
  const x = Math.random() * total;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] > x) hi = mid; else lo = mid + 1; }
  return lo;
};

async function loadCity(code) {
  if (!cityCache.has(code)) cityCache.set(code, fetch(`data/commute/${code}.json`).then(r => r.json()));
  return cityCache.get(code);
}

async function drawOne() {
  const city = pickCity();
  const d = await loadCity(city.code);
  let acc = 0;
  const cum = d.meshes.map(m => (acc += counted(m[4]) ? m[3] : 0));
  const row = d.meshes[pickIndex(cum, acc)];
  return describe(city, row);
}

async function drawMany(n) {
  const btns = [$('draw1'), $('drawAgain')].filter(Boolean);
  btns.forEach(b => { b.disabled = true; });
  $('worstHint').textContent = '補助を引いたあとの1年の負担が、その地域でいちばん重い場所に住む人を出します。';
  try {
    // まとめて引くときは、同じ市区町村のファイルを何度も読まないよう、少しずつ並べて読む
    const got = [];
    for (let i = 0; i < n; i += 10) got.push(...await Promise.all(Array.from({ length: Math.min(10, n - i) }, drawOne)));
    for (const r of got) { r.no = ++serial; draws.push(r); }
    show(got[got.length - 1]);
    renderTally();
  } finally {
    btns.forEach(b => { b.disabled = false; });
  }
}

// 運賃が公式の定期代から出ていて（鉄道、またはバス会社の通学定期の表）、いちばん近い高校に通う計算か。
// 「いちばん厳しい人」は、この根拠のある人の中からだけ選ぶ（片道×280の推計や遠い高校へ回された人は選ばない）
// 額が高めに出る決まり（通学専用の定期の額が公開されていない会社。caution 付き）は、根拠のある額に数えない
const cautionOf = (r) => (r.st === 'bus' && r.bus && r.bus[7] && index.rules?.busPass?.[r.bus[7][0]]?.caution) || '';
const sure = (r) => (r.st === 'rail' || !!(r.bus && r.bus[7] && !cautionOf(r) && (r.bus[5] || []).length === 1)) && !!(r.near && r.school && r.near[0] === r.school[0]);

// 行を、画面で使う形にする
function describe(city, m) {
  const [id, lat, lon, , st, sc, year, bus, rail, other, missing, near] = m;
  const sex = String(id).split(':')[1];
  return {
    city, row: m, lat, lon, st, kind: KIND[st] || 'unknown', sex: sex === 'm' ? '男子' : sex === 'f' ? '女子' : '',
    school: sc, year: year || 0, bus, rail, other, missing, near,
    net: m[12] ?? null, netLow: m[13] ?? null, used: (m[14] || []).map(i => supports.get(i)).filter(Boolean),
  };
}

// 全国で、この額より高い人の割合（費用がわかる人のうち）
function shareAbove(year) {
  const k = Math.min(dist.top, Math.floor(year / dist.step));
  let above = 0;
  for (let i = k + 1; i < dist.gross.length; i++) above += dist.gross[i];
  return above / dist.known;
}

function show(r) {
  const place = `${r.city.pref}${r.city.name}`;
  const who = ['15〜19歳', r.sex].filter(Boolean).join('・');
  const cls = r.kind === 'paid' || r.kind === 'nofare' ? '' : r.kind === 'walk' ? 'walk' : 'unknown';
  let body = '';
  const schoolName = r.school ? r.school[0] : '';
  const route = (from, fromSub, to, toSub) => `<div class="route"><div class="end">${esc(from)}<small>${esc(fromSub)}</small></div><div class="arrow">→</div><div class="end">${esc(to)}<small>${esc(toSub)}</small></div></div>`;

  if (r.kind === 'paid') {
    if (r.st === 'bus') body += route('家の近くのバス停', (r.bus[5] || []).join('・'), schoolName, `直線${(r.school[1] / 1000).toFixed(1)}km`);
    else body += route(`${r.rail[1]}駅`, opName(r.rail[4]), `${r.rail[2]}駅`, `→ ${schoolName}`);
    if (r.st === 'bus' && r.bus && r.bus[6] !== 'ru') body += `<div class="trip" id="trip"><p class="net">毎朝 <b>${fmt(r.bus[1])}</b> 発のバスで、${fmt(r.bus[2])} に学校の近くに着きます。帰りは ${fmt(r.bus[3])} 発</p></div>`;
    body += `<p class="amount${r.year >= 100000 ? ' hi' : ''}">${num(r.year)}<small>円／年（推計）</small></p><p class="month">月あたり 約${num(Math.round(r.year / 12 / 100) * 100)}円</p>`;
    if (cautionOf(r)) body += `<p class="net caution">高めに出る推計です。${esc(cautionOf(r))}</p>`;
    if (r.net !== null && r.net < r.year) {
      body += `<span class="hard-cmp in-card"><span class="row"><em>補助がないと</em><span class="track"><i class="before" style="--w:100%"></i></span><b>${yen(r.year)}</b></span><span class="row"><em>補助を引くと</em><span class="track"><i class="after" style="--w:${Math.max(2, r.net / r.year * 100).toFixed(1)}%"></i></span><b>${yen(r.net)}</b></span></span>`;
      if (r.netLow !== null && r.netLow < r.net) body += `<p class="net">所得の低い世帯・ひとり親世帯なら ${yen(r.netLow)}</p>`;
    } else body += '<p class="net">この例で使える通学費の補助は見つかっていません</p>';
    const s = shareAbove(r.year);
    body += `<p class="rank">費用がわかる全国の15〜19歳のうち、この例より通学費が高い人は <b>${(s * 100).toFixed(s < 0.01 ? 2 : 1)}%</b></p>`;
    body += histHtml(r.year);
    if (r.year >= 100000) body += `<div class="stamp">年<br>10万円<br>以上</div>`;
  } else if (r.kind === 'walk') {
    body += route('家', '', schoolName, r.school ? `直線${(r.school[1] / 1000).toFixed(1)}km` : '');
    body += `<p class="big-word">定期券はいりません</p>`;
    body += `<p class="net">${r.st === 'walk' ? '道のり約2km以内なので、歩いて通えます' : '学校まで2kmより遠いものの、いちばん早く着けるバスに乗るより、歩いたほうが早く着きます。自転車で通う人が多い距離です'}</p>`;
    body += `<p class="rank">通学費を判定できる全国の15〜19歳のうち <b>${Math.round(dist.gross[0] / (dist.total - nodataOf(dist.groups)) * 100)}%</b> が、歩いて通えます</p>`;
  } else if (r.kind === 'nofare') {
    body += route(r.st === 'bus_nofare' ? '家の近くのバス停' : `${r.other?.[1] || ''}駅`, r.st === 'rail_other' ? r.other?.[0] || '' : '', schoolName, '');
    body += `<p class="big-word">通えるけれど、運賃がわからない</p>`;
    body += `<p class="net">${r.st === 'rail_other' ? 'この鉄道会社は、高校生の通学定期の値段を公開していません' : 'このバスの時刻表データに、運賃が入っていません'}</p>`;
  } else if (r.kind === 'cannot') {
    body += route('家', '', schoolName || '高校', '');
    body += `<p class="big-word">わかりません。</p>`;
    body += `<p class="net">${r.st === 'no_stop' ? 'データにあるバス停や駅は、歩ける範囲にありません' : r.st === 'none' ? '40km以内に公立高校が見つかりません' : r.st === 'no_return' ? '時刻表のデータでは、帰りの便が見つかりません' : r.st === 'too_late' ? '時刻表のデータでは、朝の始業に間に合う便が見つかりません' : '時刻表のデータでは、学校まで行ける便が見つかりません'}。町民バスやデマンド交通など、オープンデータにない交通で通えることもあるので、「判定できない」として扱い、通学費は出していません</p>`;
  } else {
    body += route('家', '', schoolName || '高校', '');
    body += `<p class="big-word">わかりません。</p>`;
    const g = gaps && gaps.cities.find(x => x.code === r.city.code);
    const ops = g && g.ops.length ? `（${g.ops.slice(0, 3).join('、')}など）` : '';
    body += `<p class="net">歩ける範囲にあるバス停・駅${r.missing ? ` ${num(r.missing)}か所` : ''}の時刻表が、オープンデータになっていません${esc(ops)}。高い通学費がかかっていても、数字に出てきません</p>`;
    body += `<p class="rank">全国の15〜19歳の <b>${Math.round(nodataOf(dist.groups) / dist.total * 100)}%</b> が「判定できない」です</p>`;
  }

  const again = $('againBox');
  $('ticket').before(again, $('tallyLine'));
  $('ticket').className = `ticket ${cls} fade`;
  $('ticket').innerHTML = `<div class="kind"><span>推計の結果</span><span>${r.label || `${r.no}人目`}</span></div>
    <p class="who">${esc(who)}　<span id="cardTown"></span></p>
    <p class="place">${esc(place)}</p>${body}`;
  // 「もう1人試す」を、金額（と補助の棒）のすぐ下に置く
  const anchor = $('ticket').querySelector('.rank, .hist');
  if (anchor) anchor.before(again, $('tallyLine')); else $('ticket').append(again, $('tallyLine'));
  // 同じ人を続けて出してもフェードがかかるように
  void $('ticket').offsetWidth;

  $('detail').innerHTML = detailHtml(r);
  shown = r;
  drawMap(r);
  reverseGeocode(r);
  document.querySelectorAll('.dots button').forEach(b => b.classList.toggle('on', +b.dataset.no === r.no));
  history.replaceState(null, '', `${location.pathname}#p=${r.city.code}/${r.row[0]}`);
  $('share').disabled = false;
  // カードが画面に見えていないときだけ、カードの位置まで動かす
  const top = $('result').getBoundingClientRect().top;
  if (top < 0 || top > window.innerHeight - 160) $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// 費用がかかる人の全国の分布（1万円きざみ、30万円以上はまとめる）と、この例の位置
function histHtml(year) {
  const per = 10000 / dist.step, nb = 31, bins = new Array(nb).fill(0);
  for (let i = 1; i < dist.gross.length; i++) bins[Math.min(nb - 1, Math.floor(i / per))] += dist.gross[i];
  const me = Math.min(nb - 1, Math.floor(year / 10000));
  const max = Math.max(...bins), w = 100 / nb;
  const bars = bins.map((v, i) => {
    const h = v / max * 56;  // 人数どおりの高さ
    return `<rect x="${(i * w + 0.12).toFixed(2)}" y="${(60 - h).toFixed(2)}" width="${(w - 0.24).toFixed(2)}" height="${h.toFixed(2)}" fill="${i === me ? '#a12a2a' : '#c9cfd6'}"/>`;
  }).join('');
  const x = ((me + 0.5) * w).toFixed(2);
  return `<div class="hist"><p class="cap">全国の分布（費用がかかる人、1万円きざみ。▲がこの例。高さは人数どおり）</p>
    <svg viewBox="0 0 100 70" preserveAspectRatio="none" role="img" aria-label="全国の通学費の分布">${bars}<line x1="${x}" x2="${x}" y1="0" y2="60" stroke="#a12a2a" stroke-width="0.25"/><line x1="0" x2="100" y1="60.2" y2="60.2" stroke="#bbb" stroke-width="0.3"/><polygon points="${x},61.5 ${(+x - 1.1).toFixed(2)},69.5 ${(+x + 1.1).toFixed(2)},69.5" fill="#a12a2a"/></svg>
    <div class="axis"><span>0円</span><span>10万円</span><span>20万円</span><span>30万円以上</span></div></div>`;
}

function detailHtml(r) {
  const rows = [];
  if (r.school) rows.push(['通う高校', `${esc(r.school[0])}（直線${(r.school[1] / 1000).toFixed(1)}km${r.school[2] ? `、近いほうから${r.school[2] + 1}番目` : ''}）`]);
  if (r.near && r.school && r.near[0] !== r.school[0]) rows.push(['いちばん近い高校', `${esc(r.near[0])}（直線${(r.near[1] / 1000).toFixed(1)}km）。それより安く通える高校を選んでいます`]);
  if (r.st === 'bus' && r.bus) {
    const [one, dep, arr, bdep, barr, routes, lic] = r.bus;
    rows.push(['片道の運賃', `${num(one)}円`]);
    if (lic === 'ru') rows.push(['行き・帰り', '間に合う便があります（この事業者の時刻表は<a href="https://gtfs-jp.org/GTFS-RUL(ODPT).pdf" target="_blank" rel="noopener">GTFS-RUライセンス</a>のため、時刻は出しません）']);
    else { rows.push(['行き', `${fmt(dep)}発 → ${fmt(arr)}着`]); rows.push(['帰り', `${fmt(bdep)}発 → ${fmt(barr)}着`]); }
    rows.push(['路線', esc((routes || []).join('、'))]);
  }
  if (r.st === 'rail' && r.rail) {
    const [, from, to, km, op, hm, sm] = r.rail;
    rows.push(['鉄道', `${esc(op)}　${esc(from)} → ${esc(to)}（約${km.toFixed(1)}km）`]);
    rows.push(['家→駅・駅→学校', `直線${num(hm)}m・${num(sm)}m`]);
  }
  if (r.used.length) rows.push(['計算に入れた補助', r.used.map(s => `<a href="${esc(s.source?.url || '#')}" target="_blank" rel="noopener">${esc(s.name)}</a>${s.fiscal_year ? `<small class="hint">（資料：${esc(s.fiscal_year)}）</small>` : ''}`).join('、')]);
  const mapNote = r.st === 'bus' ? '地図の線：点線は歩く道（直線）、青い線はバスが通る停留所の順です。' : r.st === 'rail' ? '地図の線：点線は歩く道（直線）、黒い破線は乗る駅から降りる駅までの線路です。' : '';
  let html = rows.length ? `<table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>` : '';
  const pass = r.st === 'bus' && r.bus?.[7] && index.rules?.busPass?.[r.bus[7][0]];
  if (pass) {
    html += `<p class="hint">1年の運賃は、<a href="${esc(pass.url)}" target="_blank" rel="noopener">${esc(pass.label)}</a>です。</p>`;
  } else if (r.st === 'bus') {
    const by = index.rules?.busYear || { mid: 280, low: 200, high: 360 }, one = r.bus?.[0] || 0;
    html += `<p class="hint">バスの通学定期の値段は時刻表データにないので、片道運賃×${by.mid}（地方のバス会社13社の通学定期から求めた倍率）で推計しています。倍率は会社によって${by.low}〜${by.high}倍なので、この例の1年の運賃には ${yen(one * by.low)}〜${yen(one * by.high)} の幅があります。</p>`;
  }
  if (r.st === 'rail') html += '<p class="hint">鉄道は時刻表がオープンデータになっていない会社が多いので、時刻を考慮していません。運賃は各社の公式の通学定期の表から出しています。</p>';
  if (r.st === 'rail' && r.rail && (index.rules?.railMonthly || []).includes(r.rail[4])) html += `<p class="hint">${esc(opName(r.rail[4]))}の通学定期は1か月の額しか公開されていないので、1年の運賃は1か月定期を12回買う額です。3か月・6か月の定期はこれより安いことがあります。</p>`;
  if (r.sex) html += `<p class="hint">この区画は近くに男子校・女子校があるため、男子と女子で通える高校が変わります。今回は${r.sex}として試しています。</p>`;
  html = (mapNote ? `<p class="hint">${mapNote}</p>` : '') + (html ? `<details class="breakdown"><summary>内訳を見る</summary>${html}</details>` : '');
  // この市区町村について確かめた資料（台帳 data/verified_claims.json）。推計と食い違う事情もここで知らせる
  const loc = worst?.local?.[r.city.code];
  if (loc) {
    html += `<div class="local"><b>${esc(r.city.name)}について確かめた資料</b>`
      + (loc.note ? `<p>${esc(loc.note)}</p>` : '')
      + (loc.links.length ? `<ul>${loc.links.map(([t, u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a></li>`).join('')}</ul>` : '')
      + '</div>';
  }
  html += `<p><a href="map.html?city=${r.city.code}">${esc(r.city.pref + r.city.name)}を地図で見る</a></p>`;
  return html;
}

// 行きの経路（推計で見せている便）。市区町村ごとのファイル data/commute/way/<code>.json
let shown = null, wayLayer = null, wayAnim = 0;
const wayCache = new Map();
const loadWay = (code) => {
  if (!wayCache.has(code)) wayCache.set(code, fetch(`data/commute/way/${code}.json`).then(x => (x.ok ? x.json() : {})).catch(() => ({})));
  return wayCache.get(code);
};
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const pairs = (a) => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([a[i], a[i + 1]]); return o; };

async function showWay(r, way, wait = 0) {
  if (wait) await sleep(wait);
  if (shown !== r || !way || !map) return;
  // 地図：歩く区間は点線、バスは青い線（停留所に小さな点）、鉄道は駅と駅を結ぶ直線
  if (wayLayer) wayLayer.remove();
  wayLayer = L.layerGroup().addTo(map);
  const all = [];
  way.forEach(([t, c], i) => {
    const pts = pairs(c); all.push(...pts);
    const cls = `way way-${t}${still() ? '' : ' grow'}`;
    const style = t === 'w' ? { color: '#5b6573', weight: 3, dashArray: '2 7', lineCap: 'round' }
      : t === 'b' ? { color: '#1e5aa8', weight: 5, lineCap: 'round', lineJoin: 'round' }
      : { color: '#1d2738', weight: 5, dashArray: '10 6' };
    const line = L.polyline(pts, { ...style, className: cls, interactive: false }).addTo(wayLayer);
    const el = line.getElement && line.getElement();
    if (el) el.style.animationDelay = `${0.25 + i * 0.35}s`;
    if (t === 'b') pts.forEach((p, k) => { if (k > 0 && k < pts.length - 1) L.circleMarker(p, { radius: 2.5, color: '#fff', weight: 1, fillColor: '#1e5aa8', fillOpacity: 1, interactive: false }).addTo(wayLayer); });
    if (t === 'b' || t === 'r') [pts[0], pts[pts.length - 1]].forEach(p => L.circleMarker(p, { radius: 5, color: t === 'b' ? '#1e5aa8' : '#1d2738', weight: 2.5, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(wayLayer));
  });
  const end = all[all.length - 1];
  if (end) L.marker(end, { icon: L.divIcon({ className: 'school-pin', html: '<span>高校</span>', iconSize: null }), interactive: false }).addTo(wayLayer);
  // 地図の上を、家から学校まで小さな点が進む
  if (!still() && all.length > 1) {
    const id = ++wayAnim, dot = L.circleMarker(all[0], { radius: 6, color: '#fff', weight: 2, fillColor: '#c8431c', fillOpacity: 1, interactive: false }).addTo(wayLayer);
    const seg = all.slice(1).map((p, i) => map.distance(all[i], p)), total = seg.reduce((a, b) => a + b, 0) || 1;
    const t0 = performance.now() + 700, dur = 2600;
    const step = (now) => {
      if (id !== wayAnim || shown !== r) return;
      let d = Math.max(0, Math.min(1, (now - t0) / dur));
      d = 1 - Math.pow(1 - d, 2);
      let left = d * total, i = 0;
      while (i < seg.length - 1 && left > seg[i]) { left -= seg[i]; i++; }
      const f = seg[i] ? Math.min(1, left / seg[i]) : 1, a = all[i], b = all[i + 1];
      dot.setLatLng([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      if (d < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  // カード：家を出てから学校に着くまでの帯（バスで、時刻を出してよい時刻表のときだけ）
  const box = $('trip');
  if (!box || r.st !== 'bus') return;
  const firstBus = way.findIndex(l => l[0] === 'b');
  if (firstBus < 0) return;
  let t = way[firstBus][2][0] - way.slice(0, firstBus).reduce((a, l) => a + (l[2] || 0), 0);
  const start = t, parts = [];
  for (const l of way) {
    if (l[0] === 'w') { if (l[2] > 30) parts.push(['w', t, t + l[2]]); t += l[2] || 0; continue; }
    const [dep, arr, name] = l[2];
    if (dep - t > 60) parts.push(['wait', t, dep]);
    parts.push(['b', dep, arr, name]); t = arr;
  }
  const span = Math.max(1, t - start), mins = (a, b) => Math.round((b - a) / 60);
  const label = { w: '歩く', wait: '待つ', b: 'バス' };
  box.innerHTML = `<p class="trip-h">家を出るのは <b>${fmt(start)}</b>、学校に着くのは <b>${fmt(t)}</b><small>（${mins(start, t)}分）</small></p>`
    + `<div class="bar">${parts.map(([k, a, b, n], i) => `<i class="${k}" style="flex:${b - a};animation-delay:${0.15 + i * 0.12}s" title="${esc(label[k] + (n ? ` ${n}` : ''))} ${mins(a, b)}分"></i>`).join('')}</div>`
    + `<p class="bar-legend">${parts.map(([k, a, b, n]) => `<span class="${k}">${label[k]}${k === 'b' && n ? `（${esc(n)}）` : ''} ${mins(a, b)}分</span>`).join('')}</p>`
    + `<p class="trip-back">帰りは ${fmt(r.bus[3])} 発のバスで、${fmt(r.bus[4])} に家の近くのバス停に着きます</p>`;
}

async function drawMap(r) {
  if (!map) {
    map = L.map('miniMap', { zoomControl: false, attributionControl: true, scrollWheelZoom: false });
    L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
      attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>', maxZoom: 18,
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }
  layer.clearLayers();
  if (wayLayer) { wayLayer.remove(); wayLayer = null; }
  wayAnim++;
  if (!r) { map.fitBounds(JAPAN); setTimeout(() => map.invalidateSize(), 50); return; }
  const color = (BANDS.find(b => b.test(r)) || BANDS[BANDS.length - 1]).color;
  if (r.school) L.circle([r.lat, r.lon], { radius: r.school[1], color: '#c8431c', weight: 1.5, dashArray: '4 5', fill: false, interactive: false }).addTo(layer);
  // 住んでいる場所は、白い縁取りの丸い印（区画の四角は描かない）
  L.circleMarker([r.lat, r.lon], { radius: 13, stroke: false, fillColor: color, fillOpacity: .25, interactive: false }).addTo(layer);
  L.circleMarker([r.lat, r.lon], { radius: 7, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1, interactive: false }).addTo(layer);
  const z = r.school && r.school[1] > 12000 ? 9 : r.school && r.school[1] > 5000 ? 10 : 12;
  // 地図は1回だけ動かす：経路があれば経路全体が入る範囲、なければ家のまわり（経路を読んでから決める）
  const way = (await loadWay(r.city.code))[r.row[0]];
  if (shown !== r) return;
  map.invalidateSize();
  const pts = way ? way.flatMap(([, c]) => pairs(c)) : [];
  const fly = r.fly && !still();
  r.fly = false;
  if (pts.length > 1) {
    const bb = L.latLngBounds(pts).pad(0.25);
    if (fly) map.flyToBounds(bb, { duration: 1.2, maxZoom: 15 }); else map.fitBounds(bb, { maxZoom: 15, animate: false });
  } else if (fly) map.flyTo([r.lat, r.lon], z, { duration: 1.2 });
  else map.setView([r.lat, r.lon], z, { animate: false });
  showWay(r, way, fly ? 1300 : 0);
}

// 試した人の場所を、全国の地図に色の点で置く（点を押すとその人を出す）
function drawTallyMap(fresh) {
  if (!tmap) {
    tmap = L.map('tallyMap', { zoomControl: true, scrollWheelZoom: false }).fitBounds(JAPAN);
    L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
      attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>', maxZoom: 18,
    }).addTo(tmap);
    tlayer = L.layerGroup().addTo(tmap);
  }
  for (const r of fresh) {
    const color = (BANDS.find(b => b.test(r)) || BANDS[BANDS.length - 1]).color;
    L.circleMarker([r.lat, r.lon], { radius: 5, color: '#333', weight: 1, fillColor: color, fillOpacity: .9 })
      .bindTooltip(`${esc(r.city.pref + r.city.name)}：${r.kind === 'paid' ? yen(r.year) : esc((BANDS.find(x => x.test(r)) || {}).label || '')}`)
      .on('click', () => show(r)).addTo(tlayer);
  }
  setTimeout(() => tmap.invalidateSize(), 50);
}

// 国土地理院の逆ジオコーディングで町名を出す（失敗したら出さない）
async function reverseGeocode(r) {
  try {
    const res = await fetch(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${r.lat}&lon=${r.lon}`).then(x => x.json());
    const t = res && res.results && res.results.lv01Nm;
    // 町名のない場所は「－」「−」などの記号だけが返るので、そのときは出さない
    if (t && !/^[\s\-－−ー‐]*$/.test(t) && $('cardTown')) $('cardTown').textContent = `${t}あたり`;
  } catch (e) { /* 町名は出さない */ }
}

function renderTally() {
  $('tally').hidden = false;
  $('tallyN').textContent = `${num(draws.length)}人`;
  const dots = $('dots');
  const fresh = draws.slice(dots.children.length);
  fresh.forEach((r, i) => {
    const b = document.createElement('button');
    b.className = 'new';
    b.style.animationDelay = `${Math.min(i * 12, 1200)}ms`;
    b.dataset.no = r.no;
    b.style.background = (BANDS.find(x => x.test(r)) || BANDS[BANDS.length - 1]).color;
    b.title = `${r.city.pref}${r.city.name}：${r.kind === 'paid' ? yen(r.year) : (BANDS.find(x => x.test(r)) || {}).label}`;
    b.setAttribute('aria-label', b.title);
    b.onclick = () => show(r);
    dots.appendChild(b);
  });
  drawTallyMap(fresh);
  const counts = BANDS.map(() => 0);
  for (const r of draws) counts[BANDS.findIndex(b => b.test(r))]++;
  const max = Math.max(...counts, 1);
  const over10 = counts[4] + counts[5];
  $('tallySum').innerHTML = draws.length < 2 ? '' :
    `${num(draws.length)}人のうち、${counts[0] ? `歩いて通える人は<b>${counts[0]}人</b>、` : ''}1年の運賃が10万円以上の人は<b>${over10}人</b>でした。`;
  $('tallyLine').hidden = draws.length < 2;
  $('tallyLine').innerHTML = draws.length < 2 ? '' : `これまでに試した${num(draws.length)}人のうち、1年10万円以上は <b>${over10}人</b>　<a href="#tally">集計を見る</a>`;
  // 試した人の中で、補助を引いたあとの負担がいちばん重い人
  const paid = draws.filter(r => r.kind === 'paid' && sure(r));
  const w = paid.length > 1 && paid.reduce((a, b) => (b.net ?? b.year) > (a.net ?? a.year) ? b : a);
  $('tallyWorst').hidden = !w;
  if (w) {
    $('tallyWorst').innerHTML = `この${num(draws.length)}人でいちばん交通費がかかる可能性のある人：${esc(w.city.pref + w.city.name)}、補助を引いたあとも1年 <b>${yen(w.net ?? w.year)}</b><button type="button">カードで見る</button>`;
    $('tallyWorst').querySelector('button').onclick = () => { show(w); $('result').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  }
  $('tallyBars').innerHTML = `<div class="bars">${BANDS.map((b, i) => (!counts[i] && !b.key.startsWith('c')) ? '' : `<span>${b.label}</span><span class="bar"><i style="width:${counts[i] / max * 100}%;background:${b.color}"></i></span><span class="n">${counts[i]}人</span>`).join('')}</div>`;
}

// 補助で通学費を軽くしている地域の枠（tools/worst.py の good。運賃と補助を公式の資料で確かめた市区町村だけ）
function renderGood() {
  const list = (worst && worst.good || []).map(([code, big, unit, label, say, src, links, cmp]) => ({ city: index.cities.find(c => c.code === code), big, unit, label, say, links, cmp })).filter(g => g.city)
    .sort((x, y) => (y.cmp ? y.cmp[0] : 0) - (x.cmp ? x.cmp[0] : 0));  // 補助がないときの額が大きい順。額の比べのない地域は後ろ
  if (!list.length) return;
  const man = (v) => `${(v / 10000).toFixed(1)}万円`;
  const used = (index.supports || []).length;
  $('goodLead').textContent = `県や市町村の通学費の補助を、公式の資料から${num(used)}件集め、額を計算できるものを推計に使っています。下は、そのうち運賃と補助の額を公式の資料で確かめた${list.length}の市町村です。`;
  $('goodList').innerHTML = list.map(g => `<article class="good-card">
    <p class="g-place"><small>${esc(g.city.pref)}</small>${esc(g.city.name)}</p>
    <p class="g-num"><small>${esc(g.label)}</small><b>${esc(g.big)}</b><i>${esc(g.unit)}</i></p>
    <p class="g-say">${esc(g.say)}</p>`
    + (g.cmp ? `<p class="g-cmp"><span><em>補助がないと</em><s style="--w:100%"></s><b>年${man(g.cmp[0])}</b></span><span><em>補助を引くと</em><s class="after" style="--w:${Math.max(2, g.cmp[1] / g.cmp[0] * 100).toFixed(1)}%"></s><b>年${man(g.cmp[1])}</b></span></p>` : '')
    + (g.cmp ? `<p class="g-note">${esc(cmpNote(g.cmp))}</p>` : '')
    + `<p class="g-src">${(g.links || []).map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t.split('（')[0])}</a>`).join('')}<a class="go" href="map.html?city=${g.city.code}">地図で見る →</a></p>
  </article>`).join('');
  $('goodBox').hidden = false;
}

// 補助の前と後の棒の注記：台帳の公式な例ならその説明、なければ推計の真ん中の例
function cmpNote([before, after, n, note]) {
  return note || `この市町村で補助の対象になる人（約${num(n)}人）の真ん中の例。運賃は会社の公式な定期券の表から出した推計です`;
}
