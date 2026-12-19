export interface ScrubDisplay {
  show(time: number): boolean;
  seek(time: number): boolean;
  prefetch?(time: number): void;
  release(): void;
}

export interface PlayerState {
  readonly time: number;
  readonly duration: number;
  /** Once the first frame is available or the file failed, other media work can start. */
  readonly settledSrc: string | undefined;
  readonly paused: boolean;
  readonly muted: boolean;
  /** Width over height of the frame, once the video's metadata has loaded. */
  readonly ratio: number | undefined;
}

/** A stretch of the video that plays over and over, so a selection can be watched as a whole. */
export interface Loop {
  readonly start: number;
  readonly end: number;
}

/** Where a reloaded file picks up: agents rewrite media in place, and the playhead should stay. */
export interface Resume {
  readonly path: string;
  readonly time: number;
}

export const INITIAL: PlayerState = {
  time: 0,
  duration: 0,
  settledSrc: undefined,
  paused: true,
  muted: false,
  ratio: undefined,
};

export const clamp = (value: number, max: number) => Math.min(Math.max(0, value), max);
