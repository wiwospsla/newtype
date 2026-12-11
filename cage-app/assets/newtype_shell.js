/* NewType 全站共享外壳 v2：统一 6 导航顶栏 + 收集器覆盖灯 + 冷暖主题同步 + 全局节点详情抽屉 + 公共渲染助手。
   零依赖、零外链；所有动态文本一律走 textContent / createElementNS，不使用 HTML 字符串注入。 */
(function () {
  'use strict';
  if (window.NT && window.NT.__shell) return;
  var SVGNS = 'http://www.w3.org/2000/svg';
  var NAV = [
    ['工作台', '/workspace', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
    ['波状态与数据检测', '/metrics', 'M2 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0'],
    ['Bug 排查引擎', '/bug-engine', 'M9 9h6v8a3 3 0 0 1-6 0zM9 5l1.5 2M15 5l-1.5 2M5 11h4M15 11h4M5 17h4M15 17h4'],
    ['统御官控制台', '/governor', 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z'],
    ['数据上传与过程复盘', '/data-replay', 'M12 16V4M7 9l5-5 5 5M4 20h16'],
    ['三栏透视', '/studio', 'M3 4h5v16H3zM9.5 4h5v16h-5zM16 4h5v16h-5z']
  ];
  var ALIAS = { '/monitor': '/metrics', '/panel': '/warden', '/user': '/' };

  function el(tag, cls, text, attrs) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    return n;
  }
  function svg(d, cls) {
    var s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', cls || 'nt-ico'); s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.appendChild(p); return s;
  }
  function pretty(v) { if (typeof v === 'string') return v; try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); } }

  /* ---------- 主题：nt_theme = cool | warm，全站同步 ---------- */
  var THEME_KEY = 'nt_theme';
  function getTheme() { try { return localStorage.getItem(THEME_KEY) === 'warm' ? 'warm' : 'cool'; } catch (e) { return 'cool'; } }
  function applyTheme(t) {
    var root = document.documentElement;
    if (root.hasAttribute('data-nt-owner')) { window.dispatchEvent(new CustomEvent('nt-theme', { detail: t })); return; } // 页面自管主题（workspace）
    root.setAttribute('data-theme', t === 'warm' ? 'warm' : 'light');
  }
  function setTheme(t) {
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* 存不了就只对本页生效 */ }
    applyTheme(t); paintThemeBtn();
  }
  var themeBtn = null;
  function paintThemeBtn() {
    if (!themeBtn) return; var w = getTheme() === 'warm';
    themeBtn.setAttribute('aria-pressed', w ? 'true' : 'false');
    themeBtn.title = '当前：' + (w ? '暖米' : '冷灰') + '主题，点击切换';
    themeBtn.querySelector('.nt-lbl').textContent = w ? '暖米' : '冷灰';
  }
  if (!document.documentElement.hasAttribute('data-nt-owner')) applyTheme(getTheme());
  window.addEventListener('storage', function (e) { if (e.key === THEME_KEY) { applyTheme(getTheme()); paintThemeBtn(); } });

  /* ---------- 公共请求 / 渲染助手 ---------- */
  function req(u, o) {
    return fetch(u, o).then(function (r) {
      return r.text().then(function (t) {
        var j; try { j = t ? JSON.parse(t) : {}; } catch (e) { j = { ok: false, error: 'non_json_response', raw: t.slice(0, 400) }; }
        if (j && typeof j === 'object' && !Array.isArray(j) && j.httpStatus === undefined && !r.ok) j.httpStatus = r.status;
        return j;
      });
    });
  }
  function bar(ratio, status) {
    var b = el('div', 'nt-bar' + (status ? ' ' + status : ''), null, { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' });
    var r = Math.max(0, Math.min(1, Number(ratio) || 0)); var i = document.createElement('i'); i.style.width = (r * 100).toFixed(1) + '%';
    b.setAttribute('aria-valuenow', String(Math.round(r * 100))); b.appendChild(i); return b;
  }
  function barRow(label, ratio, status, tail) {
    var r = el('div', 'nt-barrow'); r.appendChild(el('span', null, label)); r.appendChild(bar(ratio, status));
    r.appendChild(el('span', null, tail != null ? tail : Math.round((Number(ratio) || 0) * 100) + '%')); return r;
  }
  function badge(text, status) { return el('span', 'nt-badge' + (status ? ' ' + status : ''), text); }
  /* 折叠节点：title 一行摘要，value 为原文（字符串原样、对象 pretty JSON），open 可选 */
  function fold(title, value, opts) {
    opts = opts || {};
    var d = el('details', 'nt-fold'); if (opts.status) d.setAttribute('data-s', opts.status); if (opts.open) d.open = true;
    var s = el('summary'); s.appendChild(el('span', 'nt-grow', title));
    (opts.badges || []).forEach(function (b) { s.appendChild(b); });
    if (opts.nodeId) {
      var ob = el('button', 'sm', '节点详情', { type: 'button' });
      ob.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); window.ntOpenNodeDrawer(opts.nodeId); });
      s.appendChild(ob);
    }
    d.appendChild(s);
    var body = el('div', 'nt-fold-body');
    if (typeof value === 'function') { var done = false; d.addEventListener('toggle', function () { if (d.open && !done) { done = true; var c = value(); if (c) body.appendChild(c); } }); if (opts.open) { done = true; var c0 = value(); if (c0) body.appendChild(c0); } }
    else if (value instanceof Node) body.appendChild(value);
    else body.appendChild(el('pre', 'nt-pre', pretty(value)));
    d.appendChild(body); return d;
  }
  /* 通用结构化渲染：标量成 key/value 表，数组/对象成可懒展开的折叠节点（原文不丢，深度不限） */
  function tree(v, o) {
    o = o || {}; var depth = o.depth || 0; var max = o.maxItems || 60;
    if (v === null || typeof v !== 'object') return el('span', 'nt-mono', v === undefined ? 'undefined' : pretty(v));
    var box = el('div'); var kv = el('dl', 'nt-kv'); var complex = [];
    var keys = Array.isArray(v) ? v.map(function (_, i) { return i; }) : Object.keys(v);
    keys.slice(0, max).forEach(function (k) {
      var x = v[k];
      if (x === null || typeof x !== 'object') { kv.appendChild(el('dt', null, k)); kv.appendChild(el('dd', 'nt-mono', x === '' ? '（空串）' : pretty(x))); }
      else complex.push([k, x]);
    });
    if (kv.firstChild) box.appendChild(kv);
    complex.forEach(function (p) {
      var x = p[1]; var n = Array.isArray(x) ? x.length + ' 项' : Object.keys(x).length + ' 键';
      var st = x && (x.status === 'bad' || x.ok === false) ? 'bad' : x && x.status === 'warn' ? 'warn' : null;
      box.appendChild(fold(String(p[0]), function () { return tree(x, { depth: depth + 1, maxItems: max }); }, { badges: [badge(n)], open: depth === 0 && o.open !== false && complex.length <= 4, status: st }));
    });
    if (keys.length > max) box.appendChild(el('div', 'nt-empty', '另有 ' + (keys.length - max) + ' 项未展开（可在下方「完整原文」中查看）'));
    return box;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function sha256(text) {
    var data = new TextEncoder().encode(String(text));
    if (!(window.crypto && crypto.subtle)) return Promise.resolve('（当前上下文无 crypto.subtle，无法本地计算）');
    return crypto.subtle.digest('SHA-256', data).then(function (b) { return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); });
  }
  function copy(text) { return (navigator.clipboard && navigator.clipboard.writeText) ? navigator.clipboard.writeText(String(text)) : Promise.reject(new Error('clipboard_unavailable')); }

  window.NT = {
    __shell: true,
    el: el, svg: svg, tree: tree, bar: bar, barRow: barRow, badge: badge, fold: fold, clear: clear, pretty: pretty, sha256: sha256, copy: copy,
    get: function (u) { return req(u, { credentials: 'same-origin' }); },
    post: function (u, b) { return req(u, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }); },
    show: function (node, v) { node.textContent = pretty(v); },
    getTheme: getTheme, setTheme: setTheme
  };

  /* ---------- 节点详情抽屉：window.ntOpenNodeDrawer(nodeId) ---------- */
  var drawer = null, mask = null, lastFocus = null;
  var FIELDS = [['input', 'INPUT 输入'], ['params', 'PARAMS 参数'], ['output', 'OUTPUT 输出'], ['sense', 'SENSE 四感'], ['conflicts', 'CONFLICTS 冲突'], ['source', 'SOURCE 来源'], ['error', 'ERROR 错误']];
  function ensureDrawer() {
    if (drawer) return;
    mask = el('div', 'nt-mask'); mask.addEventListener('click', closeDrawer);
    drawer = el('aside', 'nt-drawer', null, { role: 'dialog', 'aria-modal': 'true', 'aria-label': '节点详情', 'aria-hidden': 'true' });
    var h = el('div', 'nt-drawer-h'); h.appendChild(el('b', null, '节点详情')); h.lastChild.id = 'nt-drawer-title';
    var x = el('button', null, '关闭', { type: 'button', 'aria-label': '关闭节点详情' }); x.addEventListener('click', closeDrawer);
    h.appendChild(x); drawer.appendChild(h); drawer.appendChild(el('div', 'nt-drawer-b', null, { id: 'nt-drawer-body' }));
    document.body.appendChild(mask); document.body.appendChild(drawer);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drawer.classList.contains('show')) closeDrawer(); });
  }
  function closeDrawer() {
    if (!drawer) return; drawer.classList.remove('show'); mask.classList.remove('show'); drawer.setAttribute('aria-hidden', 'true');
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* 元素已移除 */ } }
  }
  function section(title, value) {
    var wrap = document.createDocumentFragment(); var h = el('h3', null, title); var raw = pretty(value);
    var cp = el('button', null, '复制原文', { type: 'button' });
    cp.addEventListener('click', function () { copy(raw).then(function () { cp.textContent = '已复制'; }, function () { cp.textContent = '复制失败'; }); });
    h.appendChild(cp); wrap.appendChild(h); wrap.appendChild(el('pre', null, raw));
    var sh = el('div', 'nt-sha', 'SHA-256 计算中…'); wrap.appendChild(sh);
    sha256(raw).then(function (hex) { sh.textContent = 'SHA-256 ' + hex; });
    return wrap;
  }
  window.ntOpenNodeDrawer = function (nodeId) {
    ensureDrawer(); lastFocus = document.activeElement; var body = clear(document.getElementById('nt-drawer-body'));
    document.getElementById('nt-drawer-title').textContent = '节点 ' + String(nodeId);
    body.appendChild(el('div', 'nt-empty', '正在拉取 /api/collector/node …'));
    drawer.classList.add('show'); mask.classList.add('show'); drawer.setAttribute('aria-hidden', 'false'); drawer.querySelector('button').focus();
    return NT.get('/api/collector/node?nodeId=' + encodeURIComponent(String(nodeId))).then(function (r) {
      clear(body);
      if (!r || !r.ok || !r.node) { body.appendChild(el('div', 'nt-err', '无法读取节点：' + pretty(r && (r.error || r)) + '\n（节点可能已被环形缓冲淘汰，或 nodeId 不属于收集器）')); return r; }
      var n = r.node; var meta = el('dl', 'nt-kv');
      [['nodeId', n.nodeId], ['traceId', n.traceId], ['parentId', n.parentId || '（根）'], ['kind', n.kind], ['name', n.name], ['status', n.status], ['durMs', n.durMs], ['ts', n.ts], ['seq', n.seq], ['inputSha256', n.inputSha256], ['outputSha256', n.outputSha256]].forEach(function (p) {
        meta.appendChild(el('dt', null, p[0])); meta.appendChild(el('dd', 'nt-mono', p[1] == null ? '—' : p[1]));
      });
      var top = el('div', 'nt-row'); top.appendChild(badge(n.status || '?', n.status === 'bad' ? 'bad' : n.status === 'warn' ? 'warn' : 'ok')); top.appendChild(badge(n.kind || 'unknown', 'brand'));
      body.appendChild(top); body.appendChild(meta);
      FIELDS.forEach(function (f) { var v = n[f[0]]; body.appendChild(section(f[1] + (v == null || v === '' ? '（空）' : ''), v == null ? 'null' : v)); });
      body.appendChild(section('整条记录（完整原文）', n));
      return r;
    }, function (e) { clear(body); body.appendChild(el('div', 'nt-err', '请求失败：' + (e && e.message || e))); });
  };
  window.ntCloseNodeDrawer = closeDrawer;

  /* ---------- 顶栏 ---------- */
  var lamp = null;
  function paintLamp(h, failed) {
    var t = lamp.querySelector('.nt-lamp-n'), s = 'bad', tip;
    if (failed || !h || typeof h !== 'object') { t.textContent = '离线'; tip = '收集器健康接口不可用'; }
    else {
      var cov = (h.coveredKinds || []).length, total = (h.requiredKinds || []).length || 10, miss = h.missingKinds || [];
      t.textContent = cov + '/' + total;
      s = h.writeErrors > 0 || miss.length >= 4 ? 'bad' : miss.length > 0 ? 'warn' : 'ok';
      tip = '收集器覆盖 ' + cov + '/' + total + (miss.length ? '；缺：' + miss.join('、') : '；10 类节点全覆盖') + (h.writeErrors > 0 ? '；落盘错误 ' + h.writeErrors : '');
    }
    lamp.setAttribute('data-s', s); lamp.title = tip; lamp.setAttribute('aria-label', tip);
  }
  function pollLamp() { if (document.hidden) return; NT.get('/api/collector/health').then(function (h) { paintLamp(h, !h || h.ok === undefined && !h.requiredKinds); }, function () { paintLamp(null, true); }); }
  function norm(p) { p = (p || '/').replace(/\/+$/, '') || '/'; return ALIAS[p] || p; }
  function build() {
    var host = document.getElementById('nt-shell');
    if (!host) { host = el('div', null, null, { id: 'nt-shell' }); document.body.insertBefore(host, document.body.firstChild); }
    clear(host);
    var bar0 = el('header', 'nt-top', null, { role: 'banner' });
    var brand = el('a', 'nt-brandmark', null, { href: '/', 'aria-label': 'NewType 首页' }); brand.appendChild(svg('M4 20V4l16 16V4')); brand.appendChild(el('b', null, 'NewType')); bar0.appendChild(brand);
    var nav = el('nav', 'nt-nav', null, { 'aria-label': '全站导航' }); var here = norm(location.pathname);
    NAV.forEach(function (n) {
      var a = el('a', null, null, { href: n[1] }); a.appendChild(svg(n[2])); a.appendChild(el('span', null, n[0]));
      if (here === n[1]) a.setAttribute('aria-current', 'page'); nav.appendChild(a);
    });
    bar0.appendChild(nav); bar0.appendChild(el('div', 'nt-spacer'));
    var right = el('div', 'nt-right');
    lamp = el('a', 'nt-lamp', null, { href: '/data-replay', 'data-s': '' }); lamp.appendChild(document.createElement('i'));
    lamp.appendChild(el('span', 'nt-lamp-t', '收集器 ')); lamp.appendChild(el('span', 'nt-lamp-n', '…')); right.appendChild(lamp);
    themeBtn = el('button', 'nt-iconbtn', null, { type: 'button', 'aria-label': '切换冷灰/暖米主题' });
    themeBtn.appendChild(svg('M12 3a9 9 0 1 0 9 9c-5 1-10-4-9-9z')); themeBtn.appendChild(el('span', 'nt-lbl', '冷灰'));
    themeBtn.addEventListener('click', function () { setTheme(getTheme() === 'warm' ? 'cool' : 'warm'); }); right.appendChild(themeBtn);
    var w = el('a', 'nt-iconbtn', null, { href: '/warden', title: '管理与 Diff（/warden）' }); w.appendChild(svg('M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z')); w.appendChild(el('span', 'nt-lbl', 'Warden'));
    if (here === '/warden') w.setAttribute('aria-current', 'page'); right.appendChild(w);
    bar0.appendChild(right); host.appendChild(bar0); paintThemeBtn(); paintLamp(null, false); lamp.querySelector('.nt-lamp-n').textContent = '…'; lamp.removeAttribute('data-s');
    pollLamp(); setInterval(pollLamp, 15000); document.addEventListener('visibilitychange', pollLamp);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
})();
