'use strict';
/* =====================================================================
 * extractor.js —— 自研单链接解析（图片 / 视频 / 音乐路由）
 *
 * 三层链路，全部自研、零第三方：
 *   L1 本机 memo（localStorage，7 天，重复链接秒出）
 *   L2 自家仓库缓存（data/parse-cache.json，经 api.github.com 读取）
 *   L3 自家中转（repository_dispatch → GitHub Actions 代抓 → 轮询取回）
 * ===================================================================== */

const PLATFORMS = {
  x:          { name: 'X',      test: /(?:^|\.|\/)(?:x\.com|twitter\.com|fxtwitter\.com|fixupx\.com|vxtwitter\.com|twimg\.com|t\.co)(?:\/|$)/i, channel: 'x-only' },
  douyin:     { name: '抖音',   test: /douyin\.com|iesdouyin\.com|douyinapp/i },
  kuaishou:   { name: '快手',   test: /kuaishou\.com|chenzhongtech|gifshow\.com|kuaishouapp/i },
  bilibili:   { name: '哔哩哔哩', test: /bilibili\.com|b23\.tv|bilibili\.tv/i },
  xiaohongshu:{ name: '小红书', test: /xiaohongshu\.com|xhslink\.com|xhscdn/i },
};
/* 扩展平台：本站自研引擎未覆盖，走服务端聚合通道 parse-plus.mjs。
 * 与 netlify/functions/parse-plus.mjs 的 PLAT 表保持同构。 */
/* 只保留实测稳定可用的平台：YouTube / TikTok / 微博。
 * 西瓜视频（ixigua/toutiao）实测聚合接口解析失败、本站也无自研通道，已移除。 */
const PLATFORMS_PLUS = {
  youtube:     { name: 'YouTube',   test: /youtube\.com|youtu\.be|yt\.be/i },
  tiktok:      { name: 'TikTok',    test: /tiktok\.com|vt\.tiktok/i },
  weibo:       { name: '微博',       test: /weibo\.com|weibo\.cn|t\.cn/i },
};
function detectPlatformPlus(u) {
  const s = String(u || '');
  for (const k in PLATFORMS_PLUS) {
    if (PLATFORMS_PLUS[k].test.test(s)) return Object.assign({ key: k }, PLATFORMS_PLUS[k]);
  }
  return null;
}
function detectPlatform(u) {
  const s = String(u || '').toLowerCase();
  for (const k in PLATFORMS) {
    const p = PLATFORMS[k];
    if (p.test.test(s)) return Object.assign({ key: k }, p);
  }
  return null;
}

