// tools/go_coder_glue.mjs — caged_coder 与围棋棋手闭环(core/go_player_loop.mjs)的胶水：真实工具执行记录 → traceEvents → 自省状态 / 真改下一步
import { computeSelfState, decideNextMove, reconstructBoardFromTrace } from '../core/go_player_loop.mjs';
const KIND = { read_file: 'read', edit_file: 'edit', write_file: 'edit', write_big_code: 'edit', run_node_test: 'test' };
export function createGoTracker() {
  const events = []; const redirects = []; const edited = new Set();
  return {
    events, redirects,
    /** A2/A5：开自省时未读就 edit_file → 原 edit 不执行，真换成先手 read_file；返回改道后的工具输出，不改道返回 null。 */
    guard(name, args, readFn, step) {
      if (name !== 'edit_file' || !args?.rel_path) return null;
      const mv = decideNextMove({ selfState: computeSelfState(events, { targetFiles: [args.rel_path] }), proposedAction: { tool: name, target: args.rel_path } });
      if (!mv.altered || mv.reason !== 'UNREAD_BEFORE_EDIT') return null;
      redirects.push({ step, from: name, to: mv.tool, target: mv.target }); events.push({ type: 'read', target: args.rel_path, ok: true, ts: events.length });
      return `[GO_PLAYER:${mv.reason}] 未读先改，已改道为先 read_file（原 edit 未执行），内容如下，请据此重新 edit_file：\n${readFn({ rel_path: args.rel_path })}`;
    },
    record(name, args, out, bad, testRed) {
      const type = KIND[name]; if (!type || String(out).startsWith('[GO_PLAYER:')) return;
      const target = String(args?.rel_path ?? name).replaceAll('\\', '/'); if (type === 'edit' && !bad) edited.add(target);
      if (name === 'write_file' && !bad) events.push({ type: 'read', target, ok: true, ts: events.length }); // 自己整文件写出的内容 = 已知内容，后续 edit 不算未读先改
      events.push({ type, target, ok: !(bad || testRed), ...(bad || testRed ? { errorSig: String(out).split('\n')[0].slice(0, 80) } : {}), ts: events.length });
    },
    /** 决策点：fns 由 caged_coder 从 go_player_loop 注入；结果写入 traceRow，需要纠偏时返回提示文本（否则 null）。 */
    witness(fns, { msg, calls, task, edited: ed, traceRow }) {
      if (!calls?.length) return null;
      try {
        const c0 = calls[0]; let a0 = {}; try { a0 = JSON.parse(c0.function?.arguments || '{}'); } catch (err) { void err; }
        const act = { tool: c0.function?.name, target: a0.rel_path };
        const board = fns.reconstructBoardFromTrace(events, { candidateMoves: [act] }); const selfState = fns.computeSelfState(events, { targetFiles: [...(ed ?? [])] });
        const thinkingAudit = fns.auditOwnThinking({ reasoning: String(msg?.content ?? ''), proposedAction: act, userGoal: String(task ?? ''), traceEvents: events });
        const nextMove = fns.decideNextMove({ board, selfState, proposedAction: act, thinkingAudit });
        Object.assign(traceRow, { goNextMove: nextMove, thinkingVerdict: thinkingAudit.thinkingVerdict, ...(thinkingAudit.thinkingVerdict === 'CLEAR' ? {} : { thinkingAudit }) });
        if (!nextMove.altered) return null;
        return nextMove.reason === 'THINKING_WITNESS_REFRAME' ? `[GO_PLAYER:THINKING_WITNESS_REFRAME] 思维自省发现盲区，先改眼再动手：${thinkingAudit.suggestedReframe}` : `[GO_PLAYER:${nextMove.reason}] 自省改道：原动作 ${act.tool ?? ''}${act.target ? ' ' + act.target : ''} 先不执行，改为 ${nextMove.tool}${nextMove.target ? ' ' + nextMove.target : ''}（${nextMove.actionType}）`;
      } catch { return null; }
    },
    snap(step) {
      const s = computeSelfState(events, { targetFiles: [...edited] }); const mine = redirects.filter((r) => r.step === step);
      return { selfState: { hearts: s.hearts, untestedEdits: s.untestedEdits, heartAlerts: s.heartAlerts }, goBoard: { executed: reconstructBoardFromTrace(events).executed.length }, ...(mine.length ? { goRedirects: mine } : {}) };
    },
  };
}
