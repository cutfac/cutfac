import type { canvasChangeEn } from "./canvas-change-en.ts";

export const canvasChangeKo: typeof canvasChangeEn = {
  request: "캔버스",
  changedOnBoard: "캔버스에서 이 항목이 바뀌었어요.",
  changed: (count) => `에이전트가 캔버스 ${count}곳을 바꿨어요`,
  skipped: (count) => `${count}곳은 그사이 바뀌어 건너뛰었어요`,
  repeated: (count) => `이미 있는 항목 ${count}개는 다시 넣지 않았어요`,
  undone: "되돌렸어요",
  undoSkipped: (count) => `${count}곳은 그사이 바뀌어 되돌리지 못했어요`,
  undo: "되돌리기",
  dismiss: "닫기",
  requestChanged: (count) => `캔버스 ${count}곳 변경`,
  skippedCount: (count) => `건너뜀 ${count}`,
  repeatedNotes: (count) => `이미 있던 항목 ${count}개`,
  undoneShort: "되돌림",
  writeTimedOut: "서버가 제때 응답하지 않아 캔버스 변경이 저장되지 않았을 수 있어요",
  notLoaded: "서버에서 최신 캔버스를 불러오지 못했어요",
  reload: "다시 불러오기",
};
