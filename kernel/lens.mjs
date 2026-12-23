// Bidirectional restricted lens: GetPut, PutGet and Frame laws.

import { replaceLayerEntities } from './world.mjs';

const fail = (code, message) => ({ ok: false, code, message });

const findLayer = (world, coord) => {
  if (world.projectId !== coord.projectId || world.subjectId !== coord.subjectId) return null;
  return world.layers.find((l) => l.layerId === coord.layerId) || null;
};

export function lensGet(world, coord) {
  const layer = findLayer(world, coord);
  if (!layer) throw new Error('WRONG_SCOPE');
  const view = {};
  for (const k of coord.allowedKeys) {
    if (Object.hasOwn(layer.entities, k)) view[k] = structuredClone(layer.entities[k]);
  }
  return view;
}

export function lensPut(world, coord, view) {
  const layer = findLayer(world, coord);
  if (!layer) return fail('WRONG_SCOPE', 'project/subject/layer does not match world');
  if (coord.expectedRevision !== world.revision) return fail('STALE_REVISION_CAS', 'revision mismatch');
  const allowed = new Set(coord.allowedKeys);
  const outside = Object.keys(view).filter((k) => !allowed.has(k));
  if (outside.length > 0) return fail('WRITE_DOMAIN_VIOLATION', `keys outside write domain: ${outside.join(',')}`);
  const current = lensGet(world, coord);
  if (JSON.stringify(sortKeys(current)) === JSON.stringify(sortKeys(view))) return { ok: true, nextWorld: world };
  // Strict lens: the view is the complete projection; allowed keys absent from it are removed.
  const merged = {};
  for (const [k, v] of Object.entries(layer.entities)) if (!allowed.has(k)) merged[k] = v;
  Object.assign(merged, structuredClone(view));
  return { ok: true, nextWorld: replaceLayerEntities(world, layer.layerId, merged) };
}

function sortKeys(o) {
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
}
