import fs from 'node:fs';

export function loadCliOverlaySource(path) {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

export function flattenCliOverlaySource(source) {
  const namespaces = new Set();
  const operations = {};

  for (const section of source.sections ?? []) {
    if (namespaces.has(section.namespace)) {
      throw new Error(`CLI overlay declares duplicate namespace section '${section.namespace}'.`);
    }
    namespaces.add(section.namespace);

    for (const [operationId, override] of Object.entries(section.operations ?? {})) {
      if (operations[operationId] !== undefined) {
        throw new Error(`CLI overlay declares duplicate operation override '${operationId}'.`);
      }

      operations[operationId] = {
        ...override,
        group: override.group ?? section.namespace
      };
    }
  }

  return {
    tags: source.tagAliases ?? {},
    operations
  };
}

export function loadCliOverlay(path) {
  return flattenCliOverlaySource(loadCliOverlaySource(path));
}
