// 通学カルテ：事前に計算した web/data/commute/ を表示する
// 行の形：[メッシュ, 緯度, 経度, 15〜19歳, 区分, [高校, 直線m, 順位], 年額, バス[片道, 発, 着, 帰り発, 帰り着, 路線], 鉄道[年額, 乗る駅, 降りる駅, km, 事業者, 家→駅m, 駅→学校m], 運賃のない鉄道[事業者, 駅, 駅], 足りないバス停・駅の数, [いちばん近い高校, m]]
const STATUS = {
  walk:       { label: '歩いて通える（道のり約2km以内）',                 color: '#9fb3c4' },
  walk_far:   { label: '2km超だが、バスに乗るより歩いたほうが早い',       color: '#c5d3de' },
  cost:       { label: '公共交通で通える（色は1年の運賃）',               color: null },
  fare_gap:   { label: '公共交通で通えそうだが、運賃のデータがない',       color: '#e3cf7a' },
  cannot:     { label: '時刻表のデータでは、間に合う便・帰りの便が見つからない', color: '#8d88a8' },
  no_stop:    { label: 'データにあるバス停・駅が、歩ける範囲にない',       color: '#a7a2c0' },
  unknown:    { label: '時刻表のデータがなく、判定できない',               color: '#b9b4cf' },
};
const GROUP = {
  walk: 'walk', walk_far: 'walk_far', rail: 'cost', bus: 'cost',
  bus_nofare: 'fare_gap', rail_other: 'fare_gap',
  too_late: 'cannot', no_return: 'cannot', no_route: 'cannot',
  no_stop: 'no_stop', none: 'no_stop', unknown: 'unknown',
};
const DETAIL = {
  walk: '歩いて通える', walk_far: '歩いたほうが早い', rail: '鉄道で通える', bus: 'バスで通える',
  bus_nofare: 'バスで通えるが運賃のデータがない', rail_other: '鉄道で通えそうだが運賃のデータがない',
  too_late: 'データでは始業に間に合う便が見つからない（判定できない）', no_return: 'データでは放課後に帰れる便が見つからない（判定できない）', no_route: 'データでは学校まで行ける便が見つからない（判定できない）',
  no_stop: 'データにあるバス停・駅が歩ける範囲にない（判定できない）', none: '40km以内に公立高校が見つからない（判定できない）', unknown: '判定できない',
};
// 1年の運賃の色（下限の推計）
const COST = [
  { max: 30000,    label: '3万円未満',        color: '#fbe3c8' },
  { max: 50000,    label: '3万〜5万円',       color: '#f6bd8a' },
  { max: 100000,   label: '5万〜10万円',      color: '#ec8a53' },
  { max: 200000,   label: '10万〜20万円',     color: '#cf4f2c' },
  { max: Infinity, label: '20万円以上',       color: '#8a1f17' },
];
const GROUP_ORDER = ['walk', 'walk_far', 'cost', 'fare_gap', 'cannot', 'no_stop', 'unknown'];
const $ = (id) => document.getElementById(id);
const fmt = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}`;
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const num = (v) => Math.round(v || 0).toLocaleString();
const yen = (v) => v >= 10000 ? `${(v / 10000).toFixed(1).replace(/\.0$/, "")}万円` : `${num(v)}円`;
const costBand = (v) => COST.find(b => v < b.max);
const groupSum = (sum) => {
  const g = {};
  for (const [k, v] of Object.entries(sum || {})) g[GROUP[k] || 'unknown'] = (g[GROUP[k] || 'unknown'] || 0) + v;
  return g;
};

let map, layer, index, rules, gaps, feedMeta, current, mark, dist, worst, over;
const JAPAN_BOUNDS = [[24.0, 122.9], [45.6, 146.0]];
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// 全国の入口：市区町村ごとの丸。色は「バス・鉄道で通う人のうち、補助を引いても1年10万円以上の人の割合」
const OVER_STEPS = [[0, '#d9dee5', '0%'], [0.02, '#f6c9a6', '2%未満'], [0.05, '#ee9a68', '2〜5%'], [0.1, '#d9643a', '5〜10%'], [0.2, '#b23a1f', '10〜20%'], [Infinity, '#7a1d12', '20%以上']];
const overColor = (s) => s <= 0 ? OVER_STEPS[0][1] : OVER_STEPS.slice(1).find(([lim]) => s < lim)[1];
function drawOverview() {
  if (!over) return;
  const pane = map.createPane('over');
  pane.style.zIndex = 450; pane.style.transition = 'opacity .5s ease-out'; pane.style.opacity = 0;
  const byCode = new Map(index.cities.map(c => [c.code, c]));
  const maxY = Math.max(...over.cities.map(x => x[3]));
  const g = L.layerGroup().addTo(map);
  for (const [code, lat, lon, y15, paid, g10, nod, sup] of over.cities) {
    const c = byCode.get(code); if (!c || !y15) continue;
    const s = paid ? g10 / paid : 0, unknownMost = nod / y15 >= 0.5;
    // 緑の縁：公式の資料で確かめた補助を、推計に使った市区町村
    const m = L.circleMarker([lat, lon], {
      pane: 'over', radius: 2.5 + 11 * Math.sqrt(y15 / maxY),
      color: unknownMost ? '#8a93a0' : sup ? '#2e7d4f' : '#fff', weight: unknownMost ? 1.5 : sup ? 2.4 : 0.6, dashArray: unknownMost ? '2 2' : null,
      fillColor: unknownMost ? '#fff' : overColor(s), fillOpacity: unknownMost ? 0.6 : 0.92,
    }).addTo(g);
    m.bindTooltip(`<b>${esc(c.pref + c.name)}</b><br>` + (unknownMost ? '時刻表のデータがなく、判定できない人が多い市区町村です'
      : `補助を引いても1年10万円以上：${num(g10)}人<br>（バス・鉄道で通う計算になる${num(paid)}人のうち ${(s * 100).toFixed(1)}%）`)
      + (sup ? '<br><span class="sup-tip">● 確かめた通学費の補助があります</span>' : ''), { direction: 'top' });
    m.on('click', () => { $('pref').value = c.pref; fillCities(code); });
  }
  // 引いたときは、市区町村の丸が重なって見えないので、都道府県ごとの丸にまとめる
  const pp = map.createPane('overPref');
  pp.style.zIndex = 451; pp.style.transition = 'opacity .4s ease-out';
  const prefs = new Map();
  for (const [code, lat, lon, y15, paid, g10] of over.cities) {
    const c = byCode.get(code); if (!c || !y15) continue;
    const a = prefs.get(c.pref) || { pref: c.pref, y: 0, la: 0, lo: 0, paid: 0, g10: 0, pts: [] };
    a.y += y15; a.la += lat * y15; a.lo += lon * y15; a.paid += paid; a.g10 += g10; a.pts.push([lat, lon]);
    prefs.set(c.pref, a);
  }
  const gp = L.layerGroup().addTo(map);
  const maxP = Math.max(...[...prefs.values()].map(a => a.y));
  for (const a of prefs.values()) {
    const s = a.paid ? a.g10 / a.paid : 0;
    const m = L.circleMarker([a.la / a.y, a.lo / a.y], { pane: 'overPref', radius: 7 + 20 * Math.sqrt(a.y / maxP), color: '#fff', weight: 1.2, fillColor: overColor(s), fillOpacity: 0.92 }).addTo(gp);
    m.bindTooltip(`<b>${esc(a.pref)}</b><br>補助を引いても1年10万円以上：${num(a.g10)}人<br>（バス・鉄道で通う計算になる${num(a.paid)}人のうち ${(s * 100).toFixed(1)}%）<br><span class="hint">押すと市区町村ごとに見られます</span>`, { direction: 'top' });
    m.on('click', () => { $('pref').value = a.pref; fillCities(); const b = L.latLngBounds(a.pts).pad(0.15); still() ? map.fitBounds(b) : map.flyToBounds(b, { duration: 0.8 }); });
  }
  // 引いたときは都道府県、少し寄ると市区町村、市区町村まで寄ったら全国の丸を消す
  const toggle = () => {
    const z = map.getZoom(), on = z < 10, far = z < 7;
    pp.style.opacity = far ? 1 : 0; pp.style.pointerEvents = far ? '' : 'none';
    pane.style.opacity = on && !far ? 1 : 0; pane.style.pointerEvents = on && !far ? '' : 'none';
    $('overLegend')?.classList.toggle('off', !on); map.getContainer().classList.toggle('far', on);
    $('overLegendTitle') && ($('overLegendTitle').textContent = far ? '都道府県の丸' : '市区町村の丸');
    if (!on || far) g.eachLayer(l => l.closeTooltip()); if (!far) gp.eachLayer(l => l.closeTooltip());
  };
  // 拡大・縮小の途中は丸が引き伸ばされて大きな塊に見えるので、いったん消して、終わったら出し直す
  map.on('zoomstart', () => { for (const el of [pp, pane]) { el.style.transition = 'none'; el.style.opacity = 0; } });
  map.on('zoomend', () => { for (const el of [pp, pane]) el.style.transition = 'opacity .4s ease-out'; toggle(); });
  const lg = L.control({ position: 'bottomleft' });
  lg.onAdd = () => {
    const d = L.DomUtil.create('div', 'legend over-legend'); d.id = 'overLegend';
    d.innerHTML = `<details${innerWidth > 800 ? ' open' : ''}><summary><b id="overLegendTitle">市区町村の丸</b></summary><span class="hint">バス・鉄道で通う計算になる人のうち、補助を引いても1年10万円以上の人の割合（丸の大きさは15〜19歳の人数）</span><br>`
      + OVER_STEPS.map(([, col, t]) => `<i style="background:${col}"></i>${t}`).join(' ')
      + '<br><i class="hollow"></i>判定できない人が多い<br><i class="ring"></i>緑の縁：確かめた通学費の補助がある</details><button type="button" class="linkbtn" id="toJapan">全国を見る</button>';
    L.DomEvent.disableClickPropagation(d);
    return d;
  };
  lg.addTo(map);
  $('toJapan').onclick = () => (still() ? map.fitBounds(JAPAN_BOUNDS) : map.flyToBounds(JAPAN_BOUNDS, { duration: 1 }));
  requestAnimationFrame(toggle);
}

init();

async function init() {
  map = L.map('map', { preferCanvas: true }).setView([38.5, 137.5], 5);
  L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>', maxZoom: 18,
  }).addTo(map);
  index = await (await fetch('data/commute/index.json')).json();
  rules = index.rules;
  gaps = await fetch('data/gaps.json').then(r => r.json()).catch(() => null);
  dist = await fetch('data/commute/dist.json').then(r => r.json()).catch(() => null);
  worst = await fetch('data/worst.json').then(r => r.json()).catch(() => null);
  over = await fetch('data/commute/overview.json').then(r => r.json()).catch(() => null);
  feedMeta = await fetch('data/index.json').then(r => r.json()).then(d => new Map(d.feeds.map(f => [f.id, f]))).catch(() => new Map());
  index.cities.forEach(c => { c.g = groupSum(c.sum); });
  const prefs = [...new Set(index.cities.map(c => c.pref))].filter(Boolean);
  const first = (p) => index.cities.filter(c => c.pref === p).map(c => c.code).sort()[0];
  prefs.sort((a, b) => first(a).localeCompare(first(b)));
  $('pref').innerHTML = prefs.map(p => `<option>${esc(p)}</option>`).join('');
  $('pref').onchange = () => fillCities();
  $('city').onchange = () => { if ($('city').value) showCity($('city').value); };
  $('addrForm').onsubmit = (e) => { e.preventDefault(); searchAddress($('addr').value.trim()); };
  showRules();
  showNation();
  legend();
  drawOverview();
  const q = new URLSearchParams(location.search).get('city');
  const c0 = index.cities.find(c => c.code === q);
  if (c0 || !over) { select((c0 || index.cities.find(c => c.code === '05201') || index.cities[0]).code); return; }
  // 市区町村の指定がなければ、全国の丸から始める
  map.fitBounds(JAPAN_BOUNDS);
  $('pref').selectedIndex = 0;
  fillCities(null, false);
  $('meshInfo').innerHTML = '<p class="hint">地図の丸（市区町村）を押すか、上で市区町村を選ぶと、その市区町村の区画が出ます</p>';
}

function select(code) {
  const c = index.cities.find(x => x.code === code);
  $('pref').value = c.pref;
  fillCities(code);
}

function fillCities(code, load = true) {
  const list = index.cities.filter(c => c.pref === $('pref').value).sort((a, b) => a.code.localeCompare(b.code));
  $('city').innerHTML = list.map(c => {
    const away = c.y15 - (c.g.walk || 0) - (c.g.walk_far || 0);
    const note = away > 0 && (c.g.unknown || 0) / away >= 0.5 ? '（判定できない地域が多い）' : '';
    return `<option value="${c.code}">${esc(c.name)}${note}</option>`;
  }).join('');
  if (code) $('city').value = code;
  if (load) showCity($('city').value);
  else $('city').insertAdjacentHTML('afterbegin', '<option value="" selected>市区町村を選ぶ</option>');
}

// 全国の答え：順位は出さず、推計の人数と、判定できない人の多さを同じ重さで出す
function showNation() {
  const t = { y15: 0, over10: 0, over20: 0, g10: 0, g20: 0, h10: 0, h20: 0 }, g = {};
  for (const c of index.cities) {
    t.y15 += c.y15; t.over10 += c.over10 || 0; t.over20 += c.over20 || 0;
    t.g10 += c.over10_net?.general || 0; t.g20 += c.over20_net?.general || 0;
    t.h10 += c.over10_net?.hikazei || 0; t.h20 += c.over20_net?.hikazei || 0;
    for (const [k, v] of Object.entries(c.g)) g[k] = (g[k] || 0) + v;
  }
  const away = t.y15 - (g.walk || 0) - (g.walk_far || 0);
  const gap = (g.unknown || 0) + (g.fare_gap || 0) + (g.cannot || 0) + (g.no_stop || 0);
  $('nation').innerHTML = `
    <p class="big">全国の15〜19歳 ${num(t.y15)}人のうち、歩いて通えない人は${num(away)}人。</p>
    <ul>
      <li>公共交通で通うと1年の運賃が<b>10万円以上</b>になる人は、推計で<b>${num(t.over10)}人</b>（うち<b>20万円以上</b>が${num(t.over20)}人）</li>
      <li>確かめた県や市町村の補助を引いても、10万円以上の人は<b>${num(t.g10)}人</b>（20万円以上 ${num(t.g20)}人）。所得の低い世帯・ひとり親の世帯の補助まで受けても${num(t.h10)}人（同 ${num(t.h20)}人）が残ります</li>
      <li>歩いて通えない人のうち<b>${pct(gap, away)}%（${num(gap)}人）</b>は、時刻表か運賃のデータが公開されていない、またはデータでは停留所や便が見つからないため、費用を出せませんでした</li>
    </ul>
    <p class="hint">補助は、全国の${num(index.supports?.length || 0)}件の制度を自治体のホームページから集めたものです。まだ調べ切れていない市町村があり、補助の額はこれより大きい地域もありえます。バスの1年の運賃は、会社の定期の表がないときは片道運賃の280倍で推計しています（倍率を200〜360倍にすると、10万円以上の人は約5.9万〜8.4万人）。データのない地域の人は数に入っていません。データのある地域ほど高い通学費が見えるので、都道府県の順位は出していません。</p>`;
}

async function showCity(code) {
  const c = index.cities.find(x => x.code === code);
  history.replaceState(null, '', `?city=${code}`);
  const d = await (await fetch(`data/commute/${code}.json`)).json();
  $('summary').innerHTML = summaryHtml(c);
  $('costInfo').innerHTML = costHtml(d.meshes);
  $('gapInfo').innerHTML = gapHtml(code);
  // 使った時刻表データの出典とライセンス（各データの利用条件により表示する）
  const meta = d.feeds.map(id => feedMeta.get(id)).filter(Boolean);
  $('cityHint').innerHTML = meta.length
    ? '使っているバスの時刻表：' + meta.map(f => `<a href="${esc(f.page)}" target="_blank" rel="noopener">${esc(f.credit || f.org)}「${esc(f.name)}」</a>（<a href="${esc(f.licenseUrl)}" target="_blank" rel="noopener">${esc(f.license)}</a>${f.fetched ? `、${esc(f.fetched)} 取得` : ''}）`).join('、')
      + '　出典：' + esc([...new Set(meta.map(f => f.source || 'GTFSデータリポジトリ'))].join('、'))
    : 'この市区町村のバスの時刻表データは、このサイトで読み込めるものにありません';
  $('meshInfo').innerHTML = '<p class="hint">地図の点をクリックすると、通う高校と行き方、1年の運賃が出ます</p>';
  if (mark) { mark.remove(); mark = null; }
  if (layer) layer.remove();
  layer = L.layerGroup().addTo(map);
  // 近くに男女別学の高校がある区画は、男子（:m）と女子（:f）の2行に分かれている。地図では1つの点にまとめる
  const groups = new Map();
  for (const m of d.meshes) {
    const id = String(m[0]).split(':')[0];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(m);
  }
  const popOf = (ms) => ms.reduce((s, m) => s + m[3], 0);
  const maxPop = Math.max(...[...groups.values()].map(popOf));
  current = { code, groups };
  for (const ms of groups.values()) {
    // 男女で分かれた区画は、1年の運賃が高いほうの色で塗る（負担の重い場所を見落とさないため）
    const m = ms.reduce((a, b) => (b[6] || 0) > (a[6] || 0) ? b : a);
    // 区画（500m四方）の中心に丸い点を置く。半径は15〜19歳の人数で 110〜240m（となりの点と重ならない）
    const r = L.circle([m[1], m[2]], {
      radius: 110 + 130 * Math.sqrt(popOf(ms) / maxPop),
      stroke: false, color: '#1d2738', weight: 2, fillColor: meshColor(m), fillOpacity: 0.88,
    }).addTo(layer);
    r.on('click', () => showMesh(ms));
    r.on('mouseover', () => r.setStyle({ stroke: true }));
    r.on('mouseout', () => r.setStyle({ stroke: false }));
  }
  const bb = L.latLngBounds(d.meshes.map(m => [m[1], m[2]])).pad(0.05);
  if (still()) map.fitBounds(bb); else map.flyToBounds(bb, { duration: 1 });
  // この市区町村で、補助を引いたあとの負担がいちばん重い場所へ飛ぶボタン
  const wc = worst && worst.cities[code];
  const ms = wc && groups.get(wc[0].split(':')[0]);
  if (ms) {
    $('summary').insertAdjacentHTML('beforeend', `<p class="worst"><button type="button" class="linkbtn">この市区町村でいちばん交通費がかかる可能性のある場所を見る（補助を引いたあとも1年 ${yen(wc[1])}）</button></p>`);
    $('summary').querySelector('.worst button').onclick = () => { map.setView([ms[0][1], ms[0][2]], Math.max(map.getZoom(), 13)); showMesh(ms); };
  }
}

// 住所で探す：国土地理院の住所検索 → 逆ジオコーディングで市区町村 → いちばん近い四角
async function searchAddress(q) {
  if (!q) return;
  const hint = $('addrHint');
  hint.textContent = '探しています…';
  try {
    const hits = await fetch(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`).then(r => r.json());
    if (!hits.length) { hint.textContent = '見つかりませんでした。市区町村名から入れてみてください。'; return; }
    const [lon, lat] = hits[0].geometry.coordinates;
    const rev = await fetch(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat}&lon=${lon}`).then(r => r.json());
    const code = rev && rev.results && rev.results.muniCd;
    const c = index.cities.find(x => x.code === code);
    if (!c) { hint.textContent = `「${hits[0].properties.title}」は見つかりましたが、この市区町村のデータがありません。`; return; }
    if (!current || current.code !== c.code) { $('pref').value = c.pref; fillCities(c.code); await waitCity(c.code); }
    // いちばん近い区画（15〜19歳がいない場所は、近くの区画を出す）
    let best = null, bd = Infinity;
    for (const ms of current.groups.values()) {
      const m = ms[0], dy = (m[1] - lat) * 111, dx = (m[2] - lon) * 91;
      const dd = dx * dx + dy * dy;
      if (dd < bd) { bd = dd; best = ms; }
    }
    const far = Math.sqrt(bd);
    hint.textContent = `「${hits[0].properties.title}」${far > 0.6 ? `：15〜19歳が住む区画がこの場所になく、約${far.toFixed(1)}km離れた、いちばん近い四角を出しています` : 'の四角を選びました'}`;
    map.setView([best[0][1], best[0][2]], 14);
    showMesh(best);
  } catch (e) {
    hint.textContent = '住所の検索に失敗しました。時間をおいて、もう一度試してください。';
  }
}

// showCity が読み終わるのを待つ
async function waitCity(code) {
  for (let i = 0; i < 100 && (!current || current.code !== code); i++) await new Promise(r => setTimeout(r, 50));
}

function meshColor(m) {
  const g = GROUP[m[4]] || 'unknown';
  return g === 'cost' && m[6] ? costBand(m[6]).color : STATUS[g].color || '#ccc';
}

function bar(sum, total, keys, color) {
  return `<div class="bar">${keys.filter(k => sum[k]).map(k =>
    `<span style="width:${sum[k] / total * 100}%;background:${color(k)}"></span>`).join('')}</div>`;
}

function summaryHtml(c) {
  const g = c.g;
  const away = c.y15 - (g.walk || 0) - (g.walk_far || 0);
  let head = `<p class="big">${esc(c.pref)}${esc(c.name)}の15〜19歳 ${num(c.y15)}人のうち、歩いて通えない人は${num(away)}人。`;
  if (g.cost) head += `公共交通で通える人の1年の運賃は、真ん中の人で<b>${yen(c.med)}</b>です。`;
  head += '</p>';
  if (c.over10) head += `<p>1年の運賃が<b>10万円以上</b>の人が${num(c.over10)}人${c.over20 ? `（うち20万円以上が${num(c.over20)}人）` : ''}います。</p>`;
  const color = (k) => k === 'cost' ? COST[2].color : STATUS[k].color;
  const rows = GROUP_ORDER.filter(k => g[k]).map(k =>
    `<tr><td><i class="sw" style="background:${color(k)}"></i>${STATUS[k].label}</td><td class="num">${num(g[k])}人</td><td class="num">${pct(g[k], c.y15)}%</td></tr>`).join('');
  const note = g.unknown ? '<p class="hint">「判定できない」は、近くのバス停の時刻表がデータに入っていない人です。運賃が高い人がこの中にいても、数には出てきません。</p>' : '';
  const det = Object.entries(c.sum).filter(([, v]) => v >= 0.5).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<tr><td>${DETAIL[k] || k}</td><td class="num">${num(v)}人</td></tr>`).join('');
  head += supportHtml(c);
  return `${head}${bar(g, c.y15, GROUP_ORDER, color)}<table class="karte">${rows}</table>${note}<details><summary>くわしい内訳</summary><table class="karte">${det}</table></details>`;
}

