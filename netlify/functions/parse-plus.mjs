/* =====================================================================
 * netlify/functions/parse-plus.mjs —— 扩展平台解析（服务端聚合通道）
 *
 * 给前端 extractor.js 的「扩展平台」用：YouTube / TikTok / 微博。
 * 这些平台本站自研引擎尚未覆盖，走服务端聚合接口解析。
 * 西瓜视频（ixigua/toutiao）实测聚合接口解析失败，已从支持列表移除。
 * 独立于 L1/L2/L3 三层链路，不写 parse-cache，不改 GitHub Actions 队列，
 * 因此与其它功能零冲突。
 *
 * 上游：gateway.diadi.cn 免费聚合解析（项目 free-api.mjs 同款接口）。
 *   实测可用：B站、YouTube（完整链接与 youtu.be 短链）；抖音/快手/小红书亦可。
 *   该接口有 QPS=1 限制：服务端内存缓存 10 分钟，避免频繁触发。
 * 如需更换接口，只改下面的 API / SECRET 两个常量即可。
 *
 * GET  ?url=<分享链接>          返回 {ok, kind, title, cover, play, images, author, platform}
 * GET  ?url=...&probe=1         只探测不缓存（调试用）
 * ===================================================================== */

const API = 'https://gateway.diadi.cn/api/parse';
const SECRET = '7vpylQoLLCxgaSKIIlsYrFHsCObBWPAup';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function json(status, obj) {
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    },
    body: JSON.stringify(obj)
  };
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* 平台识别：与前端 extractor.js 的 PLATFORMS_PLUS 保持同构 */
const PLAT = {
  youtube:     { name: 'YouTube',     re: /youtube\.com|youtu\.be|yt\.be/i },
  tiktok:      { name: 'TikTok',      re: /tiktok\.com|vt\.tiktok/i },
  weibo:       { name: '微博',         re: /weibo\.com|t\.cn|weibo\.cn/i },
};
function detect(u) {
  const s = String(u || '');
  for (const k in PLAT) if (PLAT[k].re.test(s)) return k;
  return '';
}

/* 内存缓存：同一实例内 10 分钟复用，规避上游 QPS 限制 */
const MEM = new Map();
const TTL = 10 * 60 * 1000;
function memGet(k) {
  const e = MEM.get(k);
  if (e && Date.now() - e.t < TTL) return e.v;
  MEM.delete(k);
  return null;
}
function memSet(k, v) {
  if (MEM.size > 300) MEM.clear();
  MEM.set(k, { t: Date.now(), v });
}

async function callUpstream(url, tries = 3) {
  const u = API + '?app_secret=' + encodeURIComponent(SECRET) + '&url=' + encodeURIComponent(url);
  let last = '';
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 18000);
      let r;
      try {
        r = await fetch(u, { signal: ctl.signal, headers: { 'Accept': 'application/json', 'User-Agent': UA } });
      } finally { clearTimeout(timer); }
      if (!r.ok) throw new Error('上游 HTTP ' + r.status);
      const j = await r.json();
      if (j.code === 0 && j.data) return j.data;
      /* QPS 限流：退避后重试 */
      if (j.code === 50001 && /限制|QPS/i.test(j.message || '')) { last = j.message; await sleep(1200 * (i + 1)); continue; }
      throw new Error(j.message || j.msg || '上游解析失败');
    } catch (e) {
      last = String(e && e.message || e);
      if (i < tries - 1) await sleep(900 * (i + 1));
    }
  }
  throw new Error(last || '上游解析失败');
}

function normalize(d, platform, url) {
  const videos = (d.video || []).filter(Boolean);
  const images = (d.images || []).filter(Boolean);
  if (!videos.length && !images.length) throw new Error('该链接没有取到可下载的图片或视频');
  const title = String(d.text || d.title || '').replace(/\s+/g, ' ').trim().slice(0, 200) ||
    ((PLAT[platform] || {}).name || '扩展平台') + ' 内容';
  const author = d.author && (d.author.nickname || d.author.name) || '';
  return {
    ok: true,
    kind: videos.length ? 'video' : 'image',
    title,
    cover: d.cover || '',
    play: videos[0] || '',
    backupPlay: videos.slice(1, 4),
    images: videos.length ? [] : images,
    author,
    platform,
    platformName: (PLAT[platform] || {}).name || platform,
    via: '扩展解析通道',
    sourceUrl: url,
    ts: new Date().toISOString(),
  };
}

export async function handler(event) {
  const q = event.queryStringParameters || {};
  const url = String(q.url || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return json(200, { ok: false, error: '缺少有效的 url 参数' });
  const platform = detect(url);
  if (!platform) return json(200, { ok: false, error: '不支持的平台' });
  const probe = q.probe === '1';
  try {
    const cached = !probe && memGet(url);
    if (cached) return json(200, Object.assign({}, cached, { fromCache: true }));
    const d = await callUpstream(url);
    const result = normalize(d, platform, url);
    if (!probe) memSet(url, result);
    return json(200, result);
  } catch (e) {
    return json(200, { ok: false, error: String(e && e.message || e), platform, platformName: (PLAT[platform] || {}).name });
  }
}
