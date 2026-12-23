// runtime/quarantine.mjs - B8 exile zone: persistent exile records; return needs an independent regression-free verifier.
import fs from 'node:fs';
import path from 'node:path';

export function createQuarantine({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'quarantine.jsonl');
  let rows = [];
  let loadedSize = -1;
  // Reload when another handle appended to the shared file, so every instance sees current exile records.
  const load = () => {
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size === loadedSize) return;
    rows = [];
    if (size > 0) {
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line));
        } catch (err) {
          throw new Error(`QUARANTINE_STORE_CORRUPT: ${err.message}`);
        }
      }
    }
    loadedSize = size;
  };
  load();
  const append = (row) => {
    load();
    const full = { ...row, at: Date.now() };
    fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
    load();
    return full;
  };
  const latest = (targetId) => (load(), rows).filter((r) => r.targetId === targetId).at(-1);
  const isExiled = (targetId) => latest(targetId)?.action === 'exile';

  function exile({ targetId, reason, by }) {
    if (!targetId || !by) return { ok: false, code: 'INVALID_EXILE' };
    append({ action: 'exile', targetId, reason, by });
    return { ok: true };
  }

  function rehabilitate({ targetId, verifiedBy, regressionFree = false }) {
    const last = latest(targetId);
    if (!last || last.action !== 'exile') return { ok: false, code: 'NOT_EXILED' };
    if (regressionFree !== true || !verifiedBy || verifiedBy === last.by) return { ok: false, code: 'INVALID_REHABILITATION' };
    append({ action: 'rehabilitate', targetId, verifiedBy });
    return { ok: true };
  }

  return { exile, isExiled, rehabilitate };
}

export function evaluateMaturityGate(baseline, input = {}) {
  if (input && (
    Object.hasOwn(input, 'maturityLevel') || Object.hasOwn(input, 'complete') || Object.hasOwn(input, 'noGaps')
  )) {
    return { ok: false, code: 'SELF_CLAIMED_LEVEL_FORBIDDEN' };
  }

  if (!Array.isArray(baseline?.dimensions) || baseline.dimensions.length === 0) {
    return { ok: false, code: 'INVALID_BASELINE' };
  }

  const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
  for (const d of baseline.dimensions) {
    if (!nonEmpty(d?.id) || !Number.isInteger(d.requiredAt) || d.requiredAt < 1 || d.requiredAt > 4) {
      return { ok: false, code: 'INVALID_BASELINE' };
    }
    if (!nonEmpty(d.benchmark?.product) || !nonEmpty(d.benchmark?.source) || !nonEmpty(d.benchmark?.behavior)) {
      return { ok: false, code: 'E_BENCHMARK_UNPROVEN', dimensionId: d.id };
    }
  }

  const attestations = input?.attestations || {};
  const gaps = [];
  const passedIds = [];
  for (const d of baseline.dimensions) {
    const att = Object.hasOwn(attestations, d.id) ? attestations[d.id] : null;
    let code;
    if (!att) {
      code = 'E_REQUIRED_DIMENSION';
    } else if (
      d.id === 'extension_seams' && att.passed !== true &&
      (att.seamVerified === false || att.rollbackVerified === false)
    ) {
      code = 'E_SEAM_BROKEN';
    } else if (att.passed !== true || !att.evidenceRef || !att.artifactHash) {
      code = 'E_EVIDENCE_MISSING';
    } else {
      passedIds.push(d.id);
      continue;
    }
    gaps.push({ id: d.id, name: d.name, requiredAt: d.requiredAt, code, benchmark: d.benchmark.product });
  }

  const derivedLevel = gaps.length === 0 ? 4 : Math.max(0, Math.min(4, ...gaps.map((g) => g.requiredAt - 1)));
  return {
    ok: true,
    profile: typeof baseline.profile === 'string' && baseline.profile.trim() ? baseline.profile : 'UNSPECIFIED_PROFILE',
    derivedLevel,
    label: 'L' + derivedLevel,
    passedIds,
    gaps,
    gapCount: gaps.length
  };
}