/* ---------- 缓存键：必须与 scripts/parse-queue.mjs 逐字节一致 ---------- */
function parseCacheKey(u) {
  /* 与后端 cacheKey 同构：先净化链接，避免整段口令 / 编码尾巴污染缓存键 */
  let s = String(u || '').trim();
  try { if (typeof extractURL === 'function') s = extractURL(s) || s; } catch (e) {}
  const raw = s.toLowerCase();
  const ne = raw.match(/(?:music\.)?163\.com\/[^\s]*[?&]id=(\d{4,14})/);
  if (ne) return 'netease:' + ne[1];
  /* 163cn.tv 短链：与 parser/music.mjs 同构，键用短码（小写） */
  const sb = raw.match(/(?:163cn\.tv|163cn\.com)\/([a-z0-9]{5,12})/);
  if (sb) return 'netease:s:' + sb[1];
  /* 汽水两种分享形态：track_id=（数字）与 /s/<短码>（键统一小写） */
  if (/qishui|music\.douyin\.com/.test(raw)) {
    const tr = raw.match(/track_id=(\d{10,20})/);
    if (tr) return 'qishui:' + tr[1];
    const qs = raw.match(/qishui\.douyin\.com\/(?:song|s)\/([a-z0-9]{6,20})/);
    if (qs) return 'qishui:' + qs[1];
  }
  /* X / 推特：与 parser/xmedia.mjs 的 xCacheKey 同构，按推文 ID 归一 */
  if (/(?:^|\.|\/)(?:x\.com|twitter\.com|fxtwitter\.com|fixupx\.com|vxtwitter\.com|twimg\.com|t\.co)(?:\/|$)/.test(raw)) {
    const st = raw.match(/(?:status|statuses)\/(\d{5,25})/);
    if (st) return 'x:' + st[1];
    const md = raw.match(/(?:pbs|video)\.twimg\.com\/(?:media|amplify_video|ext_tw_video_thumb)\/([a-z0-9_-]{5,60})/);
    if (md) return 'x:media:' + md[1].toLowerCase();
    return 'x:' + raw.replace(/^https?:\/\//, '').split(/[?&#]/)[0].replace(/\/+$/, '');
  }
  return raw
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[?&#]/)[0]
    .replace(/\/+$/, '');
}

/* ---------- L1 本机 memo ---------- */
const MEMO_KEY = 'wp_parse_memo_v1';
function memoRead() {
  try {
    const m = JSON.parse(localStorage.getItem(MEMO_KEY) || '{}');
    const now = Date.now();
    const out = {};
    for (const k in m) if (m[k] && now - (m[k].at || 0) < 7 * 864e5) out[k] = m[k];
    return out;
  } catch (e) { return {}; }
}
function memoPut(url, result) {
  try {
    const m = memoRead();
    const keys = Object.keys(m);
    if (keys.length >= 40) keys.sort((a, b) => (m[a].at || 0) - (m[b].at || 0)).slice(0, keys.length - 39).forEach(k => delete m[k]);
    m[parseCacheKey(url)] = {
      kind: result.kind,
      title: result.title || '', cover: result.cover || '',
      images: (result.images || []).slice(0, 30),
      play: result.play || '',
      /* X 卡片字段一并缓存，命中本机时头像/作者/推文不丢 */
      channel: result.channel || '',
      xAuthor: result.xAuthor || '', xHandle: result.xHandle || '',
      xText: result.xText || '', xCreated: result.xCreated || '', xAvatar: result.xAvatar || '',
      xPhotos: result.xPhotos || 0, xVideos: result.xVideos || 0,
      at: Date.now(),
    };
    localStorage.setItem(MEMO_KEY, JSON.stringify(m));
  } catch (e) { /* 满了/隐私模式都无所谓 */ }
}
function memoGet(url) {
  const e = memoRead()[parseCacheKey(url)];
  if (!e) return null;
  if (e.kind === 'images' && e.images && e.images.length) return e;
  if (e.kind === 'video' && e.play) return e;
  return null;
}

/* ---------- L2 自家仓库缓存（三通道竞速 + 会话内复用） ----------
 * 旧实现串行先打 api.github.com：手机上常 30s+，匿名接口还会 403 限流，
 * 而超时只有 8 秒 —— 结果就是每次解析都永久卡在「查自家缓存…」。
 * 现在三路同时发，谁先成就用谁；600KB 的缓存一次会话只下一次。
 *   ① 同源 Pages：无跨域、无鉴权，最快（可能比仓库晚 1~2 分钟）
 *   ② raw.githubusercontent：实时 CDN
 *   ③ api.github.com + PAT：最实时、最慢，兜底
 * ------------------------------------------------------------------ */
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_SESSION_KEY = 'wp_parse_cache_v1';
let CACHE_BUF = null, CACHE_AT = 0, CACHE_INFLIGHT = null;

function ghCfg() {
  return (typeof WPGH !== 'undefined' && WPGH.cfg) ? WPGH.cfg : null;
}
function cacheFromSession() {
  try {
    const o = JSON.parse(sessionStorage.getItem(CACHE_SESSION_KEY) || 'null');
    if (o && o.at && Date.now() - o.at < CACHE_TTL && o.entries) return o.entries;
  } catch (e) {}
  return null;
}
function cacheToSession(entries) {
  try { sessionStorage.setItem(CACHE_SESSION_KEY, JSON.stringify({ at: Date.now(), entries: entries })); }
  catch (e) { /* 隐私模式 / 配额满：只留内存 */ }
}
async function fetchCacheJSON(url, init, ms) {
  const r = await withTimeout(fetch(url, init), ms, '缓存读取超时');
  if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 0));
  return await r.json();
}
/* 多通道竞速：第一个成功即返回，后续成功仍会刷新内存里较新的那份 */
async function raceCache(chans) {
  return new Promise(resolve => {
    let left = chans.length, done = false;
    chans.forEach(run => run().then(j => {
      if (!j || !j.entries) return;
      if (!CACHE_BUF || String(j.updated || '') >= String(CACHE_BUF.updated || '')) {
        CACHE_BUF = j; CACHE_AT = Date.now(); cacheToSession(j.entries);
      }
      if (!done) { done = true; resolve(CACHE_BUF.entries); }
    }).catch(() => {}).finally(() => { if (--left === 0 && !done) resolve(null); }));
  });
}
async function loadCache(force, ms) {
  if (!force && CACHE_BUF && CACHE_AT && Date.now() - CACHE_AT < CACHE_TTL) return CACHE_BUF.entries;
  if (!force) {
    const s = cacheFromSession();
    if (s) { CACHE_BUF = { entries: s }; CACHE_AT = Date.now(); return s; }
  }
  if (CACHE_INFLIGHT && !force) return CACHE_INFLIGHT;
  const cfg = ghCfg(), bust = Date.now();
  const chans = [
    () => fetchCacheJSON('data/parse-cache.json?t=' + bust, { cache: 'no-store' }, ms),
  ];
  if (cfg) chans.push(() => fetchCacheJSON(
    'https://raw.githubusercontent.com/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) +
    '/' + encodeURIComponent(cfg.branch) + '/data/parse-cache.json?t=' + bust, { cache: 'no-store' }, ms));
  if (cfg && cfg.pat) chans.push(() => fetchCacheJSON(
    'https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) +
    '/contents/data/parse-cache.json?ref=' + encodeURIComponent(cfg.branch) + '&t=' + bust,
    { cache: 'no-store', headers: { 'Accept': 'application/vnd.github.raw', 'Authorization': 'Bearer ' + cfg.pat } }, ms));

  const job = raceCache(chans);
  CACHE_INFLIGHT = job.finally(() => { CACHE_INFLIGHT = null; });
  return CACHE_INFLIGHT;
}
async function serverCacheGet(key, opt) {
  opt = opt || {};
  /* 20 秒下限：手机网络慢也不能像旧版那样 8 秒就判死 */
  const entries = await loadCache(false, Math.max(opt.ms || 0, 20000));
  return (entries && entries[key]) || null;
}

