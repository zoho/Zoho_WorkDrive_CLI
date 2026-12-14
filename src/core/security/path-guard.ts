import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CliError, ExitCode } from '../errors.js';

export const PATH_GUARD_MESSAGES = {
  hidden: 'Operation blocked: Hidden files or directories are not allowed.',
  rootOwned: 'Operation blocked: Root-owned directories are not allowed.',
  privileged: 'Operation blocked: Access to privileged system directories is not allowed.',
  unvalidated: 'Operation blocked: Unable to validate the file path.'
} as const;

export type PathGuardRole = 'source' | 'destination';

export interface ComponentInfo {
  path: string;
  exists: boolean;
  isSymlink?: boolean;
    uid?: number;
    hidden?: boolean;
    reparsePoint?: boolean;
    owner?: string;
}

export interface PathGuardDeps {
  platform: NodeJS.Platform;
    probe(components: string[]): Promise<ComponentInfo[]>;
  realpath(p: string): Promise<string>;
  env: NodeJS.ProcessEnv;
}

const WINDOWS_HIDDEN = 0x2;
const WINDOWS_SYSTEM_OWNERS = new Set(['nt service\\trustedinstaller', 'nt authority\\system']);
const WINDOWS_ADMINISTRATORS = 'builtin\\administrators';

function isWindowsPrivilegedOwner(info: ComponentInfo, profile: string | undefined): boolean {
  const owner = (info.owner ?? '').toLowerCase();
  if (WINDOWS_SYSTEM_OWNERS.has(owner)) {
    return true;
  }
  if (owner !== WINDOWS_ADMINISTRATORS) {
    return false;
  }
  if (!profile) {
    return true;
  }
  const p = path.win32.resolve(profile).toLowerCase();
  const c = info.path.toLowerCase();
  return !(c === p || c.startsWith(`${p}\\`));
}

export async function assertPathAllowed(
  target: string,
  role: PathGuardRole,
  deps: PathGuardDeps = defaultDeps()
): Promise<void> {
  try {
    if (role === 'source' && (await sourceIsMissing(target, deps))) {
      return;
    }
    await runChecks(target, deps);
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw blocked(PATH_GUARD_MESSAGES.unvalidated, error);
  }
}

async function sourceIsMissing(target: string, deps: PathGuardDeps): Promise<boolean> {
  if (typeof target !== 'string' || target.trim() === '' || target.includes('\0')) {
    return false;
  }
  const pathApi = deps.platform === 'win32' ? path.win32 : path.posix;
  const resolved = pathApi.resolve(target);
  try {
    const [info] = await deps.probe([resolved]);
    return info !== undefined && !info.exists;
  } catch {
    return false;
  }
}

function blocked(message: string, cause?: unknown): CliError {
  return new CliError(message, ExitCode.UsageError, cause);
}

async function runChecks(target: string, deps: PathGuardDeps): Promise<void> {
  if (typeof target !== 'string' || target.trim() === '' || target.includes('\0')) {
    throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error('invalid or empty path'));
  }

  const pathApi = deps.platform === 'win32' ? path.win32 : path.posix;
  const resolved = pathApi.resolve(target);
  const { root } = pathApi.parse(resolved);
  const segments = resolved.slice(root.length).split(pathApi.sep).filter(Boolean);

  if (deps.platform !== 'win32' && segments.some((segment) => segment.startsWith('.'))) {
    throw blocked(PATH_GUARD_MESSAGES.hidden);
  }

  const components: string[] = [];
  let current = root;
  for (const segment of segments) {
    current = pathApi.join(current, segment);
    components.push(current);
  }

  if (deps.platform === 'win32') {
    assertNotWindowsSystemPath(resolved, deps.env);
  }

  const infos = components.length > 0 ? await deps.probe(components) : [];
  if (infos.length !== components.length) {
    throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error('probe result count differs from component count'));
  }

  if (deps.platform === 'win32') {
    checkWindows(infos, deps.env.USERPROFILE);
  } else {
    checkPosix(infos);
  }

  const existing = infos.filter((info) => info.exists);
  const deepest = existing.at(-1);
  if (deepest) {
    const real = await deps.realpath(deepest.path);
    const realSegments = real.slice(pathApi.parse(real).root.length).split(pathApi.sep).filter(Boolean);
    if (deps.platform !== 'win32' && realSegments.some((segment) => segment.startsWith('.'))) {
      throw blocked(PATH_GUARD_MESSAGES.hidden);
    }
    if (deps.platform !== 'win32') {
      const zoneStart = findZoneStart(infos, deps.platform);
      const zoneTail = components.slice(zoneStart, existing.length).map((p) => pathApi.basename(p));
      const realTail = realSegments.slice(realSegments.length - zoneTail.length);
      if (realTail.length !== zoneTail.length || realTail.some((segment, i) => segment !== zoneTail[i])) {
        throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error('real path differs from resolved path'));
      }
    }
  }
}

function isScaffolding(info: ComponentInfo, platform: NodeJS.Platform, profile: string | undefined): boolean {
  return platform === 'win32'
    ? isWindowsPrivilegedOwner(info, profile)
    : info.uid === 0;
}

