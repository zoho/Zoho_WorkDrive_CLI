import crypto from 'node:crypto';

export interface PkcePayload {
  state: string;
  verifier: string;
  challenge: string;
}

export function createPkcePayload(): PkcePayload {
  const verifier = base64Url(crypto.randomBytes(64));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64Url(crypto.randomBytes(24));
  return { state, verifier, challenge };
}

function base64Url(payload: Buffer): string {
  return payload
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}
