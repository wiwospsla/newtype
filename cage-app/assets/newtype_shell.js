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
  /* ---------- 全站常驻悬浮统御官对话框：#nt-gov-fab + #nt-gov-float（Alt+G 开合，Esc 收起，标题栏可拖拽） ---------- */
  var GMODES = ['all', 'intent', 'consequence', 'epistemic', 'perspective', 'rectify'];
  var GFNS = [
    { k: 'translate', n: '翻译', m: 'POST', ep: '/api/governor/translate', ph: '输入用户原话指令，例如：修复 proxy.mjs 的重试逻辑，不要删任何工具' },
    { k: 'forecast', n: '预测', m: 'POST', ep: '/api/governor/forecast', ph: '输入要预测的原话（时间窗分钟数在高级参数里）' },
    { k: 'lasso', n: '连点圈面', m: 'POST', ep: '/api/governor/lasso', ph: '输入逗号或换行分隔的节点路径，例如：cage-app/proxy.mjs, core/cognitive_exoskeleton.mjs' },
    { k: 'step', n: '棋手手谈', m: 'POST', ep: '/api/go/step', ph: '输入本局目标原话，棋手五心会按事件流自省' },
    { k: 'iterate', n: '改眼迭代', m: 'POST', ep: '/api/go/iterate', ph: '输入本局问题标识，要调的“眼”和新阈值在高级参数里' },
    { k: 'selfcheck', n: '外骨骼自检', m: 'POST', ep: '/api/exoskeleton/self-check', ph: '输入要自检的方案原话' },
    { k: 'limbs', n: '自由肢体', m: 'GET', ep: '/api/limbs/catalog', ph: '无需输入，直接点发送拉取自由肢体目录' }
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
    } else if (k === 'selfcheck' && d.mirror) {
      b.appendChild(el('div', 'nt-mute', '外骨骼自检已返回，4 槽镜与置信度封顶见下方折叠块。'));
    } else b.appendChild(tree(d, { open: true }));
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
    if (f.m !== 'GET' && !text) { gAddMsg('gov', el('div', 'nt-err', '「' + f.n + '」需要输入内容：' + f.ph)); return; }
    var body = gBody(f, text);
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
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'g' || e.key === 'G')) { e.preventDefault(); gSetOpen(!G.open); }
      else if (e.key === 'Escape' && G.open && !(drawer && drawer.classList.contains('show'))) gSetOpen(false);
    });
    window.addEventListener('storage', function (e) { if (e.key === 'nt_gov_mode' && GMODES.indexOf(e.newValue) >= 0) { G.mode = e.newValue; gPaint(); } });
    window.NT.gov = { open: function () { gSetOpen(true); }, close: function () { gSetOpen(false); }, setMode: function (v) { if (GMODES.indexOf(v) >= 0) { G.mode = v; gSave(); gPaint(); } } };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { build(); buildGov(); }); else { build(); buildGov(); }
})();