const INCOME = { none: 'だれでも', most: '年収約910万円未満の世帯', low: '年収約590万円未満の世帯', hikazei: '住民税が非課税の世帯など', hitorioya: 'ひとり親の世帯' };
function supportHtml(c) {
  const list = (index.supports || []).filter(s => (c.supports || []).includes(s.id));
  if (!list.length) return '<p class="hint">この市区町村に住む高校生の通学費の補助は、県・市区町村とも見つかりませんでした（調べ切れていない場合があります）。</p>';
  const li = list.map(s => `<li><a href="${esc(s.source?.url || '#')}" target="_blank">${esc(s.name)}</a>（${s.fiscal_year ? `資料：${esc(s.fiscal_year)}・` : ''}${s.level === 'pref' ? '県' : '市区町村'}・${esc(INCOME[s.income] || s.income_limit || '条件は出典で')}）${s.calc ? '' : `<span class="hint">：推計には使っていません（${esc(s.why || '')}）</span>`}</li>`).join('');
  const n = c.over10_net;
  const after = n && c.over10 ? `<p>補助を引くと、1年10万円以上の人は${num(c.over10)}人 → ${num(n.general)}人（所得の低い世帯・ひとり親の世帯なら${num(n.hikazei)}人）。</p>` : '';
  return `<details open><summary>この市区町村で使える通学費の補助（${list.length}件）</summary><ul>${li}</ul></details>${after}`;
}