/* ---------- L3 轻量单条结果（data/parsed/<hash>.json，<2KB） ----------
 * 中转每抓完一条就单独写一个小文件，轮询只读它，不再反复下 600KB 总缓存。
 * 文件名与 scripts/parse-queue.mjs 的 sha256(key).slice(0,16) 逐字节一致。
 * ------------------------------------------------------------------ */
async function parsedPath(key) {
  const h = await sha256Hex(key);
  return 'data/parsed/' + h.slice(0, 16) + '.json';
}
const tsOf = (j) => Date.parse((j && j.ts) || '') || 0;
async function lightResultGet(key, ms, since) {
  const cfg = ghCfg();
  const p = await parsedPath(key), bust = Date.now();
  ms = ms || 12000;
  const chans = [];
  /* api.github.com 是唯一实时的通道（~1s）；raw CDN 有几分钟旧缓存，
   * 同源 Pages 更慢更滞后 —— 不能「谁先返回用谁」，否则旧结果会盖掉新的。 */
  if (cfg && cfg.pat) chans.push({ rt: true, run: () => fetchCacheJSON(
    'https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) +
    '/contents/' + p + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + bust,
    { cache: 'no-store', headers: { 'Accept': 'application/vnd.github.raw', 'Authorization': 'Bearer ' + cfg.pat } }, ms) });
  if (cfg) chans.push({ rt: false, run: () => fetchCacheJSON(
    'https://raw.githubusercontent.com/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) +
    '/' + encodeURIComponent(cfg.branch) + '/' + p + '?t=' + bust, { cache: 'no-store' }, ms) });
  chans.push({ rt: false, run: () => fetchCacheJSON(p + '?t=' + bust, { cache: 'no-store' }, ms) });

  return new Promise(resolve => {
    let done = false, best = null, settled = 0;
    const finish = () => { if (!done) { done = true; resolve(best); } };
    chans.forEach(c => c.run().then(j => {
      if (j && typeof j === 'object' && (!best || tsOf(j) > tsOf(best))) best = j;
      /* 拿到本次写入的结果就立刻交卷 */
      if (!done && since && j && tsOf(j) >= since - 15000) { done = true; resolve(j); return; }
      /* 实时通道回话后只再等 1 秒给快的备胎，绝不陪 Pages 耗 */
      if (c.rt) setTimeout(finish, 1000);
    }).catch(() => { if (c.rt) setTimeout(finish, 1000); })
      .finally(() => { if (++settled === chans.length) finish(); }));
    setTimeout(finish, 8000);   /* 绝对兜底，保证每轮不会挂死 */
  });
}

