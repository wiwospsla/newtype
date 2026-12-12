// cage-app/commander_report_txt.mjs — 【统御官阶段汇报 TXT】生成器（纯函数，零依赖）。
// 面向「离开电脑回来想一眼看全」的小白 + 开发者：8 节固定标题，缺数据就写「未提供」，绝不编造、不瞒报。
export const REPORT_SECTIONS = Object.freeze(['【一、一句话结论】', '【二、刚刚实际完成了什么（带证据）】', '【三、还没通过 / 暂不支持的（绝不瞒报）】', '【四、真实测试与核验结果】', '【五、小白体验自查】', '【六、当前卡点与风险】', '【七、下一步自动要干什么】', '【八、什么时候需要你回来拍板】']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const o = (v) => (isObj(v) ? v : {});
const t = (v, d = '未提供') => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 300) || d : d);
const list = (a) => (Array.isArray(a) ? a.map((x) => t(x, '')).filter(Boolean) : []);

/** 红/黄/绿灯：有阻塞或被人接管 → 红；有未通过项或证据缺口 → 黄；其余 → 绿。 */
function lamp({ run, blocker, vroidStatus, fails, showVroid }) {
  const phase = t(o(run).deliveryPhase, ''); if (blocker || /BLOCKED|HALTED/.test(phase) || o(vroidStatus).undoCorrupt === true && showVroid) return '红灯';
  if (fails.length || (phase && !/DELIVERED|INDEPENDENTLY_VERIFIED/.test(phase))) return '黄灯'; return '绿灯';
}
const VROID_GOAL_RE = /vroid|vrm|角色|捏人/i;
export function buildCommanderReportTxt({ run, bodyStatus, vroidStatus, collectorHealth, nextStep, blocker, includeVroid = false, now = Date.now() } = {}) {
  const r = o(run);
  // 防串台：只有当前任务目标明确与 VRoid 相关、调用方明确要求附带，或根本没有任务（用户主动查角色）时，才输出角色内容
  const goalText = `${t(r.goal, '')} ${t(o(r.run).input?.goal, '')} ${t(o(r.input).goal, '')}`;
  const hasTask = !!(r.runId || r.run || goalText.trim());
  const showVroid = includeVroid === true || VROID_GOAL_RE.test(goalText) || !hasTask; const v = o(vroidStatus); const b = o(bodyStatus); const c = o(collectorHealth); const w = o(v.working); const done = []; const fails = []; const tests = [];
  const decision = t(r.finalDecision ?? r.decision?.decision ?? o(r.decision).decision, ''); const phase = t(r.deliveryPhase, '');
  if (r.runId) done.push(`统御官运行 ${t(r.runId)}：裁决=${decision || '未提供'}，交付阶段=${phase || '无交付生命周期'}`);
  if (showVroid && v.exists) done.push(`角色文件已就绪：高度系数 ${t(w.parameters?.heightScale)}，外套 ${w.layers?.base_coat?.on ? `开(${t(w.layers.base_coat.color)})` : '关'}，点缀 ${w.layers?.accent_trim?.on ? `开(${t(w.layers.accent_trim.color)})` : '关'}${v.imported ? '，已导入外部真实 VRM' : '，当前是测试夹具占位模型，不是真实 VRoid 导出角色'}`);
  if (!done.length) done.push('本轮没有可核实的新完成项（没有运行记录，也没有角色文件）。');
  if (showVroid) fails.push('VRoid Studio 桌面界面自动化：暂不可用（nativeVroidGuiEdit=UNAVAILABLE），只支持标准 .vrm 文件工作流。');
  if (/BLOCKED|HALTED/.test(phase)) fails.push(`统御官被卡住：${phase}，需要人处理。`); if (blocker) fails.push(`卡点：${t(blocker)}`);
  if (showVroid && v.undoCorrupt) fails.push('撤销历史文件损坏，已拒绝继续写入（不会被静默覆盖）。');
  if (showVroid) { if (v.independentSha256) tests.push(`角色文件独立读盘 SHA-256（64 位）：${v.independentSha256}`); else tests.push('角色文件 SHA-256：尚无文件可读。'); tests.push(`可撤销步数：${v.undoDepth === null || v.undoDepth === undefined ? '未提供' : v.undoDepth}`); }
  if (Number.isFinite(r.run?.input?.evidence?.exitCode)) tests.push(`最近验证命令退出码：${r.run.input.evidence.exitCode}`);
  tests.push(`收集器健康：${c.ok === false ? '异常' : c.ok === true ? '正常' : '未提供'}${Number.isFinite(c.total) ? `，已记录 ${c.total} 条` : ''}`);
  const lamps = lamp({ run: r, blocker, vroidStatus: v, fails, showVroid }); const headline = lamps === '绿灯' ? '现在可以用，当前阶段已通过独立核验。' : lamps === '黄灯' ? '部分可用，仍有未通过或未核验的部分，详见第三节。' : '暂时不能放手，被卡住或需要人处理，详见第六节。';
  const next = t(nextStep, '') || (/BLOCKED|HALTED/.test(phase) ? '等待你处理卡点后再继续，期间不再自动改动。' : '保持观察，下一次运行时自动复核并更新本汇报。');
  const bodyLine = b.ok === false ? '整体状态读取失败。' : Object.keys(b).length ? `整体状态：${t(b.summary ?? b.honestStatusText ?? b.status, '已读取')}` : '整体状态：未提供。';
  const parts = [
    `${REPORT_SECTIONS[0]}\n${lamps}：${headline}\n${bodyLine}`,
    `${REPORT_SECTIONS[1]}\n${done.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
    `${REPORT_SECTIONS[2]}\n${fails.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
    `${REPORT_SECTIONS[3]}\n${tests.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
    `${REPORT_SECTIONS[4]}\n1. 10 秒能不能点开：${showVroid ? '首页「AI 角色工坊」一键进入，一句话输入框即可开始。' : '首页「✨ 一键许愿并做成可用程序」一键进入。'}\n2. 有没有黑话/乱码：技术细节（SHA-256、原始 JSON）默认折叠在「查看技术详情」里。\n3. 能不能一键撤销：${!showVroid ? '本任务没有可撤销的界面改动，撤销情况见各应用自己的汇报。' : v.undoDepth > 0 ? `能，还可撤销 ${v.undoDepth} 步（刷新或重启后依然有效）。` : '当前没有可撤销的步骤（还没改过，或历史为空）。'}`,
    `${REPORT_SECTIONS[5]}\n${blocker ? `1. ${t(blocker)}` : '1. 暂无阻塞性卡点。'}\n${showVroid ? '\n2. 风险：原生 VRoid Studio 无官方外部 API，无法替你操作桌面界面。' : ''}${list(r.run?.epistemic?.evidenceGaps).length ? `\n3. 证据缺口：${list(r.run.epistemic.evidenceGaps).join('；')}` : ''}`,
    `${REPORT_SECTIONS[6]}\n${next}`,
    `${REPORT_SECTIONS[7]}\n${showVroid ? '1. 需要把「测试夹具」换成你自己的真实 VRoid 导出文件时。\n' : ''}1. 出现红灯，或统御官提示被接管 / 授权不足时。\n2. 想让统御官替你做不可撤销的操作（删除、发布）之前。`,
  ];
  return `统御官阶段汇报\n生成时间：${new Date(now).toISOString()}\n运行编号：${t(r.runId, '无（现场实时生成）')}\n\n${parts.join('\n\n')}\n`;
}