function costHtml(meshes) {
  const s = COST.map(() => 0), mode = { bus: 0, rail: 0 };
  let tot = 0;
  for (const m of meshes) {
    if (!(m[4] === 'bus' || m[4] === 'rail') || !m[6]) continue;
    s[COST.indexOf(costBand(m[6]))] += m[3]; tot += m[3]; mode[m[4]] += m[3];
  }
  if (!tot) return '<p class="hint">この市区町村には、運賃まで出せた人がいません。</p>';
  const rows = COST.map((b, i) => s[i] ? `<tr><td><i class="sw" style="background:${b.color}"></i>${b.label}</td><td class="num">${num(s[i])}人</td><td class="num">${pct(s[i], tot)}%</td></tr>` : '').join('');
  return `${bar(Object.fromEntries(s.map((v, i) => [i, v])), tot, COST.map((_, i) => i), i => COST[i].color)}
    <table class="karte">${rows}</table>
    <p class="hint">運賃まで出せた ${num(tot)}人（鉄道 ${num(mode.rail)}人・バス ${num(mode.bus)}人）の分かれ方です。高校生の通学定期で、1年分を買ったときの額です。</p>`;
}

function showMesh(ms) {
  // 選んだ場所を輪で示す
  const m0 = ms[0];
  if (mark) mark.remove();
  mark = L.circle([m0[1], m0[2]], { radius: 300, weight: 3, color: '#111', fill: false, interactive: false }).addTo(map);
  const sec = $('meshSec');
  const r = sec.getBoundingClientRect();
  if (r.top < 0 || r.top > window.innerHeight - 80) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (ms.length === 1) { $('meshInfo').innerHTML = meshHtml(ms[0]); return; }
  const label = { m: '男子の場合', f: '女子の場合' };
  $('meshInfo').innerHTML = '<p class="hint">近くに男子校・女子校があるため、男子と女子で通える高校の候補が変わります（人数は男女の割合で分けた目安）。</p>'
    + ms.map(m => `<h4>${label[String(m[0]).split(':')[1]] || ''}</h4>${meshHtml(m)}`).join('');
}

