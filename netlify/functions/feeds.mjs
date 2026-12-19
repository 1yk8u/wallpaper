/* =====================================================================
 * netlify/functions/feeds.mjs —— 外部壁纸图源聚合接口（服务端）
 *
 * 画廊「图库」分类的数据源。浏览器直连这些站点会遇到 CORS / 无清单接口，
 * 所以统一在服务端聚合，返回本站统一 item 结构，前端零配置直接用。
 *
 * 已接入的公开图源（全部免密钥、2026-12 实测可用）：
 *   ?source=bing     必应每日壁纸（近 8 天，含版权标题，可切市场）
 *   ?source=unsplash Unsplash 精选（内置高质量图集，稳定不失效）
 *   ?source=picsum   Lorem Picsum（Unsplash 摄影图，按页随机）
 *   ?source=all      以上全部合并（默认）
 *
 * 参数：
 *   source  bing|unsplash|picsum|all   默认 all
 *   page    页码，从 1 开始（picsum 支持翻页，其它源内置集合）
 *   mkt     必应市场，默认 zh-CN（可 en-US / ja-JP 等）
 *
 * 返回：{ items:[{id,title,cat,kind,url,thumb,src,source,site,author,date}], source, page, updated }
 * 说明：thumbs 用各站点的缩略参数，大图 URL 直链；下载沿用本站 downloadSmart。
 * 版权：图片版权归各平台/摄影师所有，仅作浏览与学习用途。
 * ===================================================================== */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const H = { 'User-Agent': UA, 'Accept': 'application/json,*/*' };

function json(status, obj, extra) {
  return {
    statusCode: status,
    headers: Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=1800, s-maxage=3600'
    }, extra || {}),
    body: JSON.stringify(obj)
  };
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getText(url, ms = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: H });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

/* ---------- 必应每日壁纸 ---------- */
async function feedBing(page, mkt) {
  const n = 8;
  const idx = Math.max(0, (page - 1) * n);
  const api = 'https://cn.bing.com/HPImageArchive.aspx?format=js&idx=' + idx +
    '&n=' + n + '&mkt=' + encodeURIComponent(mkt || 'zh-CN');
  const j = JSON.parse(await getText(api));
  const base = 'https://cn.bing.com';
  return (j.images || []).map((im, i) => {
    const urlbase = im.urlbase || (im.url || '').split('&')[0];
    const url = /^https?:\/\//i.test(urlbase) ? urlbase : base + urlbase;
    const copyright = String(im.copyright || '').replace(/\s*\(©.*$/s, '').trim();
    return {
      id: 'bing_' + (im.startdate || (idx + i)),
      title: im.title || copyright || '必应每日壁纸',
      cat: '必应壁纸',
      kind: 'image',
      url: url + '_1920x1080.jpg',
      /* 必应不支持 _480x270（404）；_400x240 是官方支持的缩略尺寸 */
      thumb: url + '_400x240.jpg',
      src: 'feed', source: 'bing', site: 'Bing',
      author: String(im.copyright || '').match(/\(©\s*([^)]+)\)/)?.[1] || '',
      date: im.enddate ? String(im.enddate).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') : ''
    };
  }).filter(x => x.url);
}

/* ---------- Unsplash 精选（内置稳定图集，避免依赖不稳定的随机接口） ---------- */
const UNSPLASH_IDS = [
  'photo-1500534623283-312aade485b7', 'photo-1470071459604-3b5ec3a7fe05',
  'photo-1507525428034-b723cf961d3e', 'photo-1519681393784-d120267933ba',
  'photo-1441974231531-c6227db76b6e', 'photo-1470252649378-9c29740c9fa8',
  'photo-1500530855697-b586d89ba3ee', 'photo-1493246507139-91e8fad9978e',
  'photo-1469474968028-56623f02e42e', 'photo-1518173946687-a4c8892bbd9f',
  'photo-1433086966358-54859d0ed716', 'photo-1447752875215-b2761acb3c5d',
  'photo-1472214103451-9374bd1c798e', 'photo-1426604966848-d7adac402bff',
  'photo-1465146344425-f00d5f5c8f07', 'photo-1476231682828-37e571bc172f',
  'photo-1475924156734-496f6cac6ec1', 'photo-1458668383970-8ddd3927deed',
  'photo-1482938289607-e9573fc25ebb', 'photo-1490750967868-88aa4486c946',
  'photo-1502082553048-f009c37129b9', 'photo-1497436072909-60f360e1d4b1',
  'photo-1448375240586-882707db888b', 'photo-1501785888041-af3ef285b470'
];
function feedUnsplash(page) {
  const per = 12;
  const start = ((Math.max(1, page) - 1) * per) % UNSPLASH_IDS.length;
  const ids = [];
  for (let i = 0; i < per; i++) ids.push(UNSPLASH_IDS[(start + i) % UNSPLASH_IDS.length]);
  return ids.map((id, i) => ({
    id: 'uns_' + id,
    title: 'Unsplash 精选 ' + (start + i + 1),
    cat: 'Unsplash',
    kind: 'image',
    url: 'https://images.unsplash.com/' + id + '?auto=format&fit=crop&w=1920&q=85',
    thumb: 'https://images.unsplash.com/' + id + '?auto=format&fit=crop&w=480&q=60',
    src: 'feed', source: 'unsplash', site: 'Unsplash',
    author: 'Unsplash', date: ''
  }));
}

/* ---------- Lorem Picsum ---------- */
async function feedPicsum(page) {
  const p = Math.max(1, page);
  const j = JSON.parse(await getText('https://picsum.photos/v2/list?page=' + p + '&limit=24'));
  return (Array.isArray(j) ? j : []).map(x => ({
    id: 'pic_' + x.id,
    title: 'Picsum #' + x.id + (x.author ? ' · ' + x.author : ''),
    cat: 'Picsum',
    kind: 'image',
    url: 'https://picsum.photos/id/' + x.id + '/1920/' + Math.round(1920 * (x.height / x.width || 0.66)),
    thumb: 'https://picsum.photos/id/' + x.id + '/480/320',
    src: 'feed', source: 'picsum', site: 'Picsum',
    author: x.author || '', date: ''
  })).filter(x => x.url);
}

export async function handler(event) {
  const q = event.queryStringParameters || {};
  const source = String(q.source || 'all').toLowerCase();
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const mkt = String(q.mkt || 'zh-CN');
  try {
    let items = [];
    const tasks = [];
    if (source === 'all' || source === 'bing') tasks.push(['bing', () => feedBing(page, mkt)]);
    if (source === 'all' || source === 'unsplash') tasks.push(['unsplash', () => Promise.resolve(feedUnsplash(page))]);
    if (source === 'all' || source === 'picsum') tasks.push(['picsum', () => feedPicsum(page)]);

    /* 并行抓取，单个源失败不影响其它源（降级：返回已成功的源） */
    const results = await Promise.all(tasks.map(async ([name, fn]) => {
      try { return { name, items: await fn() }; }
      catch (e) { return { name, items: [], error: String(e && e.message || e) }; }
    }));
    results.forEach(r => { items = items.concat(r.items); });
    const errors = results.filter(r => r.error).map(r => r.name + ':' + r.error);

    if (!items.length) return json(502, { items: [], error: '所有图源均不可用', detail: errors });
    return json(200, {
      items, source, page,
      updated: new Date().toISOString(),
      partial: errors.length ? errors : undefined
    });
  } catch (e) {
    return json(200, { items: [], error: String(e && e.message || e) });
  }
}
