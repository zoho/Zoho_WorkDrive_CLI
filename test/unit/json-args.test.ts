import { describe, expect, it } from 'vitest';
import { parseJsonObject, parseJsonValue } from '../../src/core/commands/json-args.js';

describe('json-args', () => {
  it('parseJsonObject', () => {
    expect(parseJsonObject('{"a":1}', '--x')).toEqual({ a: 1 });
    expect(() => parseJsonObject('{', '--x')).toThrow(/Invalid JSON for --x/);
    expect(() => parseJsonObject('null', '--x')).toThrow(/must be a JSON object/);
    expect(() => parseJsonObject('1', '--x')).toThrow(/must be a JSON object/);
    expect(() => parseJsonObject('[]', '--x')).toThrow(/must be a JSON object/);
  });

  it('parseJsonValue', () => {
    expect(parseJsonValue('[1]', '--x')).toEqual([1]);
    expect(() => parseJsonValue('nope', '--x')).toThrow(/Invalid JSON/);
  });
});
