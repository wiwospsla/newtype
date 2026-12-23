// runtime/plugin_runner.mjs - Bounded Runtime Plugin Hook Executor & Second-Implementation Swap Harness (L4 extension_seams).
// Lets NewType v3 execute registered hooks (onBrief, onProxyPre, onFeedback, onCollapse, onContextCompress)
// with hot-swappable implementations, zero core rewrites, strict fail-safe isolation, and rollback.
// Zero external dependencies; strict <= 160L, <= 140 cols, no raw newline split, no empty catch.

export function createPluginRunner({ registry = null } = {}) {
  const impls = new Map();
  const prevImpls = new Map();
  const activeByHook = new Map();
  const history = [];

  const record = (ev) => {
    history.push({ at: Date.now(), ...ev });
    if (history.length > 64) history.splice(0, history.length - 64);
  };

  function registerImpl(pluginId, handlerMap = {}) {
    const id = String(pluginId || '').trim();
    if (!id || !handlerMap || typeof handlerMap !== 'object') {
      return { ok: false, code: 'INVALID_PLUGIN_IMPL' };
    }
    if (impls.has(id)) prevImpls.set(id, impls.get(id));
    impls.set(id, { ...handlerMap });
    for (const hook of Object.keys(handlerMap)) {
      if (!activeByHook.has(hook)) activeByHook.set(hook, id);
    }
    record({ op: 'register', pluginId: id, hooks: Object.keys(handlerMap) });
    return { ok: true, pluginId: id, hooks: Object.keys(handlerMap), hasPrevious: prevImpls.has(id) };
  }

  function swapActiveImpl(hook, nextPluginId) {
    const h = String(hook || '').trim();
    const id = String(nextPluginId || '').trim();
    const impl = impls.get(id);
    if (!impl || typeof impl[h] !== 'function') {
      return { ok: false, code: 'HOOK_IMPL_NOT_FOUND', hook: h, pluginId: id };
    }
    const prevId = activeByHook.get(h) || null;
    if (prevId) {
      prevImpls.set(`hook:${h}`, prevId);
    }
    activeByHook.set(h, id);
    record({ op: 'swap', hook: h, from: prevId, to: id });
    return { ok: true, hook: h, previousPluginId: prevId, activePluginId: id };
  }

  function rollbackHook(hook) {
    const h = String(hook || '').trim();
    const prevId = prevImpls.get(`hook:${h}`);
    if (!prevId || !impls.has(prevId)) {
      return { ok: false, code: 'NO_ROLLBACK_TARGET', hook: h };
    }
    const curId = activeByHook.get(h) || null;
    activeByHook.set(h, prevId);
    prevImpls.delete(`hook:${h}`);
    record({ op: 'rollback', hook: h, from: curId, to: prevId });
    return { ok: true, hook: h, rolledBackFrom: curId, restoredPluginId: prevId };
  }

  function runHook(hook, payload = {}) {
    const h = String(hook || '').trim();
    const activeId = activeByHook.get(h) || null;
    if (!activeId) return { ok: true, hook: h, executed: false, reason: 'NO_ACTIVE_IMPL', output: payload };
    const regList = registry ? (registry.list?.()?.plugins || []) : null;
    const regEntry = regList ? regList.find((p) => p.id === activeId) : null;
    if (regEntry && regEntry.enabled === false) {
      return { ok: true, hook: h, executed: false, reason: 'PLUGIN_DISABLED', pluginId: activeId, output: payload };
    }
    const fn = impls.get(activeId)?.[h];
    if (typeof fn !== 'function') {
      return { ok: false, hook: h, code: 'MISSING_HANDLER', pluginId: activeId, output: payload };
    }
    try {
      const output = fn(payload);
      record({ op: 'run', hook: h, pluginId: activeId, ok: true });
      return { ok: true, hook: h, executed: true, pluginId: activeId, output };
    } catch (err) {
      const msg = String(err?.message ?? err);
      record({ op: 'run', hook: h, pluginId: activeId, ok: false, error: msg });
      return { ok: false, hook: h, executed: true, pluginId: activeId, code: 'PLUGIN_THROW', error: msg, output: payload };
    }
  }

  function runSwapSelfTest(hook = 'onBrief') {
    const h = String(hook || 'onBrief');
    const idA = 'seam_impl_v1';
    const idB = 'seam_impl_v2';
    const savedActive = activeByHook.get(h) || null;
    registerImpl(idA, { [h]: (p) => ({ ...p, seamTag: 'impl_v1' }) });
    registerImpl(idB, { [h]: (p) => ({ ...p, seamTag: 'impl_v2' }) });
    activeByHook.set(h, idA);
    const r1 = runHook(h, { sample: true });
    const sw = swapActiveImpl(h, idB);
    const r2 = runHook(h, { sample: true });
    const rb = rollbackHook(h);
    const r3 = runHook(h, { sample: true });
    // Restore whatever existed before self-test so callers are untouched.
    if (savedActive) activeByHook.set(h, savedActive);
    else activeByHook.delete(h);
    const seamVerified = r1.ok && r2.ok && sw.ok && r1.output?.seamTag === 'impl_v1' && r2.output?.seamTag === 'impl_v2';
    const rollbackVerified = rb.ok && r3.ok && r3.output?.seamTag === 'impl_v1';
    return {
      ok: seamVerified && rollbackVerified,
      schema: 'newtype.plugin_seam_check.v1',
      hook: h,
      seamVerified,
      rollbackVerified,
      trace: [r1.output?.seamTag, r2.output?.seamTag, r3.output?.seamTag],
    };
  }

  return {
    registerImpl,
    swapActiveImpl,
    rollbackHook,
    runHook,
    runSwapSelfTest,
    status: () => ({
      registeredIds: [...impls.keys()],
      activeHooks: Object.fromEntries(activeByHook.entries()),
      recentEvents: history.slice(-12),
    }),
  };
}
