import type { canvasBarEn } from "./canvas-bar-en.ts";

export const canvasBarKo: typeof canvasBarEn = {
  saved: "저장됨",
  edits: (count) => `수정 ${count}개`,
  viewing: (before) => `${before} 보는 중`,
  versionCompare: "버전 비교…",
  compareToggle: (label) => `${label} 보기`,
  make: "영상 만들기",
  makeWithRequest: "요청 덧붙여 만들기…",
  detach: "새 창에서 열기",
  dock: "다시 붙이기",
  exit: "편집기로 돌아가기",
};
