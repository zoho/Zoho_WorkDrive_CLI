import { describe, expect, it } from 'vitest';
import { CALLBACK_HOST, CALLBACK_PORT, CLIENT_ID } from '../../src/core/auth/config.js';

describe('auth config', () => {
  it('exports constants', () => {
    expect(CLIENT_ID).toBeTruthy();
    expect(CALLBACK_HOST).toBe('127.0.0.1');
    expect(CALLBACK_PORT).toBe(54321);
  });
});

