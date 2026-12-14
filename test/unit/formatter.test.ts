import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatBytes,
  renderItems,
  safeJsonStringify,
  writeError,
  writeJson,
  writeStatus,
  writeText
} from '../../src/core/output/formatter.js';
import type { WorkDriveItem } from '../../src/types/models.js';

describe('output streams', () => {
  it('writes data text to stdout', () => {
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    writeText('hello');
    expect(stdoutWrite).toHaveBeenCalledWith('hello\n');
    stdoutWrite.mockRestore();
  });

  it('writes status to stderr', () => {
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    writeStatus('working');
    expect(stderrWrite).toHaveBeenCalledWith('working\n');
    stderrWrite.mockRestore();
  });
});

const item = (o: Partial<WorkDriveItem>): WorkDriveItem => ({ id: 'i', name: 'n', type: 'file', ...o }) as WorkDriveItem;

describe('formatter rendering', () => {
  let out: string[];
  let err: string[];
  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { out.push(String(s)); return true; }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => { err.push(String(s)); return true; }) as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writers', () => {
    writeJson({ a: 1 });
    writeText('t');
    writeError('e');
    writeStatus('s');
    expect(out.join('')).toContain('"a": 1');
    expect(out.join('')).toContain('t\n');
    expect(err).toEqual(['e\n', 's\n']);
  });

  it('renderItems json / empty', () => {
    renderItems([item({})], { json: true, color: false });
    expect(out.join('')).toContain('"id": "i"');
    out.length = 0;
    renderItems([], { json: false, color: false });
    expect(out).toEqual(['No items found.\n']);
  });

  it('renderItems table with and without color and optional fields', () => {
    renderItems(
      [item({ type: 'folder', name: 'dir', id: 'f1' }), item({ name: 'a.txt', size: 2048, modifiedAt: '2024', id: 'f2' }), item({ id: 'f3' })],
      { json: false, color: true }
    );
    const text = out.join('');
    expect(text).toContain('\u001B[34m');
    expect(text).toContain('2.0 KB');
    expect(text).toContain('0 B');
    out.length = 0;
    renderItems([item({})], { json: false, color: false });
    expect(out.join('')).not.toContain('\u001B');
  });

  it('formatBytes', () => {
    expect(formatBytes(5)).toBe('5 B');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(1024 ** 6)).toBe('1048576.0 TB');
  });

  it('safeJsonStringify', () => {
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    expect(safeJsonStringify(circ)).toContain('[Circular]');
    expect(safeJsonStringify({ b: 10n })).toContain('"10"');
    expect(safeJsonStringify({ e: new Error('boom') })).toContain('boom');
    expect(safeJsonStringify({ n: null, s: 'x' })).toContain('null');
  });
});
