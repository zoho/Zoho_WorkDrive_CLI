import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packageJson = await import(path.join(repoRoot, 'package.json'), { with: { type: 'json' } });
const packageName = packageJson.default.name;
const packageVersion = packageJson.default.version;
const tarballName = `${packageName}-${packageVersion}.tgz`;
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const keepTmp = process.env.WORKDRIVE_CLI_PACK_KEEP_TMP === '1';
const packOnly = process.argv.includes('--pack-only');

const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'workdrive-cli-pack-smoke-'));
const cacheDir = path.join(tempRoot, 'npm-cache');
const packDir = path.join(tempRoot, 'pack');
const installDir = path.join(tempRoot, 'install');

await Promise.all([
  mkdir(cacheDir, { recursive: true }),
  mkdir(packDir, { recursive: true }),
  mkdir(installDir, { recursive: true })
]);

const env = {
  ...process.env,
  npm_config_cache: cacheDir
};

try {
  process.stdout.write(`Using isolated npm cache: ${cacheDir}\n`);
  process.stdout.write(`Working directory: ${tempRoot}\n`);

  const dryRunOutput = await runCommand(npmCommand, ['pack', '--json', '--dry-run', '--pack-destination', packDir], {
    cwd: repoRoot,
    env,
    captureStdout: true
  });
  const dryRunReport = parsePackJson(dryRunOutput);
  validatePackReport(dryRunReport);

  await runCommand(npmCommand, ['pack', '--json', '--pack-destination', packDir], {
    cwd: repoRoot,
    env
  });

  const tarballPath = path.join(packDir, tarballName);
  if (!existsSync(tarballPath)) {
    throw new Error(`Expected tarball was not created: ${tarballPath}`);
  }

  if (packOnly) {
    process.stdout.write(`Pack-only smoke passed.\nTarball: ${tarballPath}\n`);
  } else {
    await writeFile(
      path.join(installDir, 'package.json'),
      JSON.stringify(
        {
          name: 'workdrive-cli-pack-smoke-install',
          private: true
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    await runCommand(npmCommand, ['install', '--no-package-lock', tarballPath], {
      cwd: installDir,
      env
    });

    const installedBinary = process.platform === 'win32'
      ? path.join(installDir, 'node_modules', '.bin', 'workdrive.cmd')
      : path.join(installDir, 'node_modules', '.bin', 'workdrive');
    if (!existsSync(installedBinary)) {
      throw new Error(`Installed binary not found: ${installedBinary}`);
    }

    await runCommand(installedBinary, ['--help'], {
      cwd: installDir,
      env
    });

    process.stdout.write(`Packaging smoke passed.\nTarball: ${tarballPath}\n`);
  }
  if (keepTmp) {
    process.stdout.write(`Temporary files preserved at: ${tempRoot}\n`);
  }
} catch (error) {
  process.stderr.write(`Packaging smoke failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.stderr.write(`Temporary files preserved at: ${tempRoot}\n`);
  process.exitCode = 1;
}

function validatePackReport(report) {
  if (!Array.isArray(report) || report.length === 0) {
    throw new Error('npm pack --json --dry-run did not return a package report.');
  }

  const first = report[0];
  const files = Array.isArray(first.files) ? first.files : [];
  const shippedPaths = new Set(files.map((entry) => entry.path));

  if (!shippedPaths.has('dist/cli/index.cjs')) {
    throw new Error('Packed tarball is missing dist/cli/index.cjs.');
  }

  const hasSpecFile = files.some((entry) => entry.path.startsWith('resources/openapi/workdrive-openapi-json-specs/'));
  if (!hasSpecFile) {
    throw new Error('Packed tarball is missing bundled OpenAPI specs.');
  }

  const forbiddenPrefixes = ['src/', 'test/', 'build/scripts/', 'docs/'];
  const leakedPaths = files
    .map((entry) => entry.path)
    .filter((entryPath) => forbiddenPrefixes.some((prefix) => entryPath.startsWith(prefix)));
  if (leakedPaths.length > 0) {
    throw new Error(`Packed tarball includes development-only files: ${leakedPaths.join(', ')}`);
  }
}

function parsePackJson(output) {
  const trimmed = output.trim();
  const match = trimmed.match(/(\[\s*{[\s\S]*}\s*])\s*$/);
  if (!match) {
    throw new Error(`Unable to parse npm pack JSON output.\n${trimmed}`);
  }

  return JSON.parse(match[1]);
}

function runCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: options.captureStdout ? ['ignore', 'pipe', 'inherit'] : 'inherit'
    });

    let stdout = '';
    if (options.captureStdout && child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
        process.stdout.write(chunk);
      });
    }

    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }

      reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
    });
  });
}
