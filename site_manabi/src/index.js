// 「まなびの運賃」：静的アセットを返し、/api/contact だけ問い合わせを Discord の Webhook へ送る。
// /api/visit・/api/count：使った人の数（1つのブラウザで1人。ブラウザが作るランダムな番号だけを保存し、個人の情報は持たない）
// Webhook の URL は秘密の値（npx wrangler secret put DISCORD_WEBHOOK）。コードにもリポジトリにも置かない。
import { DurableObject } from 'cloudflare:workers';

const MAX = { kind: 40, message: 2000, reply: 200, page: 300 };

// 使った人の数。番号の一覧は1つの Durable Object（SQLite）に置くので、同時に来ても数え漏れや二重に数えることがない。
// 保存するのは、ブラウザが作ったランダムな番号と、初めて来た日（日付だけ）。
export class Counter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, day INTEGER)');
  }
  visit(id) {
    this.ctx.storage.sql.exec('INSERT OR IGNORE INTO seen (id, day) VALUES (?, ?)', id, Math.floor(Date.now() / 86400000));
    return this.count();
  }
  count() {
    return this.ctx.storage.sql.exec('SELECT COUNT(*) AS n FROM seen').one().n;
  }
}

const counter = (env) => env.COUNTER.get(env.COUNTER.idFromName('users'));

async function visit(request, env) {
  let f;
  try { f = await request.json(); } catch { return json(400, { ok: false }); }
  const id = String(f.id || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return json(400, { ok: false });
  return json(200, { ok: true, count: await counter(env).visit(id) });
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

async function contact(request, env) {
  if (!env.DISCORD_WEBHOOK) return json(503, { ok: false, error: 'not_configured' });
  let f;
  try { f = await request.json(); } catch { return json(400, { ok: false, error: 'bad_request' }); }
  if (f.website) return json(200, { ok: true });  // 人には見えない欄に入力があれば、機械の送信とみなして捨てる
  const pick = (k) => String(f[k] || '').trim().slice(0, MAX[k]);
  const kind = pick('kind'), message = pick('message'), reply = pick('reply'), page = pick('page');
  if (message.length < 5) return json(400, { ok: false, error: 'too_short' });
  const content = [
    `**まなびの運賃 問い合わせ**（${kind || '種類なし'}）`,
    message,
    reply ? `返信先：${reply}` : '返信先：なし',
    page ? `見ていたページ：${page}` : '',
  ].filter(Boolean).join('\n').slice(0, 1990);
  const r = await fetch(env.DISCORD_WEBHOOK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),  // @everyone などで通知を鳴らさせない
  });
  return r.ok ? json(200, { ok: true }) : json(502, { ok: false, error: 'send_failed' });
}

// 共有された例（/?p=市区町村コード/区画）：SNSの読み取りに、その例の地域と1年の運賃を題名で、区分の画像で見せる。
// 区分は sim.js の BANDS と同じ。画像は tools/make_ogp_bands.py で作った og/band-<区分>.png
const KIND = { walk: 'free', walk_far: 'free', bus: 'paid', rail: 'paid', bus_nofare: 'nofare', rail_other: 'nofare' };
const band = (st, year) => {
  const k = KIND[st] || 'cannot';
  if (k !== 'paid') return k;
  return year < 30000 ? 'c3' : year < 50000 ? 'c5' : year < 100000 ? 'c10' : year < 200000 ? 'c20' : 'c99';
};
const man = (v) => (v >= 10000 ? `${(v / 10000).toFixed(1).replace(/\.0$/, '')}万円` : `${Math.round(v).toLocaleString('ja-JP')}円`);

async function shared(request, env, p) {
  const m = p.match(/^(\d{5})\/([\d:mf]+)$/);
  const page = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
  if (!m) return page;
  const asset = async (path) => {
    const r = await env.ASSETS.fetch(new Request(new URL(path, request.url)));
    return r.ok ? r.json() : null;
  };
  const [city, over] = await Promise.all([asset(`/data/commute/${m[1]}.json`), asset('/data/commute/overview.json')]);
  const row = city && city.meshes.find((x) => String(x[0]) === m[2]);
  const name = over && over.names && over.names[m[1]];
  if (!row || !name) return page;
  const [, , , , st, , year] = row;
  const net = row[12];
  const k = band(st, year || 0);
  let say;
  if (k === 'free') say = '歩いて通える距離で、定期券はいりません';
  else if (k === 'nofare') say = '公共交通で通えるけれど、運賃のデータがありません';
  else if (k === 'cannot') say = '時刻表のデータでは判定できません';
  else say = `1年の運賃は ${man(year)}（推計）` + (net !== null && net !== undefined && net < year ? `、補助を引くと ${man(net)}` : '');
  const title = `${name}の15〜19歳の例：${say}｜まなびの運賃`;
  const desc = `${name}に住む15〜19歳が、近くの公立高校に公共交通で通う例です。${say}。全国の時刻表と運賃のオープンデータから推計しています。`;
  const image = new URL(`/og/band-${k}.png`, request.url).href;
  const set = (v) => ({ element(e) { e.setAttribute('content', v); } });
  return new HTMLRewriter()
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:image"]', set(image))
    .on('meta[property="og:url"]', set(new URL(`/?p=${m[1]}/${m[2]}`, request.url).href))
    .transform(page);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/visit') {
      if (request.method !== 'POST') return json(405, { ok: false, error: 'method' });
      return visit(request, env);
    }
    if (url.pathname === '/api/count') return json(200, { ok: true, count: await counter(env).count() });
    if (url.pathname === '/api/contact') {
      if (request.method !== 'POST') return json(405, { ok: false, error: 'method' });
      return contact(request, env);
    }
    if ((url.pathname === '/' || url.pathname === '/index.html') && url.searchParams.has('p')) return shared(request, env, url.searchParams.get('p'));
    return env.ASSETS.fetch(request);
  },
};
