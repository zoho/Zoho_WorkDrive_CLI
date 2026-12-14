import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliError, ExitCode } from '../../src/core/errors.js';
import {
  PATH_GUARD_MESSAGES,
  assertPathAllowed,
  defaultDeps,
  type ComponentInfo,
  type PathGuardDeps
} from '../../src/core/security/path-guard.js';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('node:fs/promises', () => ({ default: { lstat: vi.fn(), realpath: vi.fn() } }));

type Table = Record<string, Partial<ComponentInfo>>;

function deps(platform: NodeJS.Platform, table: Table = {}, env: NodeJS.ProcessEnv = {}, realpath?: (p: string) => Promise<string>): PathGuardDeps {
  return {
    platform,
    env,
    probe: async (components) => components.map((p) => ({ path: p, exists: false, ...table[p] })),
    realpath: realpath ?? (async (p) => p)
  };
}

const rootDir: Partial<ComponentInfo> = { exists: true, uid: 0 };
const userDir: Partial<ComponentInfo> = { exists: true, uid: 501 };
const posixUser: Table = { '/home': rootDir, '/home/me': userDir, '/home/me/docs': userDir, '/home/me/docs/a.txt': userDir };

const sysOwner = { exists: true, owner: 'NT AUTHORITY\\SYSTEM', hidden: false, reparsePoint: false };
const trusted = { ...sysOwner, owner: 'NT SERVICE\\TrustedInstaller' };
const admins = { ...sysOwner, owner: 'BUILTIN\\Administrators' };
const winUser = { exists: true, owner: 'PC\\me', hidden: false, reparsePoint: false };
const winEnv: NodeJS.ProcessEnv = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData', USERPROFILE: 'C:\\Users\\me' };
const winUserTable: Table = { 'C:\\Users': sysOwner, 'C:\\Users\\me': winUser, 'C:\\Users\\me\\docs': winUser, 'C:\\Users\\me\\docs\\a.txt': winUser };

const expectBlocked = async (promise: Promise<void>, message: string): Promise<void> => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(CliError);
  expect((error as CliError).message).toBe(message);
  expect((error as CliError).exitCode).toBe(ExitCode.UsageError);
};

describe('path guard messages', () => {
  it('uses the exact user-facing messages', () => {
    expect(PATH_GUARD_MESSAGES).toEqual({
      hidden: 'Operation blocked: Hidden files or directories are not allowed.',
      rootOwned: 'Operation blocked: Root-owned directories are not allowed.',
      privileged: 'Operation blocked: Access to privileged system directories is not allowed.',
      unvalidated: 'Operation blocked: Unable to validate the file path.'
    });
  });
});