/* ---------- L3 自家中转：寄单 + 轮询 ---------- */
async function relayDispatch(url, key) {
  const cfg = WPGH.cfg;
  let r;
  try {
    r = await withTimeout(fetch(
      'https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) + '/dispatches', {
        method: 'POST',
        headers: { 'Accept': 'application/vnd.github+json', 'Authorization': 'Bearer ' + cfg.pat },
        body: JSON.stringify({ event_type: 'parse-request', client_payload: { url: url, key: key } }),
      }), 30000, '派单超时');
  } catch (e) {
    /* 手机网络抖动时响应慢，但 GitHub 往往已经收到派单并跑起了 Actions。
     * 这类「软失败」不能当失败处理，继续轮询照样能拿到结果。 */
    const soft = new Error('派单响应慢（可能已寄出，继续等仓库结果）');
    soft.soft = true;
    throw soft;
  }
  if (r.status !== 204) throw new Error('派单失败 HTTP ' + r.status + '（令牌可能已失效）');
}
async function relayPoll(key, since, onTick) {
  const t0 = Date.now();
  /* 快通道通常 20~30 秒出结果。前 20 轮每轮 1 秒密集轮询，
   * 结果一落库立刻发现（旧版固定 sleep 3 秒，白等 2 秒）。
   * 慢通道兜底：之后放慢到 3 秒，总时长仍覆盖约 2 分钟。 */
  for (let i = 0; i < 60; i++) {
    /* 先立即查一次再等：结果若已秒出就不白等第一秒；之后前 20 轮 1 秒密集轮询 */
    if (i > 0) await sleep(i < 20 ? 1000 : 3000);
    let e = await lightResultGet(key, 12000, since);  /* 只读单条小文件，按 ts 取最新 */
    if (!e && i % 10 === 9) {             /* 三通道全不通时，偶尔刷一次总缓存兜底 */
      const entries = await loadCache(true, 15000);
      e = (entries && entries[key]) || null;
    }
    if (e) {
      const ts = Date.parse(e.ts || '') || 0;
      if (ts >= since - 15000) {
        /* 轻量文件是 {key, ok, data}；总缓存兜底是 entry 本身。
         * 这里统一解包成结果对象，renderExtract 才拿得到 kind/images/play。 */
        return (e.ok && e.data) ? e.data : e;
      }
    }
    if (onTick) onTick(i + 1, Math.round((Date.now() - t0) / 1000));
  }
  return null;
}

