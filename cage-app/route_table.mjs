// cage-app/route_table.mjs — 声明式路由表（零依赖）：每条路由显式写明 { method, path, auth, handler }，分发时先验权限再进 handler
const AUTHS = new Set(['public', 'admin']);
const keyOf = (method, p) => `${String(method).toUpperCase()} ${p}`;

/** 建表：任何一条声明不合法（缺 handler / auth 不是 public|admin / path 不以 / 开头 / 重复）立刻抛错，启动期就暴露，不留到运行时 */
export function createRouteTable(routes = []) {
  const map = new Map();
  for (const r of Array.isArray(routes) ? routes : []) {
    const tag = JSON.stringify({ method: r?.method, path: r?.path, auth: r?.auth });
    if (!r || !r.method || typeof r.handler !== 'function') throw new Error(`route_table: 路由缺 method 或 handler ${tag}`);
    if (!AUTHS.has(r.auth)) throw new Error(`route_table: auth 只能是 public|admin ${tag}`);
    if (typeof r.path !== 'string' || !r.path.startsWith('/')) throw new Error(`route_table: path 必须以 / 开头 ${tag}`);
    const key = keyOf(r.method, r.path);
    if (map.has(key)) throw new Error(`route_table: 重复路由 ${key}`);
    map.set(key, { method: String(r.method).toUpperCase(), path: r.path, auth: r.auth, handler: r.handler });
  }
  const add = (more = []) => { for (const r of createRouteTable(more).map.values()) { const key = keyOf(r.method, r.path); if (map.has(key)) throw new Error('route_table: 重复路由 ' + key); map.set(key, r); } };
  return { map, add, list: () => [...map.values()].map(({ method, path, auth }) => ({ method, path, auth })) };
}

/**
 * 分发：ctx = { method, pathname, isAdmin, ... }（原样透传给 handler）。
 * 未命中 → { handled: false }，调用方继续走原有分支；admin 路由没权限 → 403，handler 不会被调用；
 * handler 返回 { status, body }（缺省 200）；handler 抛错 → 500，绝不让异常冒出去。
 */
export async function dispatchRoute(table, ctx = {}) {
  const route = table?.map?.get(keyOf(ctx.method || 'GET', ctx.pathname || '/'));
  if (!route) return { handled: false };
  if (route.auth === 'admin' && !ctx.isAdmin) return { handled: true, status: 403, body: { ok: false, error: 'admin_required' } };
  try {
    const out = (await route.handler(ctx)) || {};
    // handler 可选返回 { text, contentType } 输出纯文本（如 Prometheus）；不带 text 时行为与之前完全一致
    return { handled: true, status: out.status ?? 200, body: out.body, ...(typeof out.text === 'string' ? { text: out.text, contentType: String(out.contentType || 'text/plain; charset=utf-8') } : {}) };
  } catch (err) {
    return { handled: true, status: 500, body: { ok: false, error: 'route_handler_failed', message: String(err?.message || err) } };
  }
}
