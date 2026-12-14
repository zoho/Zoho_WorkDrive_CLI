import cliProgress from 'cli-progress';

export interface ProgressTracker {
  update(value: number): void;
  increment(delta: number): void;
  stop(): void;
}

class CliProgressTracker implements ProgressTracker {
  private readonly bar: InstanceType<typeof cliProgress.SingleBar>;

  constructor(label: string, totalBytes: number) {
    this.bar = new cliProgress.SingleBar(
      {
        format: `${label} [{bar}] {percentage}% | {value}/{total} bytes`,
        hideCursor: true,
        clearOnComplete: false,
        barsize: 20,
        stream: process.stderr
      },
      cliProgress.Presets.shades_classic
    );

    this.bar.start(totalBytes, 0);
  }

  public update(value: number): void {
    this.bar.update(Math.max(0, value));
  }

  public increment(delta: number): void {
    this.bar.increment(Math.max(0, delta));
  }

  public stop(): void {
    this.bar.stop();
  }
}

class NoopProgressTracker implements ProgressTracker {
  public update(): void {}

  public increment(): void {}

  public stop(): void {}
}

export function createProgressTracker(label: string, totalBytes: number): ProgressTracker {
  if (!process.stderr.isTTY || totalBytes <= 0) {
    return new NoopProgressTracker();
  }

  return new CliProgressTracker(label, totalBytes);
}
