import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { getEncryptionKeyPath, getTokenFilePath } from './paths.js';

const KEYTAR_SERVICE = 'workdrive-cli';
const DISABLE_KEYTAR_ENV = 'WORKDRIVE_CLI_DISABLE_KEYTAR';

type TokenMap = Record<string, string>;

interface KeytarLike {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

export interface TokenStore {
  save(ref: string, token: string): Promise<void>;
  load(ref: string): Promise<string | undefined>;
  remove(ref: string): Promise<void>;
}

class KeytarTokenStore implements TokenStore {
  constructor(private readonly keytar: KeytarLike) {}

  public async save(ref: string, token: string): Promise<void> {
    await this.keytar.setPassword(KEYTAR_SERVICE, ref, token);
  }

  public async load(ref: string): Promise<string | undefined> {
    const token = await this.keytar.getPassword(KEYTAR_SERVICE, ref);
    return token ?? undefined;
  }

  public async remove(ref: string): Promise<void> {
    await this.keytar.deletePassword(KEYTAR_SERVICE, ref);
  }
}

class FallbackTokenStore implements TokenStore {
  constructor(
    private readonly primary: TokenStore,
    private readonly fallback: TokenStore
  ) {}

  public async save(ref: string, token: string): Promise<void> {
    try {
      await this.primary.save(ref, token);
    } catch {
      await this.fallback.save(ref, token);
    }
  }

  public async load(ref: string): Promise<string | undefined> {
    try {
      const token = await this.primary.load(ref);
      if (token !== undefined) {
        return token;
      }
    } catch {
      // Fall back to the encrypted file store.
    }

    return this.fallback.load(ref);
  }

  public async remove(ref: string): Promise<void> {
    const results = await Promise.allSettled([
      this.primary.remove(ref),
      this.fallback.remove(ref)
    ]);

    if (results.every((result) => result.status === 'rejected')) {
      const firstRejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      throw firstRejected?.reason;
    }
  }
}

class EncryptedFileTokenStore implements TokenStore {
  private readonly tokenFilePath: string;
  private readonly keyFilePath: string;

  constructor(private readonly configDir: string) {
    this.tokenFilePath = getTokenFilePath(configDir);
    this.keyFilePath = getEncryptionKeyPath(configDir);
  }

  public async save(ref: string, token: string): Promise<void> {
    warnSecureStoreUnavailable();
    const tokenMap = await this.readMap();
    const key = await this.ensureKey();
    tokenMap[ref] = encrypt(stripRefreshToken(token), key);
    await this.writeMap(tokenMap);
  }

  public async load(ref: string): Promise<string | undefined> {
    const tokenMap = await this.readMap();
    const encrypted = tokenMap[ref];
    if (!encrypted) {
      return undefined;
    }

    const key = await this.ensureKey();
    return decrypt(encrypted, key);
  }

  public async remove(ref: string): Promise<void> {
    const tokenMap = await this.readMap();
    delete tokenMap[ref];
    await this.writeMap(tokenMap);
  }

  private async readMap(): Promise<TokenMap> {
    if (!existsSync(this.tokenFilePath)) {
      return {};
    }

    const raw = await fs.readFile(this.tokenFilePath, 'utf8');
    return JSON.parse(raw) as TokenMap;
  }

  private async writeMap(tokenMap: TokenMap): Promise<void> {
    await fs.mkdir(this.configDir, { recursive: true });
    await fs.writeFile(this.tokenFilePath, `${JSON.stringify(tokenMap, null, 2)}\n`, { mode: 0o600 });
  }

  private async ensureKey(): Promise<Buffer> {
    if (existsSync(this.keyFilePath)) {
      return fs.readFile(this.keyFilePath);
    }

    const key = crypto.randomBytes(32);
    await fs.mkdir(this.configDir, { recursive: true });
    await fs.writeFile(this.keyFilePath, key, { mode: 0o600 });
    return key;
  }
}

let warnedInsecure = false;

function warnSecureStoreUnavailable(): void {
  if (warnedInsecure) {
    return;
  }

  warnedInsecure = true;
  process.stderr.write(
    'Secure credential store (Keychain / Windows Credential Manager) is not available. ' +
    'Only the access token will be stored; you need to log in again every hour.\n'
  );
}

// The file fallback must never persist the long-lived refresh token.
function stripRefreshToken(token: string): string {
  try {
    const parsed = JSON.parse(token) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && 'refreshToken' in parsed) {
      delete parsed.refreshToken;
      return JSON.stringify(parsed);
    }
  } catch {
    // Not a token-set JSON payload; store as-is.
  }

  return token;
}

function encrypt(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decrypt(serialized: string, key: Buffer): string {
  const payload = Buffer.from(serialized, 'base64');
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return plain.toString('utf8');
}

async function loadKeytar(): Promise<KeytarLike | undefined> {
  if (isKeytarDisabled()) {
    return undefined;
  }

  try {
    const imported = await import('keytar');
    const keytar = (imported.default ?? imported) as KeytarLike;
    if (!keytar.getPassword || !keytar.setPassword || !keytar.deletePassword) {
      return undefined;
    }

    return keytar;
  } catch {
    return undefined;
  }
}

export async function createTokenStore(configDir: string): Promise<TokenStore> {
  const fileStore = new EncryptedFileTokenStore(configDir);
  const keytar = await loadKeytar();
  if (keytar) {
    return new FallbackTokenStore(new KeytarTokenStore(keytar), fileStore);
  }

  return fileStore;
}

function isKeytarDisabled(): boolean {
  const value = process.env[DISABLE_KEYTAR_ENV];
  if (!value) {
    return false;
  }

  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}