function meshHtml(m) {
  const [, , , y15, st, sc, year, bus, rail, other, missing, near] = m;
  let html = `<p><b>${DETAIL[st] || st}</b>（この区画の15〜19歳：約${num(y15)}人）</p>`;
  if (sc) html += `<p>通う高校：${esc(sc[0])}（直線で${(sc[1] / 1000).toFixed(1)}km${sc[2] ? `、近いほうから${sc[2] + 1}番目` : ''}）</p>`;
  if (near && sc && near[0] !== sc[0]) html += `<p class="hint">いちばん近い公立高校は${esc(near[0])}（直線で${(near[1] / 1000).toFixed(1)}km）。それより安く通える高校を選んでいます。</p>`;
  if (st === 'bus' && bus) {
    const [one, dep, arr, bdep, barr, routes, lic] = bus;
    // GTFS-RUライセンスの時刻表を使った経路は、発着時刻を出さない（データにも入れていない）
    const times = lic === 'ru'
      ? '<tr><td>行き・帰り</td><td class="num">間に合う便あり（この事業者の時刻表は<a href="https://gtfs-jp.org/GTFS-RUL(ODPT).pdf" target="_blank" rel="noopener">GTFS-RUライセンス</a>のため、時刻は出しません）</td></tr>'
      : `<tr><td>行き</td><td class="num">${fmt(dep)}発 → ${fmt(arr)}着</td></tr>
      <tr><td>帰り</td><td class="num">${fmt(bdep)}発 → ${fmt(barr)}着</td></tr>`;
    html += `<table class="karte">
      <tr><td>片道の運賃</td><td class="num">${num(one)}円</td></tr>
      ${times}
      <tr><td>1年の運賃${bus[7] ? '' : '（推計）'}</td><td class="num"><b>${yen(year)}</b></td></tr></table>
      <p class="hint">路線：${esc((routes || []).join('、'))}<br>${bus[7] && rules.busPass?.[bus[7][0]]
        ? `1年の運賃は、<a href="${esc(rules.busPass[bus[7][0]].url)}" target="_blank" rel="noopener">${esc(rules.busPass[bus[7][0]].label)}</a>です。`
        : `バスの通学定期の値段は時刻表データにないので、片道運賃×${rules.busYear.mid}（地方のバス会社13社の通学定期から求めた倍率。会社によって${rules.busYear.low}〜${rules.busYear.high}倍）で推計しています：${yen(one * rules.busYear.low)}〜${yen(one * rules.busYear.high)}`}</p>`;
  }
  if (st === 'rail' && rail) {
    const [ry, from, to, km, op, hm, sm] = rail;
    html += `<table class="karte">
      <tr><td>鉄道</td><td class="num">${esc(op)}</td></tr>
      <tr><td>乗る駅 → 降りる駅</td><td class="num">${esc(from)} → ${esc(to)}（約${km.toFixed(1)}km）</td></tr>
      <tr><td>家から駅・駅から学校（直線）</td><td class="num">${num(hm)}m ・ ${num(sm)}m</td></tr>
      <tr><td>1年の運賃（推計）</td><td class="num"><b>${yen(ry)}</b></td></tr></table>
      <p class="hint">鉄道の時刻表は多くの事業者でオープンデータになっていないので、便があるかは確かめていません。運賃は、各社の公式の高校生の通学定期の表と、線路の長さから出しています。${(rules.railMonthly || []).includes(op) ? esc({ 'WILLER　TRAINS': '京都丹後鉄道' }[op] || op) + 'の通学定期は1か月の額しか公開されていないので、1年の運賃は1か月定期を12回買う額です。3か月・6か月の定期はこれより安いことがあります。' : ''}</p>`;
  }
  if (m[12] !== undefined) {
    const used = (index.supports || []).filter(s => m[14].includes(s.id)).map(s => s.name);
    html += `<table class="karte"><tr><td>補助を引いた家庭の負担（一般の世帯）</td><td class="num"><b>${yen(m[12])}</b></td></tr>
      <tr><td>同じく、所得の低い世帯・ひとり親の世帯</td><td class="num"><b>${yen(m[13])}</b></td></tr></table>
      <p class="hint">計算に入れた補助：${esc(used.join('、'))}。いくつかの制度を重ねて受けられるかは資料に書かれていないことが多いので、いちばん大きい1つだけを引いています。</p>`;
  }
  if ((st === 'bus' || st === 'rail') && year && dist) html += rankHtml(year);
  if (st === 'rail_other' && other) html += `<p>${esc(other[0])}（${esc(other[1])} → ${esc(other[2])}）で通えそうですが、この会社の高校生の通学定期の値段が公開されていないため、運賃を出せません。</p>`;
  if (st === 'unknown') html += `<p class="hint">歩ける範囲に、時刻表のデータがないバス停・駅が${num(missing)}か所あります。</p>`;
  if (st === 'walk_far') html += '<p class="hint">2km以上離れていますが、いちばん早く着けるバスに乗るより、歩いたほうが早く着きます。自転車で通う人が多い距離です。</p>';
  if (current) html += `<p class="tocard"><a href="./#p=${current.code}/${esc(m[0])}">この場所に住む人として、カードで見る →</a></p>`;
  return html;
}

