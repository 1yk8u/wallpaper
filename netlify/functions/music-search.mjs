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
 *
 * 实测接口（2026-12 可用，无需密钥）：
 *   https://music.163.com/api/search/get/web?s=<词>&type=1&limit=N
 * 说明：只做"歌名 → 网易云 id"的桥接，音频/封面仍由本站既有链路落地到同源仓库，
 *       页面无第三方音频直链。版权归各平台与权利人，仅供个人试听收藏。
 * ===================================================================== */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const H = { 'User-Agent': UA, 'Referer': 'https://music.163.com/', 'Accept': 'application/json' };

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

async function search(q, limit) {
  const url = 'https://music.163.com/api/search/get/web?s=' + encodeURIComponent(q) +
    '&type=1&offset=0&limit=' + limit;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 14000);
  let r;
  try { r = await fetch(url, { signal: ctl.signal, headers: H }); }
  finally { clearTimeout(timer); }
  if (!r.ok) throw new Error('搜索接口 HTTP ' + r.status);
  const j = await r.json();
  const songs = (j && j.result && j.result.songs) || [];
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

export async function handler(event) {
  const q0 = String((event.queryStringParameters || {}).q || '').trim();
  const limit = Math.min(20, Math.max(1, parseInt((event.queryStringParameters || {}).limit, 10) || 8));
  const q = cleanQuery(q0);
  if (!q) return json(200, { ok: false, error: '没识别出歌名，请直接输入歌名或歌手' });
  try {
    const songs = await search(q, limit);
    if (!songs.length) return json(200, { ok: false, error: '没找到匹配的歌曲，换个关键词试试', query: q });
    return json(200, { ok: true, query: q, songs, best: songs[0] });
  } catch (e) {
    return json(200, { ok: false, error: String(e && e.message || e), query: q });
  }
}
