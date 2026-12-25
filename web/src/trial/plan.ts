export const formats = [
  {
    title: "전후 비교",
    id: "P72wjbUuh9M",
    source: "포스터 리디자인",
    reason: "결과를 먼저 보여주고 같은 장면에서 무엇이 달라졌는지 비교해요.",
  },
  {
    title: "3초 퀴즈",
    id: "DGPs3MlFJwU",
    source: "체스 퍼즐",
    reason: "답을 잠깐 숨겨서 보는 사람이 먼저 선택할 시간을 줘요.",
  },
  {
    title: "도구 추천",
    id: "Byx-XAsonxs",
    source: "자주 쓰는 웹사이트",
    reason: "도구 이름보다 언제 꺼내 쓰는지를 먼저 보여줘요.",
  },
] as const;

export type Format = (typeof formats)[number];
