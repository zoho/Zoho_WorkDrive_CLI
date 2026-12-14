import os from 'node:os';
import path from 'node:path';

const CONFIG_DIR_ENV = 'WORKDRIVE_CONFIG_DIR';

export function getConfigDir(): string {
  const fromEnv = process.env[CONFIG_DIR_ENV];
  if (fromEnv) {
    return fromEnv;
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'workdrive-cli');
  }

  return path.join(os.homedir(), '.config', 'workdrive-cli');
}

export function getConfigFilePath(configDir: string): string {
  return path.join(configDir, 'config.json');
}

export function getTokenFilePath(configDir: string): string {
  return path.join(configDir, 'tokens.enc.json');
}

export function getEncryptionKeyPath(configDir: string): string {
  return path.join(configDir, 'tokens.key');
}

/** Downloaded OpenAPI JSON cache used ahead of the package-bundled specs. */
export function getSpecsCacheDir(configDir: string = getConfigDir()): string {
  return path.join(configDir, 'specs', 'workdrive-openapi-json-specs');
}

export function getSpecsCacheMetaPath(configDir: string = getConfigDir()): string {
  return path.join(configDir, 'specs', 'meta.json');
}
