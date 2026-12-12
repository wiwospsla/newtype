/* NewType 全站共享外壳 v2：统一 6 导航顶栏 + 收集器覆盖灯 + 冷暖主题同步 + 全局节点详情抽屉 + 公共渲染助手。
   零依赖、零外链；所有动态文本一律走 textContent / createElementNS，不使用 HTML 字符串注入。 */
(function () {
  'use strict';
  if (window.NT && window.NT.__shell) return;
  var SVGNS = 'http://www.w3.org/2000/svg';
  var NAV = [
    ['工作台', '/workspace', '工作台', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
    ['波状态与数据检测', '/metrics', '运行健不健康', 'M2 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0'],
    ['Bug 排查引擎', '/bug-engine', '查问题找Bug', 'M9 9h6v8a3 3 0 0 1-6 0zM9 5l1.5 2M15 5l-1.5 2M5 11h4M15 11h4M5 17h4M15 17h4'],
    ['统御官控制台', '/governor', '排计划统御官', 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z'],
    ['数据上传与过程复盘', '/data-replay', '看过程与优化', 'M12 16V4M7 9l5-5 5 5M4 20h16'],
    ['三栏透视', '/studio', '三栏透视', 'M3 4h5v16H3zM9.5 4h5v16h-5zM16 4h5v16h-5z']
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

  /* ---------- 三档渐进披露：nt_tier = beginner | advanced | expert，全站 8 页同步，默认 beginner ---------- */
  var TIER_KEY = 'nt_tier', TIERS = ['beginner', 'advanced', 'expert'];
  var TIER_CN = { beginner: '新手', advanced: '进阶', expert: '专家' };
  function getTier() { try { var t = localStorage.getItem(TIER_KEY); return TIERS.indexOf(t) >= 0 ? t : 'beginner'; } catch (e) { return 'beginner'; } }
  function applyTier(t) { document.documentElement.dataset.ntTier = t; }
  function setTier(t) {
    if (TIERS.indexOf(t) < 0) return;
    try { localStorage.setItem(TIER_KEY, t); } catch (e) { /* 存不了只对本页生效 */ }
    applyTier(t); if (window.NT && NT.__paintTier) NT.__paintTier();
    window.dispatchEvent(new CustomEvent('nt-tier', { detail: t }));
  }
  applyTier(getTier());
  window.addEventListener('storage', function (e) { if (e.key === TIER_KEY) { applyTier(getTier()); if (window.NT && NT.__paintTier) NT.__paintTier(); } });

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
    getTheme: getTheme, setTheme: setTheme,
    getTier: getTier, setTier: setTier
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
  var lamp = null, tierBox = null;
  function paintTier() {
    var t = getTier();
    if (tierBox) {
      tierBox.querySelector('.nt-tier-l').textContent = t === 'beginner' ? '切换到：' : '档位：';
      [].forEach.call(tierBox.querySelectorAll('.nt-tier-b'), function (b) { var on = b.getAttribute('data-tier') === t; b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.hidden = t === 'beginner' && on; });
    }
    [].forEach.call(document.querySelectorAll('.nt-nav [data-plain]'), function (s) { s.textContent = t === 'expert' ? s.getAttribute('data-expert') : s.getAttribute('data-plain'); });
  }
  window.NT.__paintTier = paintTier;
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
    paintStatus(s, failed);
  }
  /* 新手档一句人话状态条：只说“能不能直接开始”，不露数字、端口、原始 JSON */
  var statusEl = null;
  function paintStatus(s, failed) {
    if (!statusEl) return;
    var ok = s === 'ok', pend = !failed && !s;
    statusEl.setAttribute('data-s', pend ? '' : ok ? 'ok' : 'bad');
    statusEl.textContent = pend ? '正在检查…' : ok ? '✅ 已就绪，可以直接开始' : '⚠️ 检测到异常，点此查看';
    statusEl.title = ok ? '一切正常' : '点这里去看哪里出了问题';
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
      var a = el('a', null, null, { href: n[1] }); a.appendChild(svg(n[3])); var lb = el('span', null, getTier() === 'expert' ? n[0] : n[2]); lb.setAttribute('data-expert', n[0]); lb.setAttribute('data-plain', n[2]); a.appendChild(lb);
      if (here === n[1]) a.setAttribute('aria-current', 'page'); nav.appendChild(a);
    });
    var home = el('a', 'nt-expert-only', null, { href: '/' }); home.appendChild(svg('M3 11l9-8 9 8v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z')); home.appendChild(el('span', null, '对话首页'));
    if (here === '/') home.setAttribute('aria-current', 'page'); nav.insertBefore(home, nav.firstChild);
    bar0.appendChild(nav); bar0.appendChild(el('div', 'nt-spacer'));
    statusEl = el('a', 'nt-status', null, { href: '/data-replay', role: 'status' }); bar0.appendChild(statusEl);
    var right = el('div', 'nt-right');
    tierBox = el('div', 'nt-tier', null, { role: 'group', 'aria-label': '界面档位' });
    tierBox.appendChild(el('span', 'nt-tier-l', '档位：'));
    TIERS.forEach(function (t) { var b = el('button', 'nt-tier-b', TIER_CN[t], { type: 'button', 'data-tier': t, 'aria-pressed': 'false' }); b.addEventListener('click', function () { setTier(t); }); tierBox.appendChild(b); });
    right.appendChild(tierBox);
    var hb = el('button', 'nt-iconbtn nt-help-btn', null, { type: 'button', id: 'nt-help-btn', 'aria-label': '我什么都不懂（?）：30 秒看懂这一页', 'aria-haspopup': 'dialog', title: '我什么都不懂：30 秒看懂这一页' });
    hb.appendChild(el('b', null, '?')); hb.addEventListener('click', function () { openHelp(); }); right.appendChild(hb);
    lamp = el('a', 'nt-lamp', null, { href: '/data-replay', 'data-s': '' }); lamp.appendChild(document.createElement('i'));
    lamp.appendChild(el('span', 'nt-lamp-t', '收集器 ')); lamp.appendChild(el('span', 'nt-lamp-n', '…')); right.appendChild(lamp);
    themeBtn = el('button', 'nt-iconbtn', null, { type: 'button', 'aria-label': '切换冷灰/暖米主题' });
    themeBtn.appendChild(svg('M12 3a9 9 0 1 0 9 9c-5 1-10-4-9-9z')); themeBtn.appendChild(el('span', 'nt-lbl', '冷灰'));
    themeBtn.addEventListener('click', function () { setTheme(getTheme() === 'warm' ? 'cool' : 'warm'); }); right.appendChild(themeBtn);
    var w = el('a', 'nt-iconbtn nt-adv-only', null, { href: '/warden', title: '管理与 Diff（/warden）' }); w.appendChild(svg('M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z')); w.appendChild(el('span', 'nt-lbl', 'Warden'));
    if (here === '/warden') w.setAttribute('aria-current', 'page'); right.appendChild(w);
    bar0.appendChild(right); host.appendChild(bar0); paintTier(); paintThemeBtn(); paintLamp(null, false); lamp.querySelector('.nt-lamp-n').textContent = '…'; lamp.removeAttribute('data-s'); paintStatus('', false);
    pollLamp(); setInterval(pollLamp, 15000); document.addEventListener('visibilitychange', pollLamp);
  }
  /* ---------- 30 秒帮助浮层 #nt-help：3 句大白话 + 黑话→人话对照表（不露端口号、不露原始 JSON） ---------- */
  var HELP_PAGES = {
    '/': ['这里是和 AI 说话的地方，直接用中文写你想做什么。', '写好后发送，右边会摊开 AI 做了什么，看不懂的词点 ? 查。', '你只需要点：输入框 → 发送。'],
    '/workspace': ['这里是工作台：左边放你的内容，中间调选项，右边看结果。', '不懂就别动中间的选项，用默认值就行。', '你只需要点：左边填一句话 → 点运行 → 看右边结果。'],
    '/metrics': ['这里看系统现在忙不忙、健不健康。', '绿色是正常，黄色或红色才需要留意。', '你只需要看：有没有红色提示，有就点开看原因。'],
    '/bug-engine': ['这里帮你查项目里有没有问题。', '它会列出可疑的地方和该怎么修。', '你只需要点：开始排查 → 看最上面的一条。'],
    '/governor': ['这里是统御官：把你的想法拆成一步步能做的任务。', '写一段想法，它会画出任务图并标出重点。', '你只需要点：粘贴你的想法 → 生成任务图。'],
    '/data-replay': ['这里回看刚才发生了什么、哪里可以做得更好。', '它会把过程分成：发生了什么、系统做了什么、怎么优化。', '你只需要点：开始复盘 → 看最后一段的建议。'],
    '/studio': ['这里把一次操作拆成输入、选项、结果三栏摆开看。', '左边是你给的，中间是可调的，右边是出来的。', '你只需要看：右边结果对不对，不对就改左边。'],
    '/warden': ['这里是管理页，查看和确认改动。', '每一项改动都会列出来，等你点头。', '你只需要点：确认或拒绝。']
  };
  var GLOSSARY = [
    ['泡壁流速', '系统忙不忙'], ['罗生门张力', '模块之间有没有打架'], ['0D-3D 涟漪', '改这里会波及到哪些地方'], ['收集器覆盖', '过程记录全不全'],
    ['统御官', '帮你把想法理成任务的总管'], ['Mode（模式）', '统御官看问题的角度'], ['外骨骼自检', '做之前先检查方案靠不靠谱'], ['SHA-256', '内容有没有被改过的指纹']
  ];
  var helpEl = null, helpMask = null, helpLast = null;
  function humanize(t) {
    return String(t == null ? '' : t).replace(/罗生门张力/g, '模块之间打架').replace(/泡壁流速/g, '系统忙碌度').replace(/收集器/g, '过程记录')
      .replace(/https?:\/\/\S+/g, '').replace(/\/api\/[\w\/\-.?=&]*/g, '').replace(/:\d{4,5}\b/g, '').replace(/\s{2,}/g, ' ').trim();
  }
  function closeHelp() { if (!helpEl) return; helpEl.hidden = true; helpMask.hidden = true; if (helpLast && helpLast.focus) { try { helpLast.focus(); } catch (e) { /* 已移除 */ } } }
  function openHelp() {
    if (!helpEl) {
      helpMask = el('div', 'nt-mask show nt-help-mask'); helpMask.hidden = true; helpMask.addEventListener('click', closeHelp);
      helpEl = el('section', null, null, { id: 'nt-help', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'nt-help-title' }); helpEl.hidden = true;
      document.body.appendChild(helpMask); document.body.appendChild(helpEl);
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && helpEl && !helpEl.hidden) { e.stopPropagation(); closeHelp(); } }, true);
    }
    clear(helpEl); helpLast = document.activeElement;
    var hd = el('div', 'nt-help-hd'); var ttl = el('b', null, '我什么都不懂：30 秒看懂这一页'); ttl.id = 'nt-help-title'; hd.appendChild(ttl);
    var x = el('button', null, '关闭', { type: 'button', 'aria-label': '关闭帮助（Esc）' }); x.addEventListener('click', closeHelp); hd.appendChild(x); helpEl.appendChild(hd);
    var bd = el('div', 'nt-help-bd'); var lines = HELP_PAGES[norm(location.pathname)] || HELP_PAGES['/'];
    var ol = el('ol', 'nt-help-steps'); lines.forEach(function (l) { ol.appendChild(el('li', null, l)); }); bd.appendChild(ol);
    bd.appendChild(el('h3', null, '黑话 → 人话对照表'));
    var tb = el('table', 'nt-help-tbl'), th = el('tr'); th.appendChild(el('th', null, '看到这个词')); th.appendChild(el('th', null, '其实是说')); tb.appendChild(th);
    GLOSSARY.forEach(function (g) { var r = el('tr'); r.appendChild(el('td', null, g[0])); r.appendChild(el('td', null, g[1])); tb.appendChild(r); }); bd.appendChild(tb);
    bd.appendChild(el('p', 'nt-mute', '想看更多细节？点顶栏「切换到：进阶 / 专家」，随时可以切回新手。'));
    helpEl.appendChild(bd); helpEl.hidden = false; helpMask.hidden = false; x.focus();
  }
  window.NT.openHelp = openHelp; window.NT.closeHelp = closeHelp;

  /* ---------- 新手 10 秒引导卡 #nt-beginner-hub（仅 / 与 /workspace 挂载，仅 beginner 档显示，不动页面原有 DOM） ---------- */
  function hubCard(host, title, rows, tone, linkHref, linkText) {
    clear(host); var c = el('div', 'nt-hub-res ' + (tone || ''));
    c.appendChild(el('b', null, title)); (rows || []).forEach(function (r) { c.appendChild(el('p', null, r)); });
    if (linkHref) c.appendChild(el('a', 'nt-hub-link', linkText, { href: linkHref })); host.appendChild(c);
  }
  function hubBusy(host, msg) { clear(host); host.appendChild(el('div', 'nt-hub-res', msg)); }
  function hubFail(host) { hubCard(host, '这一步没成功', ['可能是服务还没准备好。稍等几秒再点一次；一直不行，就点顶栏的状态条看看哪里异常。'], 'bad', '/data-replay', '去看看哪里异常'); }
  function planOf(tree) {
    var out = []; (function walkT(n) { if (!n) return; if (n.id !== 'n0' && n.parentId !== null && n.parentId !== undefined) out.push(n); (n.children || []).forEach(walkT); })(tree); return out;
  }
  function hubPlan(out, input) {
    var text = input.value.trim(); if (!text) { hubCard(out, '先写一句话', ['比如：把登录页的按钮放大一点，并补一个测试。'], 'warn'); input.focus(); return; }
    hubBusy(out, '正在把你的话拆成一步步…');
    NT.post('/api/governor/taskflow/parse', { text: text, mode: 'all' }).then(function (r) {
      if (!r || r.ok === false || !r.tree) { hubCard(out, '没看懂这句话', ['换个说法再试一次，写具体一点会更准。'], 'warn'); return; }
      var steps = planOf(r.tree).slice(0, 8), rows = steps.map(function (n, i) { return (i + 1) + '. ' + humanize(n.plainTitle || n.title) + (n.priority === 'focus' ? '  ★重点' : ''); });
      hubCard(out, '我这样安排（共 ' + steps.length + ' 步）', rows.length ? rows : ['这句话比较简单，直接做就行。'], 'ok', '/governor', '在统御官里看完整任务图');
    }, function () { hubFail(out); });
  }
  function hubWish(out, input) {
    var text = input.value.trim(); if (!text) { hubCard(out, '先许个愿', ['比如：帮我做一个记账的程序，能看每月花了多少。'], 'warn'); input.focus(); return; }
    hubBusy(out, '正在把愿望做成真正能用的程序（自动补漏、落盘、验收）…');
    NT.post('/api/wish', { wish: text }).then(function (r) {
      if (!r || r.ok === false || !r.wishId) { hubCard(out, '这个愿望没做成', ['原因：' + ((r && r.error) || '服务没响应') + '。换个说法再试一次。'], 'warn'); return; }
      var rows = [r.humanSummary || ''].concat((r.amplifiedSpec.autoFilledSafeguards || []).slice(0, 8).map(function (x) { return '✓ 我替你补上：' + x; }));
      hubCard(out, (r.proof && r.proof.passed ? '✅ 已做好，隔离验收全部通过' : '⚠️ 已做好，但有验收项没通过'), rows, r.proof && r.proof.passed ? 'ok' : 'warn', r.previewUrl || ('/wish-preview?id=' + encodeURIComponent(r.wishId)), '立刻打开试用我的程序');
    }, function () { hubFail(out); });
  }
  function hubCheck(out) {
    hubBusy(out, '正在检查项目…');
    NT.get('/api/exoskeleton/global-view').then(function (r) {
      if (!r || r.ok === false) { hubFail(out); return; }
      var issues = Number(r.totalIssues) || 0, ten = (r.globalTensions || []).length;
      if (!issues && !ten) { hubCard(out, '✅ 没发现冲突或问题', ['项目目前看起来是健康的。'], 'ok'); return; }
      var rows = ['共发现 ' + issues + ' 处需要留意' + (ten ? '，其中 ' + ten + ' 处是模块之间有冲突' : '') + '。'];
      (r.globalTensions || []).slice(0, 3).forEach(function (t) { var s = t && typeof t === 'object' ? (t.title || t.summary || t.name || t.description) : t; if (typeof s === 'string' && s) rows.push('· ' + humanize(s).slice(0, 90)); });
      hubCard(out, '⚠️ 有地方需要处理', rows, 'warn', '/bug-engine', '点这里去修');
    }, function () { hubFail(out); });
  }
  function hubReplay(out) {
    hubBusy(out, '正在回看刚才发生的事…');
    NT.post('/api/replay/analyze', { readLocalProject: true }).then(function (r) {
      if (!r || r.ok === false || !r.whatHappened) { hubFail(out); return; }
      var h = r.whatHappened, d = r.whatNewtypeDid || {}, w = r.whereToOptimize || {}, st = d.interceptStats || {}, recs = w.recommendations || [];
      clear(out); var c = el('div', 'nt-hub-res ok');
      [['① 刚才发生了什么', '一共记录了 ' + (h.totalEvents || 0) + ' 步，其中 ' + (h.errors || []).length + ' 步出了错，' + (h.retries || []).length + ' 处在原地反复重试。'],
       ['② 系统帮你做了什么', '拦下了 ' + (st.blocked || 0) + ' 次不安全的操作，放行了 ' + (st.passed || 0) + ' 次。'],
       ['③ 怎么优化', recs.length ? recs.slice(0, 3).map(function (x) { return '· ' + humanize(x.title) + '：' + humanize(x.why); }).join('\n') : '暂时没有需要改的地方。']].forEach(function (p) {
        c.appendChild(el('b', null, p[0])); c.appendChild(el('p', 'nt-hub-pre', p[1])); });
      c.appendChild(el('a', 'nt-hub-link', '看完整复盘过程', { href: '/data-replay' })); out.appendChild(c);
    }, function () { hubFail(out); });
  }
  function buildHub() {
    var here = norm(location.pathname); if (here !== '/' && here !== '/workspace') return;
    if (document.getElementById('nt-beginner-hub')) return;
    var hub = el('section', null, null, { id: 'nt-beginner-hub', 'aria-label': '新手 10 秒上手' });
    hub.appendChild(el('h2', 'nt-hub-t', '告诉我你想做什么（不懂代码也能直接用）'));
    var row = el('div', 'nt-hub-row'), inp = el('textarea', null, null, { id: 'nt-hub-input', rows: '2', 'aria-label': '用一句大白话写你想做什么', placeholder: '例如：帮我做一个记账的程序（也可以写：把登录页按钮放大，再点「只要人话方案」）' });
    var go = el('button', 'primary', '✨ 一键许愿并做成可用程序', { type: 'button', id: 'nt-hub-go' }), planBtn = el('button', null, '只要人话方案', { type: 'button', id: 'nt-hub-plan-btn' }); row.appendChild(inp); row.appendChild(go); row.appendChild(planBtn); hub.appendChild(row);
    var out = el('div', 'nt-hub-out', null, { id: 'nt-hub-out', 'aria-live': 'polite' });
    go.addEventListener('click', function () { hubWish(out, inp); });
    planBtn.addEventListener('click', function () { hubPlan(out, inp); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); hubWish(out, inp); } });
    var cards = el('div', 'nt-hub-cards'), a1 = el('a', 'nt-hub-card', null, { href: '/governor', id: 'nt-hub-plan' });
    a1.appendChild(el('b', null, '帮我理清任务 / 出方案')); a1.appendChild(el('span', null, '把想法拆成一步步，直接看任务图')); cards.appendChild(a1);
    [['nt-hub-check', '帮我查项目有没有问题', '一键检查，告诉你有没有冲突', hubCheck], ['nt-hub-replay', '看看刚才发生了什么 / 怎么优化', '回看过程，给你三段人话复盘', hubReplay]].forEach(function (c) {
      var b = el('button', 'nt-hub-card', null, { type: 'button', id: c[0] }); b.appendChild(el('b', null, c[1])); b.appendChild(el('span', null, c[2])); b.addEventListener('click', function () { c[3](out); }); cards.appendChild(b);
    });
    var a4 = el('a', 'nt-hub-card', null, { href: '/vroid-preview', id: 'nt-hub-vroid' });
    a4.appendChild(el('b', null, 'AI 角色工坊')); a4.appendChild(el('span', null, '一句话捏角色，改坏了一键撤销')); a4.appendChild(el('span', 'primary', '[开始制作角色]')); cards.appendChild(a4);
    hub.appendChild(cards);
    var rep = el('div', 'nt-hub-row', null, { id: 'nt-hub-report' });
    var rv = el('button', null, '查看最新统御官汇报', { type: 'button', id: 'nt-hub-report-view' }), rd = el('a', 'nt-hub-link', '下载汇报 TXT', { href: '/api/reports/commander/latest.txt', id: 'nt-hub-report-dl', download: 'commander_latest.txt' });
    rv.addEventListener('click', function () {
      hubBusy(out, '正在取最新汇报…');
      fetch('/api/reports/commander/latest.txt', { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }).then(function (t) {
        hubCard(out, '最新统御官汇报', t.split(/\r?\n/).filter(function (l) { return l.trim(); }).slice(0, 40), 'ok', '/api/reports/commander/latest.txt', '打开完整 TXT');
      }, function () { hubFail(out); });
    });
    rep.appendChild(rv); rep.appendChild(rd); hub.appendChild(rep); hub.appendChild(out);
    var host = document.getElementById('nt-shell'); document.body.insertBefore(hub, host ? host.nextSibling : document.body.firstChild);
  }

  /* ---------- 全站常驻悬浮统御官对话框：#nt-gov-fab + #nt-gov-float（Alt+G 开合，Esc 收起，标题栏可拖拽） ---------- */
  var GMODES = ['all', 'intent', 'consequence', 'epistemic', 'perspective', 'rectify'];
  var GFNS = [
    { k: 'translate', n: '翻译', m: 'POST', ep: '/api/governor/translate', ph: '输入用户原话指令，例如：修复 proxy.mjs 的重试逻辑，不要删任何工具' },
    { k: 'forecast', n: '预测', m: 'POST', ep: '/api/governor/forecast', ph: '输入要预测的原话（时间窗分钟数在高级参数里）' },
    { k: 'lasso', n: '连点圈面', m: 'POST', ep: '/api/governor/lasso', ph: '输入逗号或换行分隔的节点路径，例如：cage-app/proxy.mjs, core/cognitive_exoskeleton.mjs' },
    { k: 'step', n: '棋手手谈', m: 'POST', ep: '/api/go/step', ph: '输入本局目标原话，棋手五心会按事件流自省' },
    { k: 'iterate', n: '改眼迭代', m: 'POST', ep: '/api/go/iterate', ph: '输入本局问题标识，要调的“眼”和新阈值在高级参数里' },
    { k: 'selfcheck', n: '外骨骼自检', m: 'POST', ep: '/api/exoskeleton/self-check', ph: '输入要自检的方案原话' },
    { k: 'dsplan', n: 'DS一键方案', m: 'POST', ep: '/api/governor/taskflow/generate', ph: '输入一句人话需求，经笼子让 DeepSeek 一键生成深度方案并转成任务图' },
    { k: 'limbs', n: '自由肢体', m: 'GET', ep: '/api/limbs/catalog', ph: '无需输入，直接点发送拉取自由肢体目录' },
    { k: 'dsweb', n: 'DS全网方案', m: 'POST', ep: '/api/web/dispatch', ph: '输入一句人话需求：从当前页面调动全网所有器官与全部自由肢体，并经笼子让 DeepSeek 生成深度方案' },
    { k: 'body', n: '身体汇报', m: 'GET', ep: '/api/governor/body-status', ph: '无需输入，直接点发送，用大白话汇报 NewType 整个身体此刻的状态' },
    { k: 'commander', n: '虚拟掌控官', m: 'POST', ep: '/api/commander/run', ph: '输入本次要掌控的目标原话；未确认个性化策略时（G0）只观察记录，不会代行。可随时点「一键接管」' },
    { k: 'mess', n: '理烂摊子', m: 'POST', ep: '/api/situation/partition', ph: '把一坨乱麻（报错、日志、多条需求）粘进来；留空则只整理当前项目现状。点任意格局可展开单块局势' }
  ];
  var GEYES = ['hasteEditsWithoutRun', 'fearRepeatReads', 'stubbornRepeatErrors', 'glideConsecutiveAgrees', 'greedScopeMultiplier'];
  var GMODE_CN = { all: '全部模式', intent: '听懂意图', consequence: '二阶后果', epistemic: '实证核查', perspective: '多视角对撞', rectify: '复盘纠偏' };
  var GZOOM_CN = { local: '局部放大', focus: '聚焦周边', global: '全局拉远' };
  var GEYE_CN = { hasteEditsWithoutRun: '急：改了不跑测试', fearRepeatReads: '怕：反复重读', stubbornRepeatErrors: '轴：重复同一个错', glideConsecutiveAgrees: '滑：连续顺着说', greedScopeMultiplier: '贪：范围越扩越大' };
  var GTHINK_CN = { CLEAR: '清晰可放行', PAUSE_AND_VERIFY: '先停下核实', REFRAME_BEFORE_ACTING: '动手前先换思路' };
  function mcn(m) { return GMODE_CN[m] || m; }
  var G = { open: false, mode: 'all', fn: 'translate', busy: false, adv: { taboos: '', conf: 0.85, zoom: 'focus', radius: 1, win: 60, intro: true, eye: GEYES[0], eyeVal: 1 } };
  var gEls = {};
  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 存不了只对本页生效 */ } }
  function gFn() { return GFNS.filter(function (f) { return f.k === G.fn; })[0] || GFNS[0]; }
  function glines(s) { return String(s || '').split(/[\r\n,，]+/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function gBody(f, text) {
    var a = G.adv;
    switch (f.k) {
      case 'translate': return { text: text, mode: G.mode, userTaboos: glines(a.taboos), readFiles: [], unreadFiles: [], verbalConfidence: a.conf, separateFourSlot: true };
      case 'forecast': return { utterance: text, windowMs: a.win * 60000 };
      case 'lasso': return { points: glines(text), zoom: a.zoom, radius: a.radius, verifiedNodes: [] };
      case 'step': return { traceEvents: [], targetFiles: [], proposedAction: { tool: 'finish' }, introspectionEnabled: a.intro, reasoning: '', userGoal: text };
      case 'iterate': return { issueKey: text, priorIssueHistory: [], candidateEyeKey: a.eye, newValue: a.eyeVal, pruneTarget: null, traceBefore: [], proposedAction: { tool: 'noop' } };
      case 'dsplan': return { prompt: text, mode: G.mode, view: 'plain' };
      case 'dsweb': return { entryPoint: location.pathname || '/', instruction: text, mode: G.mode };
      case 'mess': return { messyText: text, focusFiles: [] };
      case 'commander': return { goal: text, instruction: text, executionReport: { claimedDone: false }, evidence: {}, anomaly: {} };
      case 'selfcheck': return { proposal: text, readFiles: [], unreadFiles: [], verbalConfidence: a.conf };
      default: return null;
    }
  }
  function gSave() { lsSet('nt_gov_open', G.open ? '1' : '0'); lsSet('nt_gov_mode', G.mode); lsSet('nt_gov_fn', G.fn); lsSet('nt_gov_adv', JSON.stringify(G.adv)); }
  function gPaint() {
    var fab = gEls.fab, box = gEls.box; if (!fab) return;
    box.hidden = !G.open; fab.setAttribute('aria-expanded', G.open ? 'true' : 'false');
    gEls.fabMode.textContent = mcn(G.mode); gEls.hdMode.textContent = mcn(G.mode);
    [].forEach.call(gEls.modes.children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-v') === G.mode ? 'true' : 'false'); });
    [].forEach.call(gEls.fns.children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-v') === G.fn ? 'true' : 'false'); });
    var f = gFn(); gEls.ta.placeholder = f.ph;
    gEls.send.disabled = G.busy; gEls.send.textContent = G.busy ? '运行中…' : '发送 · ' + f.n;
    [].forEach.call(gEls.zoom.children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-v') === G.adv.zoom ? 'true' : 'false'); });
    gEls.intro.setAttribute('aria-pressed', G.adv.intro ? 'true' : 'false'); gEls.intro.textContent = '棋手自省：' + (G.adv.intro ? '开' : '关');
  }
  function gSetOpen(v) { G.open = !!v; gSave(); gPaint(); if (G.open) setTimeout(function () { gEls.ta.focus(); }, 0); else if (gEls.fab) gEls.fab.focus(); }
  function gClamp() {
    var b = gEls.box; if (!b || b.hidden || !b.style.left) return;
    var r = b.getBoundingClientRect(), x = Math.max(0, Math.min(window.innerWidth - Math.min(r.width, window.innerWidth), r.left)), y = Math.max(0, Math.min(window.innerHeight - 48, r.top));
    b.style.left = x + 'px'; b.style.top = y + 'px';
  }
  function gStat(pairs) { var s = el('div', 'nt-stat'); pairs.forEach(function (p) { var c = el('div'); c.appendChild(el('b', null, p[1] == null ? '—' : p[1])); c.appendChild(el('span', null, p[0])); s.appendChild(c); }); return s; }
  function gLbl(x) { return x && typeof x === 'object' ? String(x.id || x.node || x.name || x.title || x.key || pretty(x).slice(0, 80)) : String(x); }
  function gRisk(p) { var r = String(p && p.riskLevel || ''); return /high|高|critical/i.test(r) ? 'bad' : /mid|medium|中/i.test(r) ? 'warn' : 'ok'; }
  /* 主区：正常结论 / 概率进度条 / 五心灯 / 标红暂停卡点 */
  function gMain(k, d, b) {
    if (k === 'translate' && d.normalOutput !== undefined) {
      b.appendChild(el('div', 'nt-gov-h', '正常输出（模式：' + mcn(d.mode) + '）')); b.appendChild(tree(d.normalOutput, { open: true }));
      var g = d.governorCommitments;
      if (g) { b.appendChild(gStat([['子任务', (g.subTasks || []).length], ['承诺', (g.commitmentIds || []).length], ['禁忌', (g.attachedTaboos || []).length]])); b.appendChild(badge(g.needConfirm ? '需要用户确认' : '无需确认', g.needConfirm ? 'warn' : 'ok')); if (g.confirmQuestion) b.appendChild(el('div', 'nt-err', '待确认：' + g.confirmQuestion)); }
    } else if (k === 'forecast' && d.possibilities) {
      var sg = d.signals || {}; b.appendChild(gStat([['流态', sg.flowRegime], ['错误率', sg.errorRate], ['在动', sg.activeMovers], ['潜在目标', sg.latentTargets]]));
      if (d.governor && d.governor.needConfirm) b.appendChild(el('div', 'nt-err', '统御官暂停：' + (d.governor.confirmQuestion || '需要确认')));
      d.possibilities.forEach(function (p) { b.appendChild(barRow(p.title || gLbl(p), p.probability, gRisk(p), Math.round((Number(p.probability) || 0) * 100) + '%')); });
    } else if (k === 'lasso' && d.lassoNodes) {
      b.appendChild(gStat([['圈内节点', d.lassoNodes.length], ['连接桥', (d.connectingBridges || []).length], ['标红', (d.redFlags || []).length], ['暂停卡点', (d.pauseCheckpoints || []).length]]));
      if (d.summary) b.appendChild(el('p', 'nt-mute', d.summary));
      (d.redFlags || []).forEach(function (x) { b.appendChild(el('div', 'nt-err', '标红：' + gLbl(x))); });
      (d.pauseCheckpoints || []).forEach(function (c) { b.appendChild(el('div', 'nt-err', '暂停卡点：' + pretty(c))); });
      var sp = d.surfaceProgress; if (sp && sp.totalInLasso) b.appendChild(barRow('已验证 ' + sp.verifiedCount + '/' + sp.totalInLasso, sp.verifiedCount / sp.totalInLasso, sp.verifiedCount / sp.totalInLasso > 0.8 ? 'ok' : 'warn'));
    } else if (k === 'step' && d.selfState) {
      var s = d.selfState, hs = el('div', 'nt-row'); [['haste', '急'], ['fear', '怕'], ['stubborn', '轴'], ['glide', '滑'], ['greed', '贪']].forEach(function (h) { var on = s.hearts && s.hearts[h[0]]; hs.appendChild(badge(h[1] + (on ? ' 亮' : ' 灭'), on ? 'bad' : 'ok')); }); b.appendChild(hs);
      (s.heartAlerts || []).forEach(function (a) { b.appendChild(el('div', 'nt-err', a.heart + '：' + a.detail)); });
      var m = d.nextMove; if (m) b.appendChild(el('div', 'nt-mono', (m.altered ? '已改道 → ' : '原样放行 → ') + (m.actionType || '—') + ' · ' + (m.tool || '—') + (m.target ? ' → ' + m.target : '')));
      var ta = d.thinkingAudit; if (ta) b.appendChild(badge('思维自省：' + (GTHINK_CN[ta.thinkingVerdict] || ta.thinkingVerdict), ta.thinkingVerdict === 'CLEAR' ? 'ok' : 'warn'));
    } else if (k === 'iterate' && d.actionDiff) {
      var r = el('div', 'nt-row'); r.appendChild(badge(d.effective ? '动作真的变了' : '动作没变（无效改眼）', d.effective ? 'ok' : 'bad')); r.appendChild(badge(d.repeat ? '问题复发' : '首次出现', d.repeat ? 'warn' : 'ok')); b.appendChild(r);
      if (d.mutated) b.appendChild(el('div', 'nt-mono', d.mutated.key + ': ' + d.mutated.from + ' → ' + d.mutated.to));
    } else if (k === 'limbs' && d.limbs) {
      b.appendChild(gStat([['肢体', d.total], ['已覆盖类', (d.coveredClasses || []).length], ['缺口类', (d.missingClasses || []).length]]));
      var cv = el('div', 'nt-row'); (d.coveredClasses || []).forEach(function (c) { cv.appendChild(badge(c, 'ok')); }); (d.missingClasses || []).forEach(function (c) { cv.appendChild(badge('缺 ' + c, 'warn')); }); b.appendChild(cv);
    } else if (k === 'dsplan' && d.planTxt) {
      b.appendChild(badge(d.source === 'deepseek_cage' ? 'DeepSeek 经笼子生成 · ' + d.ms + 'ms' : '本地兜底：' + (d.llmError || ''), d.source === 'deepseek_cage' ? 'ok' : 'warn'));
      b.appendChild(gStat([['节点', d.nodeCount], ['重点', d.focusCount], ['断点', d.breakpointCount]]));
      var pf = fold('方案 TXT（可展开）', d.planTxt); pf.querySelector('summary').appendChild(gCopyBtn(d.planTxt)); b.appendChild(pf);
      if (d.rawPlan) b.appendChild(fold('DeepSeek 完整方案原文', d.rawPlan));
      b.appendChild(el('a', 'nt-hub-link', '在统御官里看完整任务图', { href: '/governor' }));
    } else if (k === 'dsweb' && d.plan) {
      var pl = d.plan; b.appendChild(badge(pl.source === 'deepseek_cage' ? 'DeepSeek 经笼子生成 · ' + pl.ms + 'ms' : '本地兜底：' + (pl.llmError || ''), pl.source === 'deepseek_cage' ? 'ok' : 'warn'));
      b.appendChild(gStat([['调动器官', (d.activatedOrgans || []).length], ['自由肢体', d.limbsSummary && d.limbsSummary.total], ['节点', pl.nodeCount], ['重点', pl.focusCount]]));
      b.appendChild(el('div', 'nt-mono', '入口 ' + d.entryPoint + ' · traceId ' + d.traceId + '（到 /data-replay 展开）'));
      b.appendChild(fold('调动的器官与活动空间', { activatedOrgans: d.activatedOrgans, activitySpace: d.activitySpace }));
      var pt = fold('方案 TXT（可展开）', pl.planTxt); pt.querySelector('summary').appendChild(gCopyBtn(pl.planTxt)); b.appendChild(pt);
      if (pl.rawPlan) b.appendChild(fold('DeepSeek 完整方案原文', pl.rawPlan));
      b.appendChild(el('a', 'nt-hub-link', '在统御官里看完整任务图', { href: '/governor' }));
    } else if (k === 'body' && d.humanSummary) {
      b.appendChild(el('div', 'nt-gov-txt', d.humanSummary)); b.appendChild(gStat([['铺点覆盖', d.web && d.web.coveredRatio], ['自由肢体', d.limbs && d.limbs.total], ['收集器记录', d.collector && d.collector.totalRecorded], ['盲点', (d.blindSpots || []).length]]));
    } else if (k === 'mess' && d.globalPicture) {
      gMess(d, b);
    } else if (k === 'commander' && d.decision) {
      gCommander(d, b);
    } else if (k === 'selfcheck' && d.mirror) {
      b.appendChild(el('div', 'nt-mute', '外骨骼自检已返回，4 槽镜与置信度封顶见下方折叠块。'));
    } else b.appendChild(tree(d, { open: true }));
  }
  var CMD_CN = { OBSERVE_AND_RECORD: '只观察记录', REJECT_AND_REDISPATCH: '打回重派', BLOCKED_NEED_HUMAN: '交还给你', HALT_UNRESOLVED_NEED_HUMAN: '未解决·强制停止交还你', ACCEPT_COMPLETION: '验收通过', CONTINUE: '继续施工', TAKEN_OVER: '已被你接管' };
  function gCommander(d, b) {
    var dec = d.run && d.run.decision || {}, lf = d.liftedScope || {};
    b.appendChild(el('div', 'nt-gov-txt', '成熟度 ' + (d.maturity || 'G0') + '：' + (dec.reason || '')));
    b.appendChild(gStat([['成熟度', d.maturity], ['决定', CMD_CN[d.decision] || d.decision], ['尺度', lf.scopeLevel], ['派工队列', (d.dispatchQueue || []).length]]));
    (lf.investigationTasks || []).forEach(function (t) { b.appendChild(el('div', 'nt-mono', t.level + '：' + t.task)); });
    var tk = el('button', 'sm', '一键接管', { type: 'button' });
    tk.addEventListener('click', function () {
      tk.disabled = true;
      NT.post('/api/commander/takeover', { reason: '用户在悬浮统御官点击一键接管' }).then(function (r) { tk.textContent = r && r.takenOver ? '已接管：授权已撤销，冻结 ' + r.frozen + ' 项' : '接管失败'; }, function (e) { tk.disabled = false; tk.textContent = '接管失败：' + (e && e.message || e); });
    });
    b.appendChild(tk);
  }
  var MESS_HEALTH = { STABLE: ['稳', 'ok'], TENSE: ['紧', 'warn'], CRITICAL: ['急', 'bad'] };
  function gMess(d, b) {
    var gp = d.globalPicture, text = G.lastMess || '';
    b.appendChild(el('div', 'nt-gov-txt', gp.humanSummary)); b.appendChild(gStat([['格局', gp.totalSectors], ['节点', gp.totalNodes], ['问题', gp.totalIssues], ['告急', (gp.criticalSectors || []).length]]));
    b.appendChild(el('div', 'nt-gov-h', '推荐处理顺序（点格局看单块局势）'));
    var detail = el('div', 'nt-mess-detail'), byId = {}; (d.sectors || []).forEach(function (s) { byId[s.id] = s; });
    (gp.recommendedOrder || []).forEach(function (o) {
      var s = byId[o.sectorId] || {}, h = MESS_HEALTH[s.healthStatus] || ['?', 'warn'], row = el('div', 'nt-row');
      var btn = el('button', 'sm', o.rank + '. ' + o.name, { type: 'button' }); row.appendChild(btn); row.appendChild(badge(h[0], h[1])); row.appendChild(el('span', 'nt-mute', o.whyFirst));
      btn.addEventListener('click', function () {
        btn.disabled = true; clear(detail); detail.appendChild(el('div', 'nt-empty', '正在展开 ' + o.name + ' …'));
        NT.post('/api/situation/sector', { sectorId: o.sectorId, messyText: text, focusFiles: [] }).then(function (r) { btn.disabled = false; gSector(r, detail); }, function (e) { btn.disabled = false; clear(detail); detail.appendChild(el('div', 'nt-err', '展开失败：' + String(e && e.message || e))); });
      });
      b.appendChild(row);
    });
    b.appendChild(detail);
  }
  function gSector(r, host) {
    clear(host);
    if (!r || r.ok === false) { host.appendChild(el('div', 'nt-err', '展开失败：' + pretty(r && (r.error || r)))); return; }
    var ls = r.localSituation || {}, vm = r.vitalMove || {}, sp = r.spilloverToGlobal || {};
    host.appendChild(el('div', 'nt-gov-h', '单块局势：' + (r.sector && r.sector.name)));
    host.appendChild(el('div', 'nt-gov-txt', ls.rootCause || '')); host.appendChild(badge(ls.narrowedProblem ? '可能把问题看小了' : '范围没看小', ls.narrowedProblem ? 'warn' : 'ok'));
    host.appendChild(el('div', 'nt-gov-txt', '先手急所：' + vm.target + '。' + (vm.firstStep || '')));
    host.appendChild(gStat([['牵连格局', (sp.linkedSectors || []).length], ['未来波及', sp.futureRippleCount], ['无测试泄漏', (sp.unshieldedLeaks || []).length]])); host.appendChild(el('p', 'nt-mute', sp.isolationAdvice || ''));
    (r.actionChecklist || []).forEach(function (a) { host.appendChild(el('div', 'nt-mono', a.step + '. ' + a.action + '  ✔ 验真：' + a.verify)); });
  }
  function gCopyBtn(text) {
    var cp = el('button', 'sm', '复制', { type: 'button' });
    cp.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); copy(text).then(function () { cp.textContent = '已复制'; }, function () { cp.textContent = '复制失败'; }); }); return cp;
  }
  function gAddMsg(role, node) { var w = el('div', 'nt-gov-msg ' + role); w.appendChild(node); gEls.msgs.appendChild(w); gEls.msgs.scrollTop = gEls.msgs.scrollHeight; return w; }
  function gReply(f, res, ms, input) {
    var bub = el('div', 'nt-gov-bub'), bad = !res || res.ok === false || !!res.error || res.httpStatus >= 400;
    var meta = el('div', 'nt-gov-meta'); meta.appendChild(badge(bad ? '失败' : '成功', bad ? 'bad' : 'ok')); meta.appendChild(el('span', 'nt-mono', f.m + ' ' + f.ep)); meta.appendChild(el('span', null, ms + ' ms')); bub.appendChild(meta);
    if (bad) bub.appendChild(el('div', 'nt-err', '接口报错：' + pretty(res && (res.error || res))));
    else gMain(f.k, res, bub);
    var mirror = res && (res.fourSlotMirror || res.mirror);
    if (mirror) bub.appendChild(fold('四段论反向翻译镜', mirror));
    if (input) bub.appendChild(fold('本次请求入参（原文）', input));
    var raw = pretty(res), fd = fold('原始 JSON', raw); fd.querySelector('summary').appendChild(gCopyBtn(raw)); bub.appendChild(fd);
    gAddMsg('gov', bub);
  }
  function gSend() {
    if (G.busy) return; var f = gFn(), text = gEls.ta.value.trim();
    if (f.m !== 'GET' && f.k !== 'mess' && !text) { gAddMsg('gov', el('div', 'nt-err', '「' + f.n + '」需要输入内容：' + f.ph)); return; }
    var body = gBody(f, text); if (f.k === 'mess') G.lastMess = text;
    if (f.k === 'lasso' && !body.points.length) { gAddMsg('gov', el('div', 'nt-err', '连点圈面至少需要 1 个节点')); return; }
    var u = el('div', 'nt-gov-bub'), tag = el('div', 'nt-gov-meta'); tag.appendChild(badge(mcn(G.mode), 'brand')); tag.appendChild(badge(f.n)); u.appendChild(tag); u.appendChild(el('div', 'nt-gov-txt', text || '（无输入）')); gAddMsg('user', u);
    gEls.ta.value = ''; G.busy = true; gPaint(); var t0 = performance.now();
    var p = f.m === 'GET' ? NT.get(f.ep) : NT.post(f.ep, body);
    p.then(function (r) { return r; }, function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) { G.busy = false; gPaint(); gReply(f, r, Math.round(performance.now() - t0), body); });
  }
  function gPills(items, cls, onPick) {
    var host = el('div', cls, null, { role: 'group' });
    items.forEach(function (it) { var b = el('button', null, it[1], { type: 'button', 'data-v': it[0], 'aria-pressed': 'false' }); b.addEventListener('click', function () { onPick(it[0]); }); host.appendChild(b); });
    return host;
  }
  /* 数字步进框（替代原生 range）：± 按钮 + 数字输入，预设档位另用按钮胶囊 */
  function gNum(label, key, min, max, step, presets) {
    var wrap = el('div', 'nt-gov-adv-row'), id = 'nt-gov-adv-' + key; wrap.appendChild(el('label', null, label, { for: id }));
    var ctl = el('div', 'nt-gov-step'), inp = el('input', null, null, { type: 'number', id: id, min: String(min), max: String(max), step: String(step), inputmode: 'decimal' });
    function put(v) { v = Number(v); if (!isFinite(v)) v = G.adv[key]; v = Math.max(min, Math.min(max, Math.round(v / step) * step)); v = Math.round(v * 1000) / 1000; G.adv[key] = v; inp.value = String(v); gSave(); }
    var dec = el('button', null, '−', { type: 'button', 'aria-label': label + ' 减' }), inc = el('button', null, '+', { type: 'button', 'aria-label': label + ' 加' });
    dec.addEventListener('click', function () { put(G.adv[key] - step); }); inc.addEventListener('click', function () { put(G.adv[key] + step); });
    inp.addEventListener('change', function () { put(inp.value); });
    ctl.appendChild(dec); ctl.appendChild(inp); ctl.appendChild(inc); (presets || []).forEach(function (p) { var b = el('button', 'nt-gov-pre', String(p), { type: 'button' }); b.addEventListener('click', function () { put(p); }); ctl.appendChild(b); });
    wrap.appendChild(ctl); wrap.sync = function () { inp.value = String(G.adv[key]); }; gEls.nums.push(wrap); return wrap;
  }
  function gAdvanced() {
    var d = el('details', 'nt-gov-adv'); d.appendChild(el('summary', null, '高级参数'));
    var body = el('div', 'nt-gov-adv-b'); gEls.nums = [];
    body.appendChild(el('label', null, '红线禁忌（逗号或换行分隔，仅「翻译」使用）', { for: 'nt-gov-taboos' }));
    var tb = el('textarea', null, null, { id: 'nt-gov-taboos', rows: '2', placeholder: '不准删工具, 不准只改措辞' }); tb.value = G.adv.taboos; tb.addEventListener('input', function () { G.adv.taboos = tb.value; gSave(); }); body.appendChild(tb);
    gEls.intro = el('button', 'nt-gov-tog', '棋手自省', { type: 'button', 'aria-pressed': 'true' }); gEls.intro.addEventListener('click', function () { G.adv.intro = !G.adv.intro; gSave(); gPaint(); }); body.appendChild(gEls.intro);
    body.appendChild(gNum('口头自信度（0~1）', 'conf', 0, 1, 0.05, [0.5, 0.85, 1]));
    body.appendChild(el('label', null, '圈面缩放档位'));
    gEls.zoom = gPills([['local', GZOOM_CN.local], ['focus', GZOOM_CN.focus], ['global', GZOOM_CN.global]], 'nt-gov-pills', function (v) { G.adv.zoom = v; gSave(); gPaint(); }); body.appendChild(gEls.zoom);
    body.appendChild(gNum('圈面半径（几圈）', 'radius', 1, 3, 1, [1, 2, 3]));
    body.appendChild(gNum('预测时间窗（分钟）', 'win', 5, 1440, 5, [15, 60, 240, 1440]));
    body.appendChild(el('label', null, '要调的那个“眼”', { for: 'nt-gov-eye' }));
    var eyes = el('div', 'nt-gov-pills', null, { id: 'nt-gov-eye', role: 'group' });
    GEYES.forEach(function (k) { var b = el('button', null, GEYE_CN[k] || k, { type: 'button', 'aria-pressed': k === G.adv.eye ? 'true' : 'false' }); b.addEventListener('click', function () { G.adv.eye = k; [].forEach.call(eyes.children, function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); }); gSave(); }); eyes.appendChild(b); });
    body.appendChild(eyes); body.appendChild(gNum('新阈值（整数 ≥ 1）', 'eyeVal', 1, 99, 1, [1, 2, 3]));
    d.appendChild(body); return d;
  }
  function gDrag(handle, box) {
    var sx = 0, sy = 0, ox = 0, oy = 0, on = false;
    handle.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('button')) return;
      var r = box.getBoundingClientRect(); on = true; sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      box.style.left = ox + 'px'; box.style.top = oy + 'px'; box.style.right = 'auto'; box.style.bottom = 'auto';
      try { handle.setPointerCapture(e.pointerId); } catch (x) { /* 不支持就靠 window 级兜底 */ } e.preventDefault();
    });
    handle.addEventListener('pointermove', function (e) {
      if (!on) return; var w = box.offsetWidth;
      box.style.left = Math.max(0, Math.min(window.innerWidth - Math.min(w, window.innerWidth), ox + e.clientX - sx)) + 'px';
      box.style.top = Math.max(0, Math.min(window.innerHeight - 48, oy + e.clientY - sy)) + 'px';
    });
    function end() { if (!on) return; on = false; lsSet('nt_gov_pos', JSON.stringify({ x: parseFloat(box.style.left) || 0, y: parseFloat(box.style.top) || 0 })); }
    handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
  }
  function buildGov() {
    if (document.getElementById('nt-gov-fab')) return;
    var m = lsGet('nt_gov_mode', 'all'); if (GMODES.indexOf(m) >= 0) G.mode = m;
    var fnk = lsGet('nt_gov_fn', 'translate'); if (GFNS.some(function (f) { return f.k === fnk; })) G.fn = fnk;
    try { var a = JSON.parse(lsGet('nt_gov_adv', '{}')); if (a && typeof a === 'object') for (var k in G.adv) if (a[k] !== undefined && typeof a[k] === typeof G.adv[k]) G.adv[k] = a[k]; } catch (e) { /* 坏数据用默认值 */ }
    var onGov = norm(location.pathname) === '/governor';
    G.open = onGov ? true : lsGet('nt_gov_open', '0') === '1';
    var fab = el('button', null, null, { id: 'nt-gov-fab', type: 'button', 'aria-controls': 'nt-gov-float', 'aria-expanded': 'false', title: '统御官 · 切换模式（Alt+G）' });
    fab.appendChild(svg('M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z')); fab.appendChild(el('span', null, '统御官 · 切换模式')); gEls.fabMode = el('b', 'nt-gov-mode', mcn(G.mode)); fab.appendChild(gEls.fabMode);
    fab.addEventListener('click', function () { gSetOpen(!G.open); });
    var box = el('section', null, null, { id: 'nt-gov-float', role: 'dialog', 'aria-label': '统御官中枢对话框' }); box.hidden = true;
    var hd = el('div', 'nt-gov-hd', null, { title: '按住标题栏拖动' }); hd.appendChild(el('b', null, '统御官中枢')); gEls.hdMode = el('span', 'nt-gov-mode', mcn(G.mode)); hd.appendChild(gEls.hdMode); hd.appendChild(el('span', 'nt-gov-grow'));
    var clr = el('button', null, '清空', { type: 'button', 'aria-label': '清空对话' }); clr.addEventListener('click', function () { clear(gEls.msgs); });
    var mini = el('button', null, '最小化', { type: 'button', 'aria-label': '最小化' }); mini.addEventListener('click', function () { box.classList.toggle('mini'); });
    var cls = el('button', null, '关闭', { type: 'button', 'aria-label': '关闭（Esc）' }); cls.addEventListener('click', function () { gSetOpen(false); });
    hd.appendChild(clr); hd.appendChild(mini); hd.appendChild(cls); box.appendChild(hd);
    var wrap = el('div', 'nt-gov-body');
    gEls.modes = gPills(GMODES.map(function (x) { return [x, mcn(x)]; }), 'nt-gov-pills', function (v) { G.mode = v; gSave(); gPaint(); }); wrap.appendChild(gEls.modes);
    gEls.fns = gPills(GFNS.map(function (f) { return [f.k, f.n]; }), 'nt-gov-pills fns', function (v) { G.fn = v; gSave(); gPaint(); }); wrap.appendChild(gEls.fns);
    gEls.msgs = el('div', 'nt-gov-msgs', null, { id: 'nt-gov-messages', 'aria-live': 'polite' }); wrap.appendChild(gEls.msgs);
    var inp = el('div', 'nt-gov-in'); gEls.ta = el('textarea', null, null, { rows: '2', 'aria-label': '统御官输入' });
    function fit() { gEls.ta.style.height = 'auto'; gEls.ta.style.height = Math.min(gEls.ta.scrollHeight, 140) + 'px'; }
    gEls.ta.addEventListener('input', fit); gEls.ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); gSend(); } });
    gEls.send = el('button', 'primary', '发送', { type: 'button' }); gEls.send.addEventListener('click', gSend);
    inp.appendChild(gEls.ta); inp.appendChild(gEls.send); wrap.appendChild(inp); wrap.appendChild(gAdvanced()); box.appendChild(wrap);
    document.body.appendChild(fab); document.body.appendChild(box); gDrag(hd, box);
    gEls.fab = fab; gEls.box = box; gEls.nums.forEach(function (n) { n.sync(); });
    try { var pos = JSON.parse(lsGet('nt_gov_pos', 'null')); if (pos && isFinite(pos.x) && isFinite(pos.y)) { box.style.left = pos.x + 'px'; box.style.top = pos.y + 'px'; box.style.right = 'auto'; box.style.bottom = 'auto'; } } catch (e2) { /* 位置坏了回右下角 */ }
    gPaint(); gClamp();
    gAddMsg('gov', el('div', 'nt-gov-bub nt-mute', '选模式与功能，在下方输入后按 Ctrl+Enter 发送。每次请求入参与原始 JSON 都可展开复制。'));
    window.addEventListener('resize', gClamp);
    document.addEventListener('keydown', function (e) {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'g' || e.key === 'G') && getTier() !== 'beginner') { e.preventDefault(); gSetOpen(!G.open); }
      else if (e.key === 'Escape' && G.open && !(drawer && drawer.classList.contains('show'))) gSetOpen(false);
    });
    window.addEventListener('storage', function (e) { if (e.key === 'nt_gov_mode' && GMODES.indexOf(e.newValue) >= 0) { G.mode = e.newValue; gPaint(); } });
    window.NT.gov = { open: function () { gSetOpen(true); }, close: function () { gSetOpen(false); }, setMode: function (v) { if (GMODES.indexOf(v) >= 0) { G.mode = v; gSave(); gPaint(); } } };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { build(); buildHub(); buildGov(); }); else { build(); buildHub(); buildGov(); }
})();
