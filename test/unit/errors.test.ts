import { describe, expect, it } from 'vitest';
import { CliError, ExitCode, toCliError } from '../../src/core/errors.js';

describe('errors', () => {
  it('constructs CliError', () => {
    const e = new CliError('x', ExitCode.AuthError, { a: 1 });
    expect(e.name).toBe('CliError');
    expect(e.exitCode).toBe(3);
    expect(e.details).toEqual({ a: 1 });
  });

  it('toCliError handles all shapes', () => {
    const cli = new CliError('c', ExitCode.NetworkError);
    expect(toCliError(cli)).toBe(cli);

    const cmd = Object.assign(new Error('bad'), { code: 'commander.unknownOption' });
    expect(toCliError(cmd).exitCode).toBe(ExitCode.UsageError);

    const other = Object.assign(new Error('x'), { code: 'ENOENT' });
    expect(toCliError(other).exitCode).toBe(ExitCode.ApiError);
    expect(toCliError(new Error('plain')).exitCode).toBe(ExitCode.ApiError);

    const unk = toCliError('str');
    expect(unk.message).toBe('Unknown failure');
    expect(unk.details).toBe('str');
  });
});

