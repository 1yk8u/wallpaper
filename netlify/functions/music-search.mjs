/* =====================================================================
 * netlify/functions/music-search.mjs —— 跨平台搜歌（服务端）
 *
 * 目的：让音乐解析不再只能贴「网易云 / 汽水」链接。
 *   输入任意歌名 / 歌手 / QQ音乐·酷狗·咪咕·Apple Music 分享口令，
 *   服务端用网易云官方搜索接口匹配出最相似的歌，返回一个标准网易云
 *   song id；前端据此走现有的网易云链路（官方外链试听 + 自家仓库代抓）。
 *
 *   GET ?q=歌名          → 搜歌
 *   GET ?q=...&limit=8   → 返回多个候选
 *   GET ?q=...&debug=1   → 附带各上游诊断信息（排障用）
 *
 * 上游：music.163.com 官方搜索接口，无需密钥。
 *   Netlify 函数跑在海外 IP，网易云会按地区返回空结果，
 *   因此带国内 X-Real-IP / X-Forwarded-For 头，并准备多个接口兜底。
 * 说明：只做"歌名 → 网易云 id"的桥接，音频/封面仍由本站既有链路落地到同源仓库，
 *       页面无第三方音频直链。版权归各平台与权利人，仅供个人试听收藏。
 * ===================================================================== */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
/* 国内 IP 头：绕过网易云对海外出口的地区限制 */
const CN_IP = '211.161.244.70';
const H = {
  'User-Agent': UA,
  'Referer': 'https://music.163.com/',
  'Accept': 'application/json',
  'X-Real-IP': CN_IP,
  'X-Forwarded-For': CN_IP,
  'Client-IP': CN_IP,
  'Cookie': 'appver=2.0.2; os=pc; NMTID=' + Math.random().toString(36).slice(2, 18)
};

function json(status, obj) {
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=600'
    },
    body: JSON.stringify(obj)
  };
}

/* 从分享口令/链接里提取纯搜索词：去掉链接、书名号外的噪音词 */
function cleanQuery(raw) {
  let s = String(raw || '');
  s = s.replace(/https?:\/\/\S+/gi, ' ');           // 去链接
  const title = s.match(/《([^》]{1,80})》/);         // 优先书名号里的歌名
  if (title) return title[1].trim();
  s = s.replace(/分享|歌曲|单曲|来自|网易云音乐|QQ音乐|酷狗音乐|咪咕音乐|汽水音乐|复制链接|打开|听|发现|音乐|[《》【】]/g, ' ');
  s = s.replace(/[，,。.!！?？:：;；\-—_|/\\()（）"'"']/g, ' ');
  return s.replace(/\s+/g, ' ').trim().slice(0, 80);
}

/* 多个网易云官方搜索接口，逐个兜底 */
function upstreams(q, limit) {
  const s = encodeURIComponent(q);
  return [
    { name: 'web',   url: `https://music.163.com/api/search/get/web?s=${s}&type=1&offset=0&limit=${limit}` },
    { name: 'get',   url: `https://music.163.com/api/search/get?s=${s}&type=1&offset=0&limit=${limit}` },
    { name: 'cloud', url: `https://music.163.com/api/cloudsearch/pc?s=${s}&type=1&offset=0&limit=${limit}` },
    { name: 'www',   url: `https://music.163.com/api/search/get/web?s=${s}&type=1&limit=${limit}&csrf_token=` },
  ];
}

function toSongs(j) {
  const songs = (j && j.result && (j.result.songs || j.result.songList)) ||
                (j && j.data && j.data.songs) || [];
  return songs.map(x => {
    const ar = (x.artists || x.ar || []).map(a => a.name).filter(Boolean).join(' / ');
    const cover = (x.album && (x.album.picUrl || x.album.artwork)) || x.picUrl || '';
    return {
      id: String(x.id),
      title: String(x.name || ''),
      artist: ar,
      album: (x.album && x.album.name) || '',
      cover: String(cover),
      /* 前端拿这个链接走现有 parse → 官方外链试听 + 自家代抓入库 */
      url: 'https://music.163.com/song?id=' + x.id,
      music163Url: 'https://music.163.com/song?id=' + x.id
    };
  }).filter(x => x.id && x.title);
}

async function tryOne(up) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(up.url, { signal: ctl.signal, headers: H });
    const txt = await r.text();
    let j = null;
    try { j = JSON.parse(txt); } catch (_) { /* 非 JSON */ }
    const songs = toSongs(j);
    return { name: up.name, status: r.status, count: songs.length, songs, peek: txt.slice(0, 160) };
  } catch (e) {
    return { name: up.name, status: 0, count: 0, songs: [], peek: String(e && e.message || e).slice(0, 120) };
  } finally { clearTimeout(timer); }
}

export async function handler(event) {
  const qp = event.queryStringParameters || {};
  const q0 = String(qp.q || '').trim();
  const debug = qp.debug === '1';
  const limit = Math.min(20, Math.max(1, parseInt(qp.limit, 10) || 8));
  const q = cleanQuery(q0);
  if (!q) return json(200, { ok: false, error: '没识别出歌名，请直接输入歌名或歌手' });
  const diag = [];
  let songs = [];
  for (const up of upstreams(q, limit)) {
    const r = await tryOne(up);
    if (debug) diag.push({ name: r.name, status: r.status, count: r.count, peek: r.peek });
    if (r.songs.length) { songs = r.songs; if (!debug) break; }
  }
  if (!songs.length) {
    return json(200, Object.assign({ ok: false, error: '没找到匹配的歌曲，换个关键词试试', query: q },
      debug ? { diag } : {}));
  }
  return json(200, Object.assign({ ok: true, query: q, songs, best: songs[0] },
    debug ? { diag } : {}));
}
