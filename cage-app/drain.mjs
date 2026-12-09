// cage-app/drain.mjs — 优雅排水：先摘流量（readyz 503 + 新请求 503 Retry-After），等在途请求跑完，超时才强断。零外部依赖。

export function createDrainController({ drainTimeoutMs = Number(process.env.CAGE_DRAIN_MS || 5000), closeDelayMs = Number(process.env.CAGE_DRAIN_CLOSE_DELAY_MS || 0) } = {}) {
  let draining = false;
  let inflight = 0;
  let onIdle = null;
  /** 登记一个在途请求；返回的 done() 幂等 */
  function trackRequest() {
    inflight += 1; let ended = false;
    return () => {
      if (ended) return; ended = true; inflight -= 1;
      if (inflight === 0 && onIdle) onIdle();
    };
  }
  /**
   * 开始排水：draining=true → 延迟 closeDelayMs（让负载均衡先从 readyz 看到 503）→ server.close()；
   * 在途归零后关空闲连接；超过 drainTimeoutMs 仍有在途才 onForceClose + closeAllConnections。
   * 返回 Promise<{ forced, inflightAtTimeout }>，server 完全关闭后 resolve。
   */
  function startDrain(server, { onForceClose } = {}) {
    draining = true;
    return new Promise((resolve) => {
      let forced = false; let inflightAtTimeout = 0; let finished = false;
      const timers = [];
      const finish = () => { if (finished) return; finished = true; timers.forEach(clearTimeout); onIdle = null; resolve({ forced, inflightAtTimeout }); };
      onIdle = () => { server.closeIdleConnections?.(); };
      const closeNow = () => { server.close(() => finish()); server.closeIdleConnections?.(); };
      const delay = Math.max(0, Number(closeDelayMs) || 0);
      timers.push(setTimeout(closeNow, delay));
      timers.push(setTimeout(() => {
        if (finished) return;
        if (inflight > 0) { forced = true; inflightAtTimeout = inflight; try { onForceClose?.({ inflight }); } finally { server.closeAllConnections?.(); } }
        else server.closeAllConnections?.();
      }, Math.max(delay, Number(drainTimeoutMs) || 0)));
    });
  }
  return { isDraining: () => draining, inflightCount: () => inflight, trackRequest, startDrain, reset: () => { draining = false; } };
}
