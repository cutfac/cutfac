import type { canvasSelectEn } from "./canvas-select-en.ts";

export const canvasSelectKo: typeof canvasSelectEn = {
  ask: (numbers) => `${numbers}번 컷을 어떻게 바꿀까요?`,
  inspect: "크게 보기",
  tryAnother: "다른 안 만들기",
  actions: "선택 메뉴",
};
