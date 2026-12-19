import { cutNumbers, type stripEn } from "./strip-en.ts";

const piece = (part: { readonly index: number; readonly count: number }) =>
  `조각 ${part.index}/${part.count}`;

const layers = (count: number) => (count === 1 ? "레이어 하나" : `레이어 ${count}개`);

export const stripKo: typeof stripEn = {
  strip: "콘티",
  show: "보기",
  hide: "숨기기",
  cutLabel: (n) => `${n}번 컷`,
  cutsLabel: (cut) =>
    `${cutNumbers(cut)}번 컷${cut.piece === undefined ? "" : ` · ${piece(cut.piece)}`}`,
  piece,
  multiSelectHint: "⇧클릭으로 여러 컷 선택",
  openOnCanvas: "캔버스에서 보기",
  openOnCanvasTip: "이 영상을 만든 기획을 열고 이 컷을 골라 둬요",
  planningCanvas: "기획 캔버스",
  planningCanvasTip: "작업 줄이 있는 기획 캔버스를 열어요",
  preview: "미리보기",
  changedInVideo: "영상에서 바뀜",
  changedCut: (n) => `${n} · 영상에서 바뀜`,
  changedPiece: (n, part) => `${n} · ${piece(part)}`,
  missingCut: (n) => `${n} · 영상에 없음`,
  changedTip: "영상이 바뀌면서 이 컷이 콘티와 이어지지 않아요. 시안과 영상을 여기서 비교해 보세요.",
  missingTip: "이 컷은 영상에 더 이상 없어요.",
  compareShortcut: "재생 위치의 콘티 컷을 시안과 비교",
  compareCut: (n) => `${n}번 컷 시안 비교`,
  compareCutTip: (n) => `${n}번 컷을 시안과 비교`,
  compareTitle: (n) => `${n}번 컷 · 시안`,
  close: "비교 닫기",
  frameRange: "예정 프레임",
  setRepresentative: "대표 프레임으로 정하기",
  saving: "저장 중…",
  byAgent: "에이전트가 고름",
  byUser: "내가 고름",
  byAuto: "자동",
  matches: "같음",
  differs: "다름",
  changedStatus: "영상에서 바뀜",
  missingLayer: (count) => `${layers(count)}가 없어요`,
  hiddenLayer: (count) => `${layers(count)}가 안 보여요`,
  replacedLayer: (count) => `${layers(count)} 그림이 달라요`,
  movedLayer: (count) => `${layers(count)} 위치가 달라요`,
  resizedLayer: (count) => `${layers(count)} 크기가 달라요`,
  movedReason: (count, px) => `${layers(count)} 위치가 ${px}px 어긋나요`,
  resizedReason: (count, planned, actual) =>
    `${layers(count)} 크기가 달라요 (시안 ${planned} → 영상 ${actual})`,
  moreReasons: (count) => `외 ${count}곳`,
  apart: (count) => `${layers(count)}가 어긋나요`,
  noFrames: "이 컷은 영상에 더 이상 재생되지 않아요.",
  checkMatches: "제작 확인: 시안과 같음",
  checkDiffers: (n) => `제작 확인: ${n}곳 다름`,
  checkChanged: "제작 확인: 영상에서 바뀜",
  checkTip: "저장된 시안 확인 결과예요.",
  currentLayersTip: "지금 영상에 쓰인 시안 레이어 수예요.",
};
