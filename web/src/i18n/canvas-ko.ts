import type { canvasEn } from "./canvas-en.ts";

export const canvasKo: typeof canvasEn = {
  board: "캔버스",
  row: "스토리보드 줄",
  note: "메모",
  noteHint: "메모를 적어 두세요…",
  reference: "자료",
  references: "자료",
  cut: "컷",
  drag: "끌어 옮기기",
  removeItem: "캔버스에서 빼기",
  duplicateRow: "줄 복제",
  removeRow: "줄 빼기",
  openRow: "이 줄 열기",
  placeOnCanvas: "캔버스에 놓기",
  tempRow: "열어 둔 버전",
  active: "작업 중",
  video: "영상",
  openVideo: "영상 열기",
  onlyCut: "줄에서 꺼내기는 컷이 두 개 이상일 때만 돼요",
  noReferences: "아직 참고 자료가 없어요",
  selection: {
    notes: (n) => `메모 ${n}개`,
    references: (n) => `참고 자료 ${n}개`,
    cuts: (n) => `컷 ${n}개`,
    rows: (n) => `줄 ${n}개`,
  },
};
