import { withParticle } from "../lib/korean.ts";
import type { adoptEn } from "./adopt-en.ts";

export const adoptKo: typeof adoptEn = {
  action: "영상에 적용",
  title: "영상에 적용",
  remake: (minutes) =>
    minutes === undefined
      ? "AI가 바뀐 컷을 영상에 다시 만들어요. 몇 분 걸릴 수 있어요."
      : `AI가 바뀐 컷을 영상에 다시 만들어요. 지난번엔 약 ${minutes}분 걸렸어요.`,
  summary: (cuts, scenes, time) => `${cuts}번 컷 → 영상 ${scenes}번 장면 (${time})`,
  apply: "적용",
  cancel: "취소",
  choose: "영상에 적용할 컷",
  cut: (number) => `${number}번 컷`,
  checking: "컷을 다시 확인하고 있어요",
  pick: "적용할 컷을 하나 이상 골라 주세요.",
  body: (cuts) => `선택한 컷만 영상에 적용: ${cuts}번 컷`,
  opening: "도입부",
  video: "영상",
  longerMoved: (subject, amount, scenes) =>
    `${withParticle(subject, "이/가")} ${amount}초 길어져 ${scenes}번 장면이 ${amount}초 늦게 시작해요`,
  shorterMoved: (subject, amount, scenes) =>
    `${withParticle(subject, "이/가")} ${amount}초 짧아져 ${scenes}번 장면이 ${amount}초 빨리 시작해요`,
  longer: (subject, amount) => `${withParticle(subject, "이/가")} ${amount}초 길어져요`,
  shorter: (subject, amount) => `${withParticle(subject, "이/가")} ${amount}초 짧아져요`,
  moved: (scenes) => `${scenes}번 장면은 시작 시간이 바뀌어요`,
  sound: "음악과 소리는 지금 자리에 그대로 있어요",
  stale: "확인한 뒤 영상이 바뀌었어요. 컷을 다시 확인해 주세요.",
  touched: (scenes) =>
    `${scenes}번 장면은 이 줄을 만든 뒤 영상에서 바뀌었어요. 적용하면 그 변경을 이 안으로 바꿔요.`,
  missing: (cuts) => `${cuts}번 컷은 영상에서 찾을 수 없어요. 컷을 다시 골라 주세요.`,
  pieces: (cuts) => `${cuts}번 컷은 영상에서 여러 조각으로 나뉘어 있어요. 컷을 다시 골라 주세요.`,
};
