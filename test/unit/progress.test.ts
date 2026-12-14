import { afterEach, describe, expect, it, vi } from 'vitest';

const bar = vi.hoisted(() => ({ start: vi.fn(), update: vi.fn(), increment: vi.fn(), stop: vi.fn() }));
vi.mock('cli-progress', () => ({
  default: {
    SingleBar: vi.fn(function () { return bar; }),
    Presets: { shades_classic: {} }
  }
}));

import { createProgressTracker } from '../../src/core/output/progress.js';

const setTty = (v: boolean | undefined) =>
  Object.defineProperty(process.stderr, 'isTTY', { value: v, configurable: true });

afterEach(() => {
  setTty(undefined);
  vi.clearAllMocks();
});

describe('createProgressTracker', () => {
  it('returns noop when not a TTY or total <= 0', () => {
    setTty(false);
    const t = createProgressTracker('x', 10);
    t.update(1); t.increment(1); t.stop();
    setTty(true);
    createProgressTracker('x', 0).stop();
    expect(bar.start).not.toHaveBeenCalled();
  });

  it('drives the bar on a TTY, clamping negatives', () => {
    setTty(true);
    const t = createProgressTracker('up', 100);
    expect(bar.start).toHaveBeenCalledWith(100, 0);
    t.update(-5);
    expect(bar.update).toHaveBeenCalledWith(0);
    t.increment(-1);
    expect(bar.increment).toHaveBeenCalledWith(0);
    t.update(7);
    t.increment(3);
    t.stop();
    expect(bar.stop).toHaveBeenCalled();
  });
});