// 全国の中での位置：この額より高い人の割合と、分布の図（試してみる画面と同じ形）
function rankHtml(year) {
  const k = Math.min(dist.top, Math.floor(year / dist.step));
  let above = 0;
  for (let i = k + 1; i < dist.gross.length; i++) above += dist.gross[i];
  const p = above / dist.known * 100;
  const ptxt = p < 1 ? p.toFixed(2) : p < 10 ? p.toFixed(1) : Math.round(p);
  const per = 10000 / dist.step, nb = 31, bins = new Array(nb).fill(0);
  for (let i = 1; i < dist.gross.length; i++) bins[Math.min(nb - 1, Math.floor(i / per))] += dist.gross[i];
  const me = Math.min(nb - 1, Math.floor(year / 10000));
  const max = Math.max(...bins), w = 100 / nb;
  const bars = bins.map((v, i) => {
    const h = v / max * 56;  // 人数どおりの高さ
    return `<rect x="${(i * w + 0.12).toFixed(2)}" y="${(60 - h).toFixed(2)}" width="${(w - 0.24).toFixed(2)}" height="${h.toFixed(2)}" fill="${i === me ? '#a12a2a' : '#c9cfd6'}"/>`;
  }).join('');
  const x = ((me + 0.5) * w).toFixed(2);
  return `<p class="rank">費用がわかる全国の15〜19歳のうち、この場所より通学費が高い人は <b>${ptxt}%</b></p>
    <div class="hist"><svg viewBox="0 0 100 70" preserveAspectRatio="none" role="img" aria-label="全国の通学費の分布">${bars}<line x1="${x}" x2="${x}" y1="0" y2="60" stroke="#a12a2a" stroke-width="0.25"/><line x1="0" x2="100" y1="60.2" y2="60.2" stroke="#bbb" stroke-width="0.3"/><polygon points="${x},61.5 ${(+x - 1.1).toFixed(2)},69.5 ${(+x + 1.1).toFixed(2)},69.5" fill="#a12a2a"/></svg>
    <div class="axis"><span>0円</span><span>10万円</span><span>20万円</span><span>30万円以上</span></div>
    <p class="hint">全国の分布（費用がかかる人、1万円きざみ。▲がこの場所。高さは人数どおり）</p></div>`;
}