describe('assertPathAllowed (posix, mocked)', () => {
  it('allows existing user files and missing destinations', async () => {
    await expect(assertPathAllowed('/home/me/docs/a.txt', 'source', deps('linux', posixUser))).resolves.toBeUndefined();
    await expect(assertPathAllowed('/home/me/new/out.bin', 'destination', deps('darwin', posixUser))).resolves.toBeUndefined();
  });

  it('allows a path made only of the filesystem root', async () => {
    await expect(assertPathAllowed('/', 'destination', deps('linux'))).resolves.toBeUndefined();
  });

  it('lets a missing source through for the caller to report', async () => {
    await expect(assertPathAllowed('/home/me/.missing', 'source', deps('linux', posixUser))).resolves.toBeUndefined();
  });

  it('still blocks a missing hidden destination', async () => {
    await expectBlocked(assertPathAllowed('/home/me/.missing', 'destination', deps('linux', posixUser)), PATH_GUARD_MESSAGES.hidden);
  });

  it('resolves relative paths and . / .. before checking', async () => {
    await expect(assertPathAllowed('/home/me/./docs/../docs/a.txt', 'source', deps('linux', posixUser))).resolves.toBeUndefined();
    await expectBlocked(assertPathAllowed('/home/me/docs/../.env', 'destination', deps('linux', posixUser)), PATH_GUARD_MESSAGES.hidden);
  });

  it('blocks hidden components', async () => {
    await expectBlocked(assertPathAllowed('/home/me/.ssh/id_rsa', 'destination', deps('linux', posixUser)), PATH_GUARD_MESSAGES.hidden);
    await expectBlocked(assertPathAllowed('/home/me/docs/.a.txt', 'destination', deps('darwin', posixUser)), PATH_GUARD_MESSAGES.hidden);
  });

  it('blocks a hidden real path reached through an existing link target', async () => {
    const realpath = async (): Promise<string> => '/home/me/.secret/a.txt';
    await expectBlocked(assertPathAllowed('/home/me/docs/a.txt', 'destination', deps('linux', posixUser, {}, realpath)), PATH_GUARD_MESSAGES.hidden);
  });

  it('blocks root-owned directories below the user zone', async () => {
    const table: Table = { '/home': rootDir, '/home/me': userDir, '/home/me/r': rootDir, '/home/me/r/s': userDir };
    await expectBlocked(assertPathAllowed('/home/me/r/s/f', 'destination', deps('linux', table)), PATH_GUARD_MESSAGES.rootOwned);
  });

  it('blocks paths made entirely of root-owned components', async () => {
    const table: Table = { '/etc': rootDir, '/etc/hosts': rootDir };
    await expectBlocked(assertPathAllowed('/etc/hosts', 'source', deps('linux', table)), PATH_GUARD_MESSAGES.rootOwned);
  });

  it('blocks symlinks inside the user zone', async () => {
    const table: Table = { ...posixUser, '/home/me/docs': { ...userDir, isSymlink: true } };
    await expectBlocked(assertPathAllowed('/home/me/docs/a.txt', 'source', deps('linux', table)), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('allows symlinks that only appear in root-owned scaffolding', async () => {
    const table: Table = { '/tmp': { ...rootDir, isSymlink: true }, '/tmp/x': userDir };
    const realpath = async (): Promise<string> => '/private/tmp/x';
    await expect(assertPathAllowed('/tmp/x', 'source', deps('darwin', table, {}, realpath))).resolves.toBeUndefined();
  });

  it('blocks when ownership is not reported', async () => {
    const noUid: Partial<ComponentInfo> = { exists: true };
    const table: Table = { '/home': rootDir, '/home/me': userDir, '/home/me/f': noUid };
    await expectBlocked(assertPathAllowed('/home/me/f', 'destination', deps('linux', table)), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('blocks when the real path has a different tail', async () => {
    const realpath = async (): Promise<string> => '/srv/other/a.txt';
    await expectBlocked(assertPathAllowed('/home/me/docs/a.txt', 'source', deps('linux', posixUser, {}, realpath)), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('blocks when the real path is shorter than the resolved path', async () => {
    const realpath = async (): Promise<string> => '/a.txt';
    await expectBlocked(assertPathAllowed('/home/me/docs/a.txt', 'source', deps('linux', posixUser, {}, realpath)), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('fails closed for invalid input', async () => {
    await expectBlocked(assertPathAllowed('', 'source', deps('linux')), PATH_GUARD_MESSAGES.unvalidated);
    await expectBlocked(assertPathAllowed('   ', 'destination', deps('linux')), PATH_GUARD_MESSAGES.unvalidated);
    await expectBlocked(assertPathAllowed('/home/me/a\0b', 'source', deps('linux', posixUser)), PATH_GUARD_MESSAGES.unvalidated);
    await expectBlocked(assertPathAllowed(undefined as unknown as string, 'source', deps('linux')), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('fails closed when probing or realpath throws', async () => {
    const throwingProbe: PathGuardDeps = { ...deps('linux'), probe: async () => { throw new Error('EACCES'); } };
    await expectBlocked(assertPathAllowed('/home/me/a', 'source', throwingProbe), PATH_GUARD_MESSAGES.unvalidated);
    await expectBlocked(assertPathAllowed('/home/me/a', 'destination', throwingProbe), PATH_GUARD_MESSAGES.unvalidated);

    const throwingRealpath = deps('linux', posixUser, {}, async () => { throw new Error('EIO'); });
    await expectBlocked(assertPathAllowed('/home/me/docs/a.txt', 'source', throwingRealpath), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('fails closed when the probe returns the wrong number of results', async () => {
    const shortProbe: PathGuardDeps = { ...deps('linux'), probe: async () => [] };
    await expectBlocked(assertPathAllowed('/home/me/a', 'destination', shortProbe), PATH_GUARD_MESSAGES.unvalidated);
    await expectBlocked(assertPathAllowed('/home/me/a', 'source', shortProbe), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('keeps the original error as details when wrapping', async () => {
    const cause = new Error('EACCES');
    const throwingProbe: PathGuardDeps = { ...deps('linux'), probe: async () => { throw cause; } };
    const error = await assertPathAllowed('/home/me/a', 'destination', throwingProbe).catch((e: unknown) => e);
    expect((error as CliError).details).toBe(cause);
  });
});

describe('assertPathAllowed (windows, mocked)', () => {
  it('allows user files, dot-prefixed names and missing destinations', async () => {
    await expect(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', winUserTable, winEnv))).resolves.toBeUndefined();
    await expect(assertPathAllowed('C:\\Users\\me\\.dot\\a.txt', 'destination', deps('win32', winUserTable, winEnv))).resolves.toBeUndefined();
    await expect(assertPathAllowed('C:\\Users\\me\\new\\a.txt', 'destination', deps('win32', winUserTable, winEnv))).resolves.toBeUndefined();
  });

  it('allows a drive root only', async () => {
    await expect(assertPathAllowed('C:\\', 'destination', deps('win32', {}, winEnv))).resolves.toBeUndefined();
  });

  it('lets a missing source through for the caller to report', async () => {
    await expect(assertPathAllowed('C:\\Users\\me\\missing.txt', 'source', deps('win32', winUserTable, winEnv))).resolves.toBeUndefined();
  });

  it('blocks well-known system directories, case-insensitively', async () => {
    for (const target of ['C:\\Windows', 'C:\\Windows\\System32\\x', 'c:\\program files\\app\\x', 'C:\\ProgramData\\x']) {
      await expectBlocked(assertPathAllowed(target, 'destination', deps('win32', {}, winEnv)), PATH_GUARD_MESSAGES.privileged);
    }
  });

  it('ignores unset system directory variables', async () => {
    await expect(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', winUserTable, { USERPROFILE: 'C:\\Users\\me', ProgramFiles: '' }))).resolves.toBeUndefined();
  });

  it('blocks the Hidden attribute on any existing component', async () => {
    const table: Table = { ...winUserTable, 'C:\\Users\\me\\docs': { ...winUser, hidden: true } };
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', table, winEnv)), PATH_GUARD_MESSAGES.hidden);
    const hiddenScaffold: Table = { ...winUserTable, 'C:\\Users': { ...sysOwner, hidden: true } };
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', hiddenScaffold, winEnv)), PATH_GUARD_MESSAGES.hidden);
  });

  it('blocks SYSTEM and TrustedInstaller owners even inside the profile', async () => {
    for (const owner of [sysOwner, trusted]) {
      const table: Table = { ...winUserTable, 'C:\\Users\\me\\docs': owner };
      await expectBlocked(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', table, winEnv)), PATH_GUARD_MESSAGES.privileged);
    }
  });

  it('blocks paths made entirely of privileged owners', async () => {
    const table: Table = { 'C:\\Data': trusted, 'C:\\Data\\x': trusted };
    await expectBlocked(assertPathAllowed('C:\\Data\\x', 'source', deps('win32', table, {})), PATH_GUARD_MESSAGES.privileged);
  });

  it('allows Administrators-owned items only inside the user profile', async () => {
    const table: Table = { 'C:\\Users': admins, 'C:\\Users\\me': admins, 'C:\\Users\\me\\docs': admins, 'C:\\Users\\me\\docs\\a.txt': admins };
    await expect(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', table, winEnv))).resolves.toBeUndefined();
    await expectBlocked(
      assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', table, { ...winEnv, USERPROFILE: 'C:\\Users\\other' })),
      PATH_GUARD_MESSAGES.privileged
    );
    await expectBlocked(
      assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', table, {})),
      PATH_GUARD_MESSAGES.privileged
    );
  });

  it('treats Administrators ownership inside the profile as user-owned, not scaffolding', async () => {
    const table: Table = { 'C:\\Users': sysOwner, 'C:\\Users\\me': admins, 'C:\\Users\\me\\x': trusted };
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\x\\a.txt', 'destination', deps('win32', table, winEnv)), PATH_GUARD_MESSAGES.privileged);
  });

  it('blocks junctions and reparse points in the user zone but not in scaffolding', async () => {
    const link = { ...winUser, reparsePoint: true };
    const table: Table = { ...winUserTable, 'C:\\Users\\me\\docs': link };
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', table, winEnv)), PATH_GUARD_MESSAGES.unvalidated);
    const scaffoldLink: Table = { ...winUserTable, 'C:\\Users': { ...sysOwner, reparsePoint: true } };
    await expect(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', scaffoldLink, winEnv))).resolves.toBeUndefined();
  });

  it('blocks when owner or link information is missing', async () => {
    const noOwner = { exists: true, hidden: false, reparsePoint: false };
    const noLink = { exists: true, hidden: false, owner: 'PC\\me' };
    await expectBlocked(
      assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', { ...winUserTable, 'C:\\Users\\me\\docs': noOwner }, winEnv)),
      PATH_GUARD_MESSAGES.unvalidated
    );
    await expectBlocked(
      assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', { ...winUserTable, 'C:\\Users\\me\\docs': noLink }, winEnv)),
      PATH_GUARD_MESSAGES.unvalidated
    );
  });

  it('blocks when the first existing component has no owner', async () => {
    const table: Table = { 'C:\\Users': { exists: true, hidden: false, reparsePoint: false } };
    await expectBlocked(assertPathAllowed('C:\\Users\\a.txt', 'destination', deps('win32', table, winEnv)), PATH_GUARD_MESSAGES.unvalidated);
  });

  it('does not cross-check the real path on Windows', async () => {
    const realpath = async (): Promise<string> => 'C:\\VERYLO~1\\other';
    await expect(assertPathAllowed('C:\\Users\\me\\docs\\a.txt', 'source', deps('win32', winUserTable, winEnv, realpath))).resolves.toBeUndefined();
  });

  it('fails closed for invalid input and probe errors', async () => {
    await expectBlocked(assertPathAllowed('', 'source', deps('win32')), PATH_GUARD_MESSAGES.unvalidated);
    const throwing: PathGuardDeps = { ...deps('win32', {}, winEnv), probe: async () => { throw new Error('powershell failed'); } };
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\a.txt', 'source', throwing), PATH_GUARD_MESSAGES.unvalidated);
  });
});

describe('default probes (mocked fs and PowerShell)', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
  const setPlatform = (value: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value, configurable: true });
  };

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform);
    vi.mocked(fs.lstat).mockReset();
    vi.mocked(fs.realpath).mockReset();
    vi.mocked(execFile).mockReset();
  });

  it('wires the posix probe, realpath and environment', async () => {
    setPlatform('linux');
    const built = defaultDeps();
    expect(built.platform).toBe('linux');
    expect(built.env).toBe(process.env);

    vi.mocked(fs.lstat).mockImplementation(async (p: unknown) => {
      if (p === '/missing') {
        throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      }
      return { isSymbolicLink: () => p === '/link', uid: p === '/root' ? 0 : 501 } as never;
    });
    await expect(built.probe(['/root', '/link', '/file', '/missing'])).resolves.toEqual([
      { path: '/root', exists: true, isSymlink: false, uid: 0 },
      { path: '/link', exists: true, isSymlink: true, uid: 501 },
      { path: '/file', exists: true, isSymlink: false, uid: 501 },
      { path: '/missing', exists: false }
    ]);

    vi.mocked(fs.lstat).mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(built.probe(['/x'])).rejects.toThrow('denied');

    vi.mocked(fs.realpath).mockResolvedValue('/real/x' as never);
    await expect(built.realpath('/x')).resolves.toBe('/real/x');
  });

  it('runs the real guard through the posix probe', async () => {
    setPlatform('linux');
    vi.mocked(fs.lstat).mockImplementation(async (p: unknown) => {
      if (p === '/home/me/new.txt') {
        throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      }
      return { isSymbolicLink: () => false, uid: p === '/home' ? 0 : 501 } as never;
    });
    vi.mocked(fs.realpath).mockResolvedValue('/home/me' as never);
    await expect(assertPathAllowed('/home/me/new.txt', 'destination')).resolves.toBeUndefined();
    await expect(assertPathAllowed('/home/me/new.txt', 'source')).resolves.toBeUndefined();
  });

  it('parses PowerShell output in the windows probe', async () => {
    setPlatform('win32');
    const output = JSON.stringify([
      { path: 'C:\\Users', exists: true, attributes: 16, isLink: false, owner: 'NT AUTHORITY\\SYSTEM' },
      { path: 'C:\\Users\\me', exists: true, attributes: 18, isLink: true, owner: 'PC\\me' },
      { path: 'C:\\Users\\me\\x', exists: true },
      { path: 'C:\\Users\\me\\y', exists: false }
    ]);
    let seen: { file: string; args: string[]; env: NodeJS.ProcessEnv } | undefined;
    vi.mocked(execFile).mockImplementation(((file: string, args: string[], options: { env: NodeJS.ProcessEnv }, callback: (e: Error | null, out: string) => void) => {
      seen = { file, args, env: options.env };
      callback(null, output);
    }) as never);

    const built = defaultDeps();
    expect(built.platform).toBe('win32');
    const result = await built.probe(['C:\\Users', 'C:\\Users\\me', 'C:\\Users\\me\\x', 'C:\\Users\\me\\y']);
    expect(result).toEqual([
      { path: 'C:\\Users', exists: true, hidden: false, reparsePoint: false, owner: 'NT AUTHORITY\\SYSTEM' },
      { path: 'C:\\Users\\me', exists: true, hidden: true, reparsePoint: true, owner: 'PC\\me' },
      { path: 'C:\\Users\\me\\x', exists: true },
      { path: 'C:\\Users\\me\\y', exists: false }
    ]);
    expect(seen?.file).toBe('powershell.exe');
    expect(seen?.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(seen?.env.WD_GUARD_PATHS).toBe('C:\\Users|C:\\Users\\me|C:\\Users\\me\\x|C:\\Users\\me\\y');
    const script = Buffer.from(seen?.args[3] ?? '', 'base64').toString('utf16le');
    expect(script).toContain("-split '\\|'");
    expect(script).toContain('Get-Acl');
  });

  it('fails closed when PowerShell fails or returns invalid output', async () => {
    setPlatform('win32');
    vi.mocked(execFile).mockImplementationOnce(((_f: string, _a: string[], _o: unknown, callback: (e: Error | null, out: string) => void) => {
      callback(new Error('Command failed'), '');
    }) as never);
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\a.txt', 'destination'), PATH_GUARD_MESSAGES.unvalidated);

    vi.mocked(execFile).mockImplementation(((_f: string, _a: string[], _o: unknown, callback: (e: Error | null, out: string) => void) => {
      callback(null, 'not json');
    }) as never);
    await expectBlocked(assertPathAllowed('C:\\Users\\me\\a.txt', 'source'), PATH_GUARD_MESSAGES.unvalidated);
  });
});
