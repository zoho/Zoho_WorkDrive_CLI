import { describe, expect, it } from 'vitest';
import { createPkcePayload } from '../../src/core/auth/pkce.js';

describe('pkce', () => {
  it('creates url-safe payload', () => {
    const p = createPkcePayload();
    for (const v of [p.state, p.verifier, p.challenge]) {
      expect(v).toMatch(/^[A-Za-z0-9_-]+$/);
    }
    expect(createPkcePayload().verifier).not.toBe(p.verifier);
  });
});