function findZoneStart(infos: ComponentInfo[], platform: NodeJS.Platform, profile?: string): number {
  return infos.findIndex((info) => info.exists && !isScaffolding(info, platform, profile));
}

function checkPosix(infos: ComponentInfo[]): void {
  const zoneStart = findZoneStart(infos, 'linux');
  const existing = infos.filter((info) => info.exists);

  if (existing.length > 0 && zoneStart === -1) {
    throw blocked(PATH_GUARD_MESSAGES.rootOwned);
  }

  for (let i = Math.max(zoneStart, 0); i < infos.length; i += 1) {
    const info = infos[i] as ComponentInfo;
    if (!info.exists) {
      continue;
    }
    if (info.uid === undefined) {
      throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error(`posix: missing uid: ${JSON.stringify(info)}`));
    }
    if (info.uid === 0) {
      throw blocked(PATH_GUARD_MESSAGES.rootOwned);
    }
    if (info.isSymlink) {
      throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error(`posix: symlink in user zone: ${JSON.stringify(info)}`));
    }
  }
}

function checkWindows(infos: ComponentInfo[], profile: string | undefined): void {
  const zoneStart = findZoneStart(infos, 'win32', profile);
  const existing = infos.filter((info) => info.exists);

  if (existing.length > 0 && zoneStart === -1) {
    throw blocked(PATH_GUARD_MESSAGES.privileged);
  }

  for (const info of infos) {
    if (info.exists && info.hidden) {
      throw blocked(PATH_GUARD_MESSAGES.hidden);
    }
  }

  for (let i = Math.max(zoneStart, 0); i < infos.length; i += 1) {
    const info = infos[i] as ComponentInfo;
    if (!info.exists) {
      continue;
    }
    if (info.owner === undefined || info.reparsePoint === undefined) {
      throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error(`windows: missing owner or link info: ${JSON.stringify(info)}`));
    }
    if (isWindowsPrivilegedOwner(info, profile)) {
      throw blocked(PATH_GUARD_MESSAGES.privileged);
    }
    if (info.reparsePoint) {
      throw blocked(PATH_GUARD_MESSAGES.unvalidated, new Error(`windows: reparse point (symlink/junction) in user zone: ${JSON.stringify(info)}`));
    }
  }
}

function assertNotWindowsSystemPath(resolved: string, env: NodeJS.ProcessEnv): void {
  const prefixes = [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.ProgramData]
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .map((value) => path.win32.resolve(value).toLowerCase());
  const lower = resolved.toLowerCase();
  if (prefixes.some((prefix) => lower === prefix || lower.startsWith(`${prefix}\\`))) {
    throw blocked(PATH_GUARD_MESSAGES.privileged);
  }
}

async function posixProbe(components: string[]): Promise<ComponentInfo[]> {
  const infos: ComponentInfo[] = [];
  for (const component of components) {
    try {
      const stats = await fs.lstat(component);
      infos.push({ path: component, exists: true, isSymlink: stats.isSymbolicLink(), uid: stats.uid });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        infos.push({ path: component, exists: false });
        continue;
      }
      throw error;
    }
  }
  return infos;
}

const WINDOWS_PROBE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$paths = @($env:WD_GUARD_PATHS -split '\\|')
$out = @()
foreach ($p in $paths) {
  if (-not ([System.IO.File]::Exists([string]$p) -or [System.IO.Directory]::Exists([string]$p))) { $out += [pscustomobject]@{ path = [string]$p; exists = $false }; continue }
  $item = Get-Item -LiteralPath $p -Force | Select-Object -First 1
  $attrs = [int][System.IO.File]::GetAttributes([string]$p)
  $linkType = [string]$item.LinkType
  $isLink = ($linkType -eq 'SymbolicLink') -or ($linkType -eq 'Junction')
  $owner = [string](Get-Acl -LiteralPath $p).Owner
  $out += [pscustomobject]@{ path = [string]$p; exists = $true; attributes = $attrs; isLink = $isLink; owner = $owner }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

async function windowsProbe(components: string[]): Promise<ComponentInfo[]> {
  const encoded = Buffer.from(WINDOWS_PROBE_SCRIPT, 'utf16le').toString('base64');
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { env: { ...process.env, WD_GUARD_PATHS: components.join('|') }, windowsHide: true, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
      (error, out) => (error ? reject(error) : resolve(out))
    );
  });

  const parsed = JSON.parse(stdout) as Array<{ path: string; exists: boolean; attributes?: number; isLink?: boolean; owner?: string }>;
  return parsed.map((entry) => ({
    path: entry.path,
    exists: entry.exists,
    ...(entry.exists && typeof entry.attributes === 'number'
      ? {
        hidden: (entry.attributes & WINDOWS_HIDDEN) !== 0,
        reparsePoint: entry.isLink === true
      }
      : {}),
    ...(entry.exists && typeof entry.owner === 'string' ? { owner: entry.owner } : {})
  }));
}

export function defaultDeps(): PathGuardDeps {
  const platform = process.platform;
  return {
    platform,
    probe: platform === 'win32' ? windowsProbe : posixProbe,
    realpath: (p) => fs.realpath(p),
    env: process.env
  };
}
