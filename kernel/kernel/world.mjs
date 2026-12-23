// Immutable layered world (OpenUSD style): layers are added or removed, never overwritten.

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

const clone = (v) => structuredClone(v);

export function createWorld({ projectId, subjectId }) {
  if (!projectId || !subjectId) throw new TypeError('createWorld requires projectId and subjectId');
  return deepFreeze({ projectId, subjectId, revision: 0, layers: [] });
}

export function addLayer(world, { layerId, kind, entities = {} }) {
  if (!layerId) throw new TypeError('addLayer requires layerId');
  if (world.layers.some((l) => l.layerId === layerId)) throw new Error(`DUPLICATE_LAYER ${layerId}`);
  const layer = { layerId, kind, entities: clone(entities) };
  return deepFreeze({ ...world, revision: world.revision + 1, layers: [...world.layers, layer] });
}

export function removeLayer(world, layerId) {
  const layers = world.layers.filter((l) => l.layerId !== layerId);
  if (layers.length === world.layers.length) return world;
  return deepFreeze({ ...world, revision: world.revision + 1, layers });
}

export function replaceLayerEntities(world, layerId, entities) {
  const layers = world.layers.map((l) => (l.layerId === layerId ? { ...l, entities: clone(entities) } : l));
  return deepFreeze({ ...world, revision: world.revision + 1, layers });
}

export function composeWorld(world) {
  const entitiesByLayer = {};
  for (const l of world.layers) entitiesByLayer[l.layerId] = clone(l.entities);
  return {
    projectId: world.projectId,
    subjectId: world.subjectId,
    revision: world.revision,
    layers: world.layers.map((l) => ({ layerId: l.layerId, kind: l.kind })),
    entitiesByLayer,
  };
}
