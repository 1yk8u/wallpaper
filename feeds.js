'use strict';
/* =====================================================================
 * feeds.js —— 图库（外部壁纸图源）独立模块
 *
 * 数据来源：Netlify Function /.netlify/functions/feeds
 *   （服务端聚合 必应每日壁纸 / Unsplash 精选 / Lorem Picsum，避开 CORS）
 * 呈现方式：独立于自家壁纸库的一个「图库」分类页，按来源再分子类，
 *   不混入 allItems，不影响壁纸/电影/音乐三类的计数与筛选。
 * 复用：详情弹窗(openDetail)、下载(downloadSmart)、图片加速(accel-img)
 *   都是 app.js / core.js 里的全局函数，直接调用，零重复实现。
 * ===================================================================== */

const Feeds = (function () {
  const API = '/.netlify/functions/feeds';
  const SOURCES = [
    { key: 'all', name: '全部图源' },
    { key: 'bing', name: '必应每日' },
    { key: 'unsplash', name: 'Unsplash' },
    { key: 'picsum', name: 'Picsum' }
  ];
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  let curSource = 'all';
  let page = 1;
  let items = [];
  let loading = false;
  let exhausted = false;
  let booted = false;

  const $g = () => $id('feed-grid');

  function renderSources() {
    const box = $id('feed-sources');
    if (!box) return;
    box.innerHTML = SOURCES.map(s =>
      `<button class="chip${s.key === curSource ? ' active' : ''}" data-source="${s.key}">${esc(s.name)}</button>`
    ).join('');
  }

  function cardHTML(it, i) {
    const la = i < 4
      ? 'loading="eager" fetchpriority="high" decoding="async"'
      : 'loading="lazy" decoding="async"';
    const full = it.url || '';
    const thumb = it.thumb || full;
    const img = `<img class="accel-img" ${la} src="${escAttr(BLANK)}" data-src="${escAttr(thumb)}" data-full="${escAttr(full)}" alt="${esc(it.title || '')}" onload="this.classList.add('wp-loaded')">`;
    const site = it.site || (it.source || '').toUpperCase();
    return `<figure class="carditem" data-i="${i}">
      <div class="thumb"><span class="badge badge-feed">${esc(site)}</span>${img}</div>
      <figcaption>${esc(it.title || '未命名')}</figcaption>
    </figure>`;
  }

  function renderAppend() {
    const g = $g();
    if (!g) return;
    const shown = g.querySelectorAll('.carditem').length;
    if (shown < items.length) {
      g.insertAdjacentHTML('beforeend',
        items.slice(shown).map((it, k) => cardHTML(it, shown + k)).join(''));
    }
    if (typeof window.__imgAccelScan === 'function') window.__imgAccelScan();
  }

  function updateMore() {
    const btn = $id('feed-more');
    if (!btn) return;
    btn.hidden = exhausted;
    btn.style.display = exhausted ? 'none' : 'block';
    btn.textContent = items.length ? '加载更多（第 ' + page + ' 页）' : '加载图源';
  }

  async function load(reset) {
    if (loading) return;
    if (reset) {
      page = 1; items = []; exhausted = false;
      const g = $g(); if (g) g.innerHTML = '';
    }
    loading = true;
    const empty = $id('feed-empty');
    if (empty) empty.classList.add('hidden');
    const btn = $id('feed-more');
    if (btn && !exhausted) btn.textContent = '加载中…';
    try {
      const url = API + '?source=' + encodeURIComponent(curSource) + '&page=' + page;
      const r = await withTimeout(fetch(url, { cache: 'no-store' }), 25000, '图源加载超时');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const list = (j.items || []).filter(x => x && x.url);
      if (!list.length) exhausted = true;
      items = items.concat(list);
      renderAppend();
      page++;
      if (!items.length) {
        if (empty) {
          $id('feed-empty-text') && ($id('feed-empty-text').textContent =
            (j.error ? '图源暂时不可用：' + j.error : '这个来源暂时没有图片'));
          empty.classList.remove('hidden');
        }
      } else if (j.partial) {
        toast('部分图源暂不可用，已加载其余来源', 'warn');
      }
    } catch (e) {
      toast('图库加载失败：' + (e.message || e), 'bad');
      if (!items.length && empty) {
        $id('feed-empty-text') && ($id('feed-empty-text').textContent =
          '图库需要部署到 Netlify 才能加载（本站已配置）。');
        empty.classList.remove('hidden');
      }
    } finally {
      loading = false;
      updateMore();
    }
  }

  function bind() {
    const tabBtn = document.querySelector('.tab[data-tab="feeds"]');
    if (tabBtn) tabBtn.addEventListener('click', () => {
      if (!booted) { booted = true; load(true); }
    });

    const sb = $id('feed-sources');
    if (sb) sb.addEventListener('click', e => {
      const c = e.target.closest('.chip');
      if (!c) return;
      $$('#feed-sources .chip').forEach(x => x.classList.toggle('active', x === c));
      curSource = c.dataset.source || 'all';
      load(true);
    });

    const more = $id('feed-more');
    if (more) more.addEventListener('click', () => load(false));
    const retry = $id('feed-retry');
    if (retry) retry.addEventListener('click', () => load(true));

    const g = $g();
    if (g) g.addEventListener('click', e => {
      const fig = e.target.closest('.carditem');
      if (!fig) return;
      const it = items[Number(fig.dataset.i)];
      /* 复用 app.js 的详情弹窗：预览 / 下载 / 新窗口打开全都有 */
      if (it && typeof openDetail === 'function') openDetail(it);
    });
  }

  function init() {
    renderSources();
    bind();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else { init(); }

  return { load, init };
})();
