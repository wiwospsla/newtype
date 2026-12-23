// runtime/topology_tour_inspector.mjs - three-check tour: round-trip, joint determinism, per-node degrees of freedom.
import crypto from 'node:crypto';
import { createRawStore, foldSpace, expandSpace } from '../kernel/boundary_codec.mjs';
import { scheduleOperators } from '../kernel/scheduler.mjs';
import { checkSheafGlue } from '../dims/L.mjs';
import { paretoFrontier5D } from '../dims/P.mjs';

const fp = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const stable = (fn) => fp(fn()) === fp(fn());

function roundTrips(space) {
  const store = createRawStore();
  const first = foldSpace(space, store);
  let back;
  if (first.rawRef) {
    const ex = expandSpace(first, store);
    if (!ex.ok) return false;
    back = foldSpace(ex.space, store);
  } else {
    const { folded: _f, ...rest } = first;
    back = foldSpace(rest, store);
  }
  return fp(first) === fp(back);
}

export function inspectTopology({ spaces = [], operators = [], sections = [], candidatesByNode = {} } = {}) {
  const passA = spaces.every(roundTrips);
  const passB = (operators.length === 0 || stable(() => scheduleOperators(operators).order?.map((o) => o.id) ?? 'ERR'))
    && (sections.length === 0 || stable(() => checkSheafGlue(sections)))
    && Object.values(candidatesByNode).every((c) => stable(() => paretoFrontier5D(c)));
  const degenerate = [];
  const dead = [];
  for (const [node, list] of Object.entries(candidatesByNode)) {
    const n = Array.isArray(list) ? list.length : 0;
    if (n === 1) degenerate.push(node);
    if (n === 0) dead.push(node);
  }
  const passC = dead.length === 0;
  return { passA, passB, passC, degenerate, dead, red: !(passA && passB && passC) };
}
