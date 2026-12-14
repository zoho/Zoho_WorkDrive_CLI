import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCliOverlay, loadCliOverlaySource } from '../../src/core/discovery/cli-overrides.js';

describe('CLI overlay loader', () => {
  it('loads the single-file overlay source with namespace sections', () => {
    const source = loadCliOverlaySource();

    expect(source.schemaVersion).toBe(1);
    expect(source.sections.length).toBeGreaterThan(0);
    expect(source.sections.some((section) => section.namespace === 'files')).toBe(true);
    expect(source.sections.some((section) => section.namespace === 'sharing')).toBe(true);
  });

  it('flattens section namespaces into operation groups for command generation', () => {
    const overlay = loadCliOverlay();

    expect(overlay.tags['Files/Folders']).toBe('files');
    expect(overlay.operations.Create_Folder).toMatchObject({
      group: 'files',
      command: 'create'
    });
    expect(overlay.operations.Create_Files_Folders_Share).toMatchObject({
      group: 'sharing'
    });
    expect(overlay.operations.Download_Server_File_Version).toMatchObject({
      group: 'versions',
      command: 'download'
    });
  });
});

async function loadWith(overlay: unknown) {
  vi.resetModules();
  vi.doMock('../../src/core/discovery/cli-overrides.json', () => ({ default: overlay }));
  return import('../../src/core/discovery/cli-overrides.js');
}

afterEach(() => {
  vi.doUnmock('../../src/core/discovery/cli-overrides.json');
  vi.resetModules();
});

describe('cli-overrides flatten errors', () => {
  it('throws on duplicate namespace sections', async () => {
    await expect(
      loadWith({
        schemaVersion: 1,
        tagAliases: {},
        sections: [
          { namespace: 'a', operations: {} },
          { namespace: 'a', operations: {} }
        ]
      })
    ).rejects.toThrow(/duplicate namespace section 'a'/);
  });

  it('throws on duplicate operation overrides', async () => {
    await expect(
      loadWith({
        schemaVersion: 1,
        tagAliases: {},
        sections: [
          { namespace: 'a', operations: { Op: {} } },
          { namespace: 'b', operations: { Op: {} } }
        ]
      })
    ).rejects.toThrow(/duplicate operation override 'Op'/);
  });

  it('keeps explicit group and defaults to namespace', async () => {
    const mod = await loadWith({
      schemaVersion: 1,
      tagAliases: { T: 'a' },
      sections: [{ namespace: 'a', operations: { One: { group: 'x' }, Two: {} } }]
    });
    expect(mod.loadCliOverlay().operations.One?.group).toBe('x');
    expect(mod.loadCliOverlay().operations.Two?.group).toBe('a');
  });
});