/* ---------- 状态与结果渲染 ---------- */
function exStatus(text, kind) {
  const el = $id('ex-status');
  if (!el) return;
  if (!text) { el.className = 'ex-status hidden'; el.textContent = ''; return; }
  el.className = 'ex-status' + (kind ? ' ' + kind : '');
  el.textContent = text;
}
function exResultHTML(r, plat) {
  const title = esc(r.title || (plat ? plat.name + ' 内容' : '解析结果'));
  /* 自家仓库里的文件名常带 # / ? / 中文，直接塞进 src 会被当成锚点/查询截断 → 全 404。
   * mediaOf()（app.js）做 encodeURI + %23/%3F 转义，绝对 URL 原样返回。 */
  const mu = (u) => (typeof mediaOf === 'function') ? mediaOf(u) : String(u || '');
  const raw = mu;
  /* 第三方图片直链（pbs.twimg / v3-kefu.douyinvod / 小红书 CDN 等）国内大多连不上，
   * 解析预览会空白。走 images.weserv.nl 开源图片网关中转：只代理 http(s) 外链，
   * 自家同源相对路径原样返回。注意：网关只用于「预览显示」；「存入壁纸库」仍是服务端抓字节存同源文件。 */
  const IMG_PROXY = 'https://images.weserv.nl/?url=';
  const muImg = (u) => {
    const s = String(u || '');
    /* 视频/音频直链绝不能进图片网关（按扩展名判断），只有图片才代理 */
    if (/^https?:\/\//i.test(s) && !/\.(mp4|m4a|mp3|mov|webm)(\?|$)/i.test(s)) {
      return IMG_PROXY + encodeURIComponent(s.replace(/^http:/, 'https:')) + '&w=800&output=jpg&q=82';
    }
    return raw(s);
  };
  let body = '', total = 0;
  if (r.kind === 'video') {
    total = 1;
    body = `<video class="ex-video" controls playsinline preload="metadata" ${r.cover ? `poster="${escAttr(muImg(r.cover))}"` : ''} src="${escAttr(mu(r.play))}"></video>
      <label class="ex-pickone"><input type="checkbox" class="ex-chk" data-i="0" checked> 把这个视频存进壁纸库</label>`;
  } else {
    const imgs = (r.images || []).slice(0, 30);
    total = imgs.length;
    body = `<div class="ex-pickbar">
        <label><input type="checkbox" id="ex-all" checked> 全选</label>
        <button type="button" class="ex-clear" id="ex-none">清空</button>
        <span id="ex-picked">已选 ${total} 项</span>
        <span class="ex-pickhint">点图片或左上角方框勾选</span>
      </div>
      <div class="ex-imggrid">` + imgs.map((u, i) =>
        `<div class="iw sel"><label class="iw-pick"><input type="checkbox" class="ex-chk" data-i="${i}" checked></label>
           <img loading="lazy" src="${escAttr(muImg(u))}" alt=""><button class="dl" data-i="${i}" title="下载这张">↓</button></div>`
      ).join('') + `</div>`;
  }
  const cnt = r.kind === 'video' ? '视频' : ((r.images || []).length + ' 张图');
  /* X 结果：作者头像 / @账号 / 推文正文 / 专用通道标识，全部来自自家仓库同源文件 */
  const isX = r.channel === 'x-only' || (plat && plat.channel === 'x-only');
  const xInfo = isX ? `<div class="ex-xinfo">
      ${r.xAvatar ? `<img class="ex-xavatar" src="${escAttr(muImg(r.xAvatar))}" alt="">` : '<span class="ex-xavatar ex-xavatar-ph">𝕏</span>'}
      <div class="ex-xmeta">
        <div class="ex-xauthor">${esc(r.xAuthor || (r.xHandle ? '@' + r.xHandle : 'X 用户'))}${r.xHandle && r.xAuthor ? ' <span>@' + esc(r.xHandle) + '</span>' : ''}</div>
        ${r.xText ? `<div class="ex-xtext">${esc(r.xText)}</div>` : ''}
        ${r.xCreated ? `<div class="ex-xdate">${esc(r.xCreated)}</div>` : ''}
      </div>
    </div>
    <div class="ex-xchan">𝕏 专用通道 · 只因这条 X 链接启用 · 媒体已搬进自家仓库</div>` : '';
  return `
    <div class="ex-title">${title}</div>
    <div class="hint">${esc(plat ? plat.name : '')} · ${cnt}${r.fromCache ? ' · 命中自家缓存' : ''} · 先勾选要保存的内容</div>
    ${xInfo}
    ${body}
    <div class="ex-actions">
      <button class="btn primary" id="ex-save">存入壁纸库（${total}）</button>
      <button class="btn ghost" id="ex-dlall">${r.kind === 'video' ? '下载视频' : '下载全部'}</button>
      <button class="btn ghost" id="ex-open">打开原链接</button>
    </div>
    <div class="hint" id="ex-prog"></div>`;
}
let curExtract = null, curExtractURL = '';
function renderExtract(r, plat, url) {
  curExtract = r; curExtractURL = url;
  const box = $id('ex-result');
  box.classList.remove('hidden');
  box.innerHTML = exResultHTML(r, plat);

  /* 视频播放器多通道回退：CDN 官方→国内镜像→同源，任一能通就播。
   * 自家仓库视频走同源 Pages 国内仅 ~12KB/s，必走 CDN；CDN 连不上时逐级切。 */
  if (r.kind === 'video' && r.play) {
    const vid = box.querySelector('.ex-video');
    if (vid) {
      const cands = (typeof repoMediaCandidates === 'function') ? repoMediaCandidates(r.play)
        : [(typeof mediaOf === 'function') ? mediaOf(r.play) : r.play];
      let idx = 0;
      vid.addEventListener('error', () => {
        if (idx < cands.length - 1) { idx++; try { vid.src = cands[idx]; vid.load(); } catch (e) {} }
      });
    }
  }

  /* 勾选：默认全选（保留一键全存），可逐项取消；按钮实时显示已选数量 */
  const chks = Array.from(box.querySelectorAll('.ex-chk'));
  const all = $id('ex-all');
  const syncPick = () => {
    const n = chks.filter(c => c.checked).length;
    const b = $id('ex-save');
    if (b) { b.disabled = n === 0; b.textContent = '存入壁纸库（' + n + '）'; }
    const p = $id('ex-picked'); if (p) p.textContent = '已选 ' + n + ' 项';
    chks.forEach(c => { const w = c.closest('.iw'); if (w) w.classList.toggle('sel', c.checked); });
    if (all) { all.checked = n > 0 && n === chks.length; all.indeterminate = n > 0 && n < chks.length; }
  };
  chks.forEach(c => c.addEventListener('change', syncPick));
  if (all) all.addEventListener('change', () => { chks.forEach(c => { c.checked = all.checked; }); syncPick(); });
  const none = $id('ex-none');
  if (none) none.addEventListener('click', () => { chks.forEach(c => { c.checked = false; }); syncPick(); });
  /* 手机上点图片本身也能切换选中，比小方框好按 */
  box.querySelectorAll('.ex-imggrid .iw img').forEach(img => {
    img.addEventListener('click', () => {
      const c = img.parentElement && img.parentElement.querySelector('.ex-chk');
      if (c) { c.checked = !c.checked; syncPick(); }
    });
  });
  syncPick();

  box.querySelectorAll('.ex-imggrid .dl').forEach(b => {
    b.onclick = () => {
      const u = (r.images || [])[Number(b.dataset.i)];
      if (u) {
        const urls = (/^data\//i.test(u) && typeof repoMediaCandidates === 'function')
          ? repoMediaCandidates(u) : ((typeof mediaOf === 'function') ? mediaOf(u) : u);
        downloadSmart(urls, (sanitizeName(r.title || 'img') + '-' + (Number(b.dataset.i) + 1) + guessExt(u)));
      }
    };
  });
  $id('ex-dlall').onclick = () => downloadAll(r);
  $id('ex-open').onclick = () => window.open(url, '_blank', 'noopener');
  $id('ex-save').onclick = () => saveToLibrary(r, plat);
}
function guessExt(u) {
  const m = String(u).match(/\.(jpe?g|png|webp|gif|mp4|webm|m4v)(\?|#|$)/i);
  return m ? '.' + m[1].toLowerCase().replace('jpeg', 'jpg') : '.jpg';
}

/* ---------- 下载全部（顺序执行，带进度） ---------- */
async function downloadAll(r) {
  const prog = $id('ex-prog');
  const mu = (u) => (typeof mediaOf === 'function') ? mediaOf(u) : u;
  if (r.kind === 'video') {
    if (prog) prog.textContent = '下载中…';
    const vurls = (/^data\//i.test(r.play) && typeof repoMediaCandidates === 'function')
      ? repoMediaCandidates(r.play) : mu(r.play);
    await downloadSmart(vurls, sanitizeName(r.title || 'video') + guessExt(r.play));
    if (prog) prog.textContent = '';
    return;
  }
  const imgs = r.images || [];
  for (let i = 0; i < imgs.length; i++) {
    if (prog) prog.textContent = '下载 ' + (i + 1) + ' / ' + imgs.length + ' …';
    const iurls = (/^data\//i.test(imgs[i]) && typeof repoMediaCandidates === 'function')
      ? repoMediaCandidates(imgs[i]) : mu(imgs[i]);
    try { await downloadViaBlob(iurls, sanitizeName(r.title || 'img') + '-' + (i + 1) + guessExt(imgs[i])); }
    catch (e) { /* 单张失败继续 */ }
    await sleep(250);
  }
  if (prog) prog.textContent = imgs.length ? '已全部尝试下载' : '';
}

/* ---------- 存入壁纸库（客户端取回 → 仓库直连提交） ---------- */
async function saveToLibrary(r, plat) {
  if (typeof WPGH === 'undefined' || !WPGH.cfg || !WPGH.cfg.pat) {
    toast('仓库连接不可用', 'warn'); return;
  }
  const btn = $id('ex-save');
  const prog = $id('ex-prog');
  const old = btn.textContent;
  const reset = () => { btn.disabled = false; btn.textContent = old; if (prog) prog.textContent = ''; };
  const set = (t) => { btn.textContent = t; if (prog) prog.textContent = t; };
  const list = r.kind === 'video' ? [r.play] : (r.images || []).slice(0, 30);
  /* 只保存勾选的项；老版本结果没有勾选框时退化为全存 */
  const box = $id('ex-result');
  const chks = box ? Array.from(box.querySelectorAll('.ex-chk')) : [];
  const picked = chks.length
    ? chks.filter(c => c.checked).map(c => Number(c.dataset.i || 0))
    : list.map((_, i) => i);
  if (!picked.length) { toast('先勾选要保存的内容', 'warn'); return; }
  btn.disabled = true;
  try {
    if (!list.length) throw new Error('没有可保存的内容');
    const entries = [];
    for (let n = 0; n < picked.length; n++) {
      const i = picked[n];
      set('取回 ' + (n + 1) + ' / ' + picked.length + ' …');
      const u = list[i];
      if (!u) continue;
      let bytes = null;
      try {
        const fetchURLs = (/^data\//i.test(u) && typeof repoMediaCandidates === 'function')
          ? repoMediaCandidates(u) : [(typeof mediaOf === 'function') ? mediaOf(u) : u];
        const blob = (typeof fetchBlobSmart === 'function') ? await fetchBlobSmart(fetchURLs, { ms: 60000 }) : null;
        if (blob) bytes = new Uint8Array(await blob.arrayBuffer());
      } catch (e) { /* 单张失败跳过 */ }
      if (!bytes || !bytes.length) continue;
      const ext = guessExt(u);
      /* 入库文件名不用作品标题：sanitizeName 会把名字截到 80 字符，
       * 长标题会把 "-N.jpg" 全切掉 → 多张图同名互相覆盖，最后只剩 1 张；
       * 标题里还常含数学斜体等非 BMP 字符，按 UTF-16 截断会切出孤立代理项。
       * 改用「平台_链接短码_序号」：短、稳、唯一；可读标题放 itemExtra。 */
      const tag = String(parseCacheKey(curExtractURL || r.title || '') || 'wp')
        .replace(/[^a-z0-9]/gi, '').slice(0, 14) || 'wp';
      const nm = sanitizeName((plat ? plat.name : '解析') + '_' + tag +
        (list.length > 1 ? '_' + (i + 1) : '') + ext);
      const fullTitle = String(r.title || (plat ? plat.name + ' 内容' : '解析结果'))
        .replace(/\s+/g, ' ').trim().slice(0, 60);
      entries.push({
        name: nm,
        bytes,
        size: bytes.byteLength,
        itemExtra: {
          title: fullTitle + (list.length > 1 ? '（' + (i + 1) + '）' : ''),
          cat: catOf(r.title || ''),
          kind: r.kind === 'video' ? 'video' : 'image',
          gif: false,
        },
      });
    }
    if (!entries.length) throw new Error('选中的内容跨域取回失败（平台 CDN 拒绝），可逐张点「↓」下载后手动上传');
    set('提交中…');
    const committed = await WPGH.importEntries(entries, {
      onStatus: (idx, text) => set('提交 ' + (idx + 1) + '/' + entries.length),
    });
    try {
      const urls = new Set(committed.map(x => x.url));
      allItems = allItems.filter(x => !urls.has(x.url));
      committed.forEach(it => allItems.unshift(it));
      renderAll();
    } catch (e) {}
    toast('已存入壁纸库（' + committed.length + ' 项），重进页面也能看到', 'ok');
    set('已入库 ✓');
    setTimeout(reset, 2500);
  } catch (e) {
    toast('入库失败：' + (e.message || e), 'bad');
    reset();
  }
}

/* ---------- 失败提示（不再引导去任何第三方工具） ---------- */
function showFailHelp(url, msg) {
  const box = $id('ex-result');
  box.classList.remove('hidden');
  box.innerHTML =
    `<div class="ex-actions">
       <button class="btn" id="fail-open">↗ 打开原链接试试</button>
       <button class="btn ghost" id="fail-copy">🔗 复制链接</button>
       <button class="btn ghost" id="fail-retry">♻️ 再试一次</button>
     </div>
     <p class="hint">${esc(msg || '自家中转没抓到内容。可以打开原链接手动保存，或稍后再试一次。')}</p>`;
  $id('fail-open').onclick = () => window.open(url, '_blank', 'noopener');
  $id('fail-copy').onclick = () => copyText(url);
  $id('fail-retry').onclick = () => startExtract();
}
function copyText(t) {
  navigator.clipboard.writeText(t).then(() => toast('已复制')).catch(() => toast('复制失败', 'warn'));
}

/* ---------- 主入口 ---------- */
let exBusy = false;
async function startExtract() {
  if (exBusy) return;
  const inp = $id('ex-link');
  const raw = (inp && inp.value || '').trim();
  if (!raw) { toast('先粘贴一条分享链接', 'warn'); if (inp) inp.focus(); return; }

  /* 音乐链接 → 交给音乐模块（卡片 + 播放 + 下载都在音乐区） */
  if (typeof Music !== 'undefined' && Music.detect && Music.detect(raw)) {
    const mi = $id('mu-link');
    if (mi) mi.value = raw;
    Music.runInto(raw, 'mu-result');
    const cards = $id('tab-extract') ? $id('tab-extract').querySelectorAll('.ex-card') : [];
    if (cards[1]) cards[1].scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('这是音乐链接，已送到音乐解析区', 'ok');
    return;
  }

  const url = extractURL(raw);
  if (!url) { toast('没找到链接', 'warn'); if (inp) inp.focus(); return; }

  /* 扩展平台（YouTube / TikTok / 微博）走服务端聚合通道，
   * 与自家三层链路完全独立：不需要仓库代抓，也不写 parse-cache。 */
  const platPlus = detectPlatformPlus(url);
  if (platPlus) {
    exBusy = true;
    try {
      exStatus('正在通过扩展通道解析 ' + platPlus.name + '…', '');
      const ep = '/.netlify/functions/parse-plus?url=' + encodeURIComponent(url);
      const j = await withTimeout(fetch(ep, { cache: 'no-store' }), 35000, '扩展解析超时');
      const r = await j.json();
      if (!r || !r.ok) throw new Error((r && r.error) || '扩展解析失败');
      /* 复用同一套结果渲染 + 存库流程，字段结构与自家引擎一致 */
      renderExtract({
        kind: r.kind, title: r.title, cover: r.cover, play: r.play,
        backupPlay: r.backupPlay, images: r.images, author: r.author,
        via: r.via, platform: r.platform, platformName: r.platformName,
        fromCache: !!r.fromCache, sourceUrl: url
      }, platPlus, url);
      exStatus('✅ ' + platPlus.name + ' 解析完成' + (r.fromCache ? '（缓存秒出）' : ''), 'ok');
    } catch (e) {
      exStatus('解析失败：' + (e.message || e), 'bad');
      showFailHelp(url, (e.message || String(e)));
    } finally { exBusy = false; }
    return;
  }

  const plat = detectPlatform(url);
  if (!plat) {
    exStatus('暂不支持这个平台：支持 X / 抖音 / 快手 / B站 / 小红书 / YouTube / TikTok / 微博（音乐支持 网易云 / 汽水 / QQ音乐）', 'bad');
    showFailHelp(url, '粘贴 X / 抖音 / 快手 / B站 / 小红书 / YouTube / TikTok / 微博 的分享链接即可解析。');
    return;
  }

  exBusy = true;
  const box = $id('ex-result');
  try {
    /* L1 memo */
    const memo = memoGet(url);
    if (memo) {
      exStatus('本机缓存命中，秒出', 'ok');
      renderExtract(memo, plat, url);
      return;
    }
    /* L2 仓库缓存（三通道竞速，手机也不卡） */
    const key = parseCacheKey(url);
    exStatus('查自家缓存（多路并发）…', '');
    let e = await serverCacheGet(key);
    const good = e && !e.err && ((e.kind === 'images' && e.images && e.images.length) || (e.kind === 'video' && e.play));
    if (good) {
      memoPut(url, e);
      exStatus('命中自家解析缓存', 'ok');
      renderExtract(Object.assign({ fromCache: true }, e), plat, url);
      return;
    }
    if (e && e.err) exStatus('这条此前没抓到过，重新派单再试…', '');
    /* L3 自家中转 */
    const since = Date.now();
    exStatus('📮 寄给自家仓库代抓中（GitHub Actions）…', '');
    try {
      await relayDispatch(url, key);
      exStatus('📮 已寄出，仓库正在抓…', '');
    } catch (e) {
      if (!e.soft) throw e;   /* 软超时：继续轮询，GitHub 多半已在抓 */
      exStatus('📮 派单响应慢，仓库可能已在抓，继续等结果…', '');
    }
    const got = await relayPoll(key, since, (i, sec) => exStatus('📮 仓库抓取中… ' + i + ' 轮（' + sec + 's），页面别关', ''));
    if (!got) throw new Error('代抓约 2 分钟还没出结果（平台可能风控或仓库排队）。链接已入队，稍后再点一次「开始解析」通常就命中缓存');
    if (got.err) throw new Error('自家中转：' + got.err);
    memoPut(url, got);
    exStatus('✅ 自家仓库代抓完成', 'ok');
    renderExtract(got, plat, url);
  } catch (e) {
    exStatus('解析失败：' + (e.message || e), 'bad');
    showFailHelp(url, (e.message || String(e)));
  } finally {
    exBusy = false;
  }
}

/* ---------- 初始化 ---------- */
function initExtractor() {
  const inp = $id('ex-link');
  if (!inp) return;
  const paste = $id('ex-paste');
  if (paste) paste.addEventListener('click', async () => {
    /* 手机浏览器（iOS Safari / 微信内置）常禁止 JS 读剪贴板，读不到就给明确指引 */
    let t = '';
    try { t = await navigator.clipboard.readText(); } catch (e) {}
    if (t && t.trim()) { inp.value = t.trim(); startExtract(); return; }
    inp.focus();
    toast('浏览器不让自动读剪贴板：请长按输入框手动粘贴，粘贴后会自动开始解析', 'warn');
  });
  const go = $id('ex-go');
  if (go) go.addEventListener('click', () => startExtract());
  const clear = $id('ex-clear');
  if (clear) clear.addEventListener('click', () => {
    inp.value = ''; exStatus('', ''); const b = $id('ex-result'); if (b) { b.classList.add('hidden'); b.innerHTML = ''; }
    inp.focus();
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') startExtract(); });
  inp.addEventListener('paste', () => setTimeout(() => {
    /* 粘贴后自动开解析（有链接才动） */
    if (extractURL(inp.value)) startExtract();
  }, 120));
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initExtractor);
else initExtractor();