function gapHtml(code) {
  const g = gaps && gaps.cities.find(x => x.code === code);
  if (!g) return '<p class="hint">集計がありません</p>';
  const ops = g.ops.length ? `<p>リポジトリにまだない、おもなバス事業者：${esc(g.ops.join('、'))}</p>` : '';
  return `<table class="karte">
    <tr><td>国のバス停のうち、同じ事業者の時刻表データがないもの</td><td class="num">${num(g.busMissing)}／${num(g.bus)}</td></tr></table>
    ${ops}
    <p class="hint">事業者がGTFSを公開して<a href="https://gtfs-data.jp/" target="_blank">GTFSデータリポジトリ</a>などに登録されると、「判定できない」が減ります。</p>`;
}

function showRules() {
  const r = rules;
  $('rules').innerHTML = `<ul>
    <li>15〜19歳の人口：国土数値情報「500mメッシュ別将来推計人口」の2025年。高校：国土数値情報「学校」の国公立の高校</li>
    <li>直線距離で近い公立高校${r.schoolCands}校と、家の近くの駅から同じ鉄道会社で行ける公立高校（近い順に${r.railExtra || 5}校まで）のうち、いちばん安く通える高校を選ぶ。男子校・女子校（2026年度、全国${r.singleSex}校）は、通えない側の候補から外す。人口に男女の区別がないため、男子の割合を${Math.round(r.maleShare * 1000) / 10}%として分ける。道のり約${r.walkSchoolM / 1000}km以内なら「歩いて通える」</li>
    <li>バス：平日（${r.day.slice(4, 6)}/${r.day.slice(6)}）に、${fmt(r.arriveBy)}までに着き、${fmt(r.backAfter)}以降に出て${fmt(r.homeBy)}までに家に帰れる便を時刻表で調べる。歩くのは時速${(r.speed * 3.6).toFixed(1)}kmで${r.maxWalk}mまで</li>
    <li>鉄道：家から駅まで${r.railHomeKm}km、駅から学校まで${r.railSchoolKm}km以内なら通えるとみる（時刻表がないので便は確かめない）。JRは旅客営業規則、ほかの会社は各社の公式の運賃表から、高校生の通学定期の1年分（6か月×2、それより安い1年定期があればそちら）</li>
    <li>自転車を使わない場合の、公共交通の運賃です。県や市町村の補助を引く前の額です。補助を引いた額は、集めた制度のうち計算できるものを使って出しています（特定の高校だけの制度はその高校に通う場合だけ、額が表などで決まる制度は少なめの額、通学に限らない高校生への定額の手当も含む）（のと鉄道・三陸鉄道は補助後の値段しか公開されていないため、補助後の額）</li>
    <li>時刻表：GTFSデータリポジトリと、自治体などのオープンデータ（<a href="credits.html">出典とライセンス</a>、計算日 ${esc(index.built)}）</li>
  </ul>`;
}

function legend() {
  const c = L.control({ position: 'bottomright' });
  c.onAdd = () => {
    const div = L.DomUtil.create('div', 'legend');
    div.innerHTML = `<details${innerWidth > 800 ? ' open' : ''}><summary><b>1年の運賃（公共交通で通える人）</b></summary>`
      + COST.map(b => `<div><i class="sw" style="background:${b.color}"></i>${b.label}</div>`).join('')
      + GROUP_ORDER.filter(k => k !== 'cost').map(k => `<div><i class="sw" style="background:${STATUS[k].color}"></i>${STATUS[k].label}</div>`).join('')
      + '<div class="hint">点が大きいほど15〜19歳が多い</div></details>';
    L.DomEvent.disableClickPropagation(div);
    return div;
  };
  c.addTo(map);
}
