declare module 'cli-progress' {
  type StreamLike = { write(chunk: string): boolean };

  export interface SingleBarOptions {
    format?: string;
    hideCursor?: boolean;
    clearOnComplete?: boolean;
    barsize?: number;
    stream?: StreamLike;
  }

  /** Opaque preset object from `Presets.*` (library does not export a public shape). */
  export type Preset = object;

  export class SingleBar {
    constructor(options?: SingleBarOptions, preset?: Preset);
    start(total: number, startValue: number): void;
    update(value: number): void;
    increment(delta?: number): void;
    stop(): void;
  }

  export const Presets: {
    shades_classic: Preset;
  };

  const cliProgress: {
    SingleBar: typeof SingleBar;
    Presets: typeof Presets;
  };

  export default cliProgress;
}
