import type { Composition, FrameRange } from "./composition.ts";

export type MergeSide = "mine" | "theirs";

export type MergePart = "shot" | "footage" | "voice" | "look" | "layer" | "order" | "music";

export interface MergeInput {
  readonly base: Composition;
  readonly current: Composition;
  readonly variant: Composition;
  /** current의 전역 프레임. 0 <= from < until <= totalFrames(current). */
  readonly range: FrameRange;
  readonly choices?: Readonly<Record<string, MergeSide>>;
}

export interface MergeItem {
  readonly id: string;
  /** conflict: 현재본과 시안이 같은 대상을 다르게 바꿈. edge: 시안만 바꿨지만 그 변경이 구간 경계를 넘음. */
  readonly kind: "conflict" | "edge";
  readonly part: MergePart;
  /** 그 조각이 있는 현재본 장면 id. 현재본에 없으면 시안 장면 id. music이면 "". */
  readonly scene: string;
  readonly layer?: {
    readonly id: string;
    readonly kind: "text" | "box" | "image";
    /** 텍스트 레이어의 각 쪽 문구. 그쪽에 레이어가 없으면 생략. */
    readonly mine?: string;
    readonly theirs?: string;
  };
  /** 현재본에서의 위치(전역 프레임). 현재본에 없으면 undefined. */
  readonly mine: FrameRange | undefined;
  /** 시안에서의 위치(시안의 전역 프레임). 시안에 없으면 undefined. */
  readonly theirs: FrameRange | undefined;
  /** film을 만들 때 쓴 선택. choices에 없으면 "mine". */
  readonly choice: MergeSide;
}

export interface Merge {
  readonly film: Composition;
  readonly items: readonly MergeItem[];
  /** film에 들어간 시안 변경 수: 자동으로 가져온 것 + theirs를 고른 항목. */
  readonly taken: number;
  /** 구간 밖이라 가져오지 않은 시안 변경 수(양쪽 다 바꾼 구간 밖 대상 포함). */
  readonly outside: number;
  /** changedRanges(current, film). */
  readonly changes: readonly FrameRange[];
}

export type MergeBlock = "format" | "order" | "ambiguous" | "invalid";

export interface MergeUnavailable {
  readonly reason: MergeBlock;
  readonly message: string;
}
