import { particle, withParticle } from "../lib/korean.ts";
import type { ApprovalMessages } from "./approval-en.tsx";

/** 에이전트가 도구를 쓰기 전에 보드에서 묻는 문구, 해요체. */
export const approvalKo: ApprovalMessages = {
  asks: (agent, kind, tool) => {
    const who = withParticle(agent, "이/가");

    return {
      command: `${who} 명령을 실행하려고 해요`,
      network: `${who} 인터넷에 접속하려고 해요`,
      edit: `${who} 파일을 고치려고 해요`,
      access: `${who} 권한을 더 달라고 해요`,
      mcp: `${who} MCP 도구를 호출하려고 해요`,
      tool: `${who} ${tool} 도구를 쓰려고 해요`,
      question: `${who} 물어봐요`,
    }[kind];
  },
  network: "인터넷 접속",
  notices: {
    "mcp-empty-args": "전달된 인수가 없어요.",
    "mcp-supplied-args": "인수가 포함되어 있어요 (내용 숨김).",
    "mcp-unverified": "어느 MCP 서버와 도구를 호출하는지 확인할 수 없어요.",
    "mcp-conflicting": "도구 정보가 서로 다르거나 비어 있어요 (내용 숨김). 확인 후 허용하세요.",
    "mcp-command": "명령이 포함되어 있어요. 확인한 뒤 허용하세요.",
    "mcp-address": "웹 또는 네트워크 주소가 포함되어 있어요. 확인 후 허용하세요.",
    "mcp-unrecognized": "여기에 표시되지 않은 추가 정보가 있어요. 확인 후 허용하세요.",
  },
  allow: "허용",
  once: "이번만 허용",
  always: "항상 허용",
  keeps: (agent, rules, session) => {
    const who = withParticle(agent, "이/가");
    const when = session ? "이 대화에서는" : "앞으로";

    if (rules.length === 0) return `항상 허용하면 ${when} ${who} 이 작업을 다시 묻지 않아요.`;

    const named = rules.join(", ");

    return (
      <>
        항상 허용하면 {when} {who} <span className="font-mono">{named}</span>
        {particle(named, "은/는")} 묻지 않아요.
      </>
    );
  },
  deny: "거부",
  question: {
    required: "필수",
    optional: "선택",
    customRequired: "직접 입력 필수",
    number: "숫자",
    integer: "정수",
    text: "글자 수",
    list: "선택 개수",
    invalid: "답을 확인해 주세요",
    other: "직접 입력하기",
    secret: "여기에 입력하세요",
    send: "보내기",
    decline: "거절",
    cancel: "취소",
    skip: "건너뛰기",
  },
  waiting: "답을 기다리는 중…",
};
