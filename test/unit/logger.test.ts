import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../../src/core/output/logger.js';

let err: string[];
beforeEach(() => {
  err = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => { err.push(String(s)); return true; }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('Logger', () => {
  it('logs only when verbose', () => {
    new Logger(false).debug('no');
    expect(err).toEqual([]);
    new Logger(true).debug('yes');
    expect(err).toEqual(['[debug] yes\n']);
  });
});
