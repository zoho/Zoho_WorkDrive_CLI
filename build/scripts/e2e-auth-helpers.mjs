import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const TOKEN_KEYTAR_SERVICE = 'workdrive-cli';
const KEYTAR_SERVICE = 'workdrive-cli-secrets';
const DISABLE_KEYTAR_ENV = 'WORKDRIVE_CLI_DISABLE_KEYTAR';

export function resolveStoredClientSecret(configDir, profile, explicitSecret = '') {
  if (explicitSecret) {
    return explicitSecret;
  }

  const secretRef = profile?.clientSecretRef;
  if (!secretRef) {
    return '';
  }

  const fromKeytar = loadSecretFromKeytar(secretRef);
  if (fromKeytar) {
    return fromKeytar;
  }

  return loadSecretFromEncryptedFile(configDir, secretRef) ?? '';
}

export function resolveStoredTokenSet(configDir, profile) {
  const tokenRef = profile?.refreshTokenRef;
  if (!tokenRef) {
    return undefined;
  }

  const raw = loadTokenFromKeytar(tokenRef) ?? loadTokenFromEncryptedFile(configDir, tokenRef);
  if (!raw) {
    return undefined;
  }

  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function loadSecretFromKeytar(secretRef) {
  if (isKeytarDisabled()) {
    return undefined;
  }

  try {
    const script = [
      'import("keytar")',
      '.then((m) => (m.default ?? m).getPassword(',
      JSON.stringify(KEYTAR_SERVICE),
      ',',
      JSON.stringify(secretRef),
      '))',
      '.then((value) => { if (value) process.stdout.write(value); })',
      '.catch(() => process.exit(0));'
    ].join('');
    const result = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (result.status !== 0) {
      return undefined;
    }

    const value = result.stdout?.trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

function loadSecretFromEncryptedFile(configDir, secretRef) {
  try {
    const secretFilePath = path.join(configDir, 'secrets.enc.json');
    const keyFilePath = path.join(configDir, 'secrets.key');
    if (!fs.existsSync(secretFilePath) || !fs.existsSync(keyFilePath)) {
      return undefined;
    }

    const secretMap = JSON.parse(fs.readFileSync(secretFilePath, 'utf8'));
    const serialized = secretMap?.[secretRef];
    if (!serialized || typeof serialized !== 'string') {
      return undefined;
    }

    const key = fs.readFileSync(keyFilePath);
    return decrypt(serialized, key);
  } catch {
    return undefined;
  }
}

function loadTokenFromKeytar(tokenRef) {
  if (isKeytarDisabled()) {
    return undefined;
  }

  try {
    const script = [
      'import("keytar")',
      '.then((m) => (m.default ?? m).getPassword(',
      JSON.stringify(TOKEN_KEYTAR_SERVICE),
      ',',
      JSON.stringify(tokenRef),
      '))',
      '.then((value) => { if (value) process.stdout.write(value); })',
      '.catch(() => process.exit(0));'
    ].join('');
    const result = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (result.status !== 0) {
      return undefined;
    }

    const value = result.stdout?.trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

function loadTokenFromEncryptedFile(configDir, tokenRef) {
  try {
    const tokenFilePath = path.join(configDir, 'tokens.enc.json');
    const keyFilePath = path.join(configDir, 'tokens.key');
    if (!fs.existsSync(tokenFilePath) || !fs.existsSync(keyFilePath)) {
      return undefined;
    }

    const tokenMap = JSON.parse(fs.readFileSync(tokenFilePath, 'utf8'));
    const serialized = tokenMap?.[tokenRef];
    if (!serialized || typeof serialized !== 'string') {
      return undefined;
    }

    const key = fs.readFileSync(keyFilePath);
    return decrypt(serialized, key);
  } catch {
    return undefined;
  }
}

function decrypt(serialized, key) {
  const payload = Buffer.from(serialized, 'base64');
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return plain.toString('utf8');
}

function isKeytarDisabled() {
  const value = process.env[DISABLE_KEYTAR_ENV];
  if (!value) {
    return false;
  }

  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}
