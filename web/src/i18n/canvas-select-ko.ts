import type { canvasSelectEn } from "./canvas-select-en.ts";

export const canvasSelectKo: typeof canvasSelectEn = {
  ask: (numbers) => `${numbers}번 컷을 어떻게 바꿀까요?`,
  inspect: "크게 보기",
  tryAnother: "다른 안 만들기",
  tryThree: "3가지 안 만들기",
  combineCuts: "고른 컷으로 새 줄",
  incompatibleArtwork: "고른 컷의 화면 크기가 달라 한 줄로 합칠 수 없어요.",
  tooManyArtworkAssets: "고른 컷의 아트워크 에셋이 128개를 넘어 한 줄로 합칠 수 없어요.",
  crossRowComposerHint: "고른 컷으로 새 줄을 만들거나 Esc로 선택을 해제하세요.",
  mixSuffix: "조합",
  actions: "선택 메뉴",
};
