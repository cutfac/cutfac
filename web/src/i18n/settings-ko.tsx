import { withParticle } from "../lib/korean.ts";
import type { SettingsMessages } from "./settings-en.tsx";

export const settingsKo: SettingsMessages = {
  setup: {
    title: "설정",
    description: "영상을 만들 에이전트, 에이전트가 할 수 있는 일, 파일이 있는 곳을 정해요.",
    agents: {
      claude: "Claude Code",
      codex: "Codex",
      opencode: "OpenCode",
      antigravity: "Antigravity",
      queue: "복사해서 붙여넣기",
    },
    connectTitle: "AI 에이전트",
    claudeAllowPreset: {
      title: "Claude Code가 매번 묻지 않고 컷팩 도구 사용",
      description:
        "연결과는 별도로 선택할 수 있어요. permissions.allow에서 아래 규칙 하나만 추가하거나 삭제해요.",
      file: "파일",
      rule: "규칙",
      allow: "자동 허용",
      remove: "삭제",
      error: (detail) => `Claude Code 권한을 변경하지 못했어요: ${detail}`,
    },
    externalAccess: {
      title: "외부 에이전트 접근 허용",
      descriptionOn:
        "연결되었거나 허용한 로컬 에이전트가 열린 워크스페이스를 읽고 편집할 수 있어요.",
      descriptionOff: "꺼짐. 꺼 둔 동안에는 외부 에이전트가 컷팩에 연결할 수 없어요.",
      toggleLabel: "외부 에이전트의 컷팩 연결 허용",
      error: (detail) => `외부 접근 설정을 바꾸지 못했어요: ${detail}`,
      approvedTitle: "허용된 외부 클라이언트",
      approvedEmpty: "아직 허용된 외부 클라이언트가 없어요.",
      sourcePreapproved: "컷팩에서 연결됨",
      sourceUser: "보드에서 허용됨",
      revoke: "권한 해제",
      revokeClient: (label) => `${label} 권한 해제`,
      revokeError: (label, detail) => `${label} 권한을 해제하지 못했어요: ${detail}`,
    },
    connectBody:
      "보드에서 시작한 작업은 연결하지 않아도 컷팩의 도구로 에이전트를 실행해요. 연결하면 에이전트 자체 채팅에서도 컷팩을 쓸 수 있어요.",
    connectBodyHeadless:
      "어느 폴더에서든 자기 채팅에서 컷팩을 쓸 에이전트를 골라 주세요. 바꾸면 바로 적용되고, 실행 중인 에이전트는 다시 시작해야 써요.",
    agentsError: "설치된 에이전트를 확인하지 못했어요",
    followUp: {
      title: "채팅",
      label: "후속 메시지 전송 방식",
      steer: "스티어링",
      queue: "큐",
      description: {
        steer: (key) =>
          `작업 중 Enter를 누르면 바로 전달하고, ${key}를 누르면 대기열에 추가해요. OpenCode와 Antigravity는 항상 대기열에 추가해요.`,
        queue: (key) =>
          `작업 중 Enter를 누르면 대기열에 추가하고, ${key}를 누르면 바로 전달해요. OpenCode와 Antigravity는 항상 대기열에 추가해요.`,
      },
    },
    dictation: {
      title: "음성 입력",
      correct: "AI로 받아쓰기 자동 교정",
      description:
        "녹음은 이 Mac에서만 처리해요. Claude Code나 Codex를 선택하면 새로 받아쓴 문장만 보내서 다듬어요. 에이전트 사용량에 포함될 수 있어요. OpenCode와 Antigravity에서는 자동 교정을 건너뛰어요.",
    },
    workspaceTitle: "워크스페이스",
    workspaceBody:
      "컷팩이 만드는 모든 것은 이 폴더의 일반 파일이에요. 백업하거나 git에 올려도 돼요.",
    name: "이름",
    folder: "폴더",
    defaultAgent: "기본 에이전트",
    showFolder: "폴더 보기",
    connectFailed: (agent) => `${withParticle(agent, "을/를")} 연결하지 못했어요`,
    agentReady: "연결됐어요. 에이전트 자체 채팅에서도 컷팩의 도구를 쓸 수 있어요.",
    agentFound:
      "이 컴퓨터에 설치되어 있어요. 연결하면 에이전트 자체 채팅에서도 컷팩을 쓸 수 있어요.",
    agentMissing: "이 컴퓨터에 설치되어 있지 않아요.",
    connectedBadge: "연결됨",
    connecting: "연결하는 중…",
    connect: "연결",
    notInstalled: "설치 안 됨",
    connectionDetected: "이 Mac에서 찾았지만 아직 연결되지 않았어요.",
    connectionConnected: "연결됐어요. 이제 어느 폴더에서든 이 에이전트로 컷팩을 쓸 수 있어요.",
    connectionOff: "꺼짐. 컷팩이 자동으로 다시 연결하지 않아요.",
    connectionNotDetected: "이 Mac에서 찾지 못했어요.",
    connectionToggle: (agent) => `${agent}에서 컷팩 쓰기`,
    connectionError: (agent, detail) => `${agent} 연결을 바꾸지 못했어요: ${detail}`,
    agentOutdated: (agent, version, minimum) =>
      `${agent} ${version} 사용 중 · 컷팩은 ${minimum} 이상을 지원해요.`,
    agentUpdateAvailable: (agent, version, latest) =>
      `${agent} ${latest} 버전이 나왔어요 (현재 ${version}).`,
    dismissUpdate: (agent) => `${agent} 업데이트 알림 닫기`,
    updateFailed: "업데이트를 확인하지 못했어요. 터미널에서 아래 명령을 실행해 주세요.",
    agentUpdated: (agent, version) => `${agent} ${version} 버전을 사용할 수 있어요.`,
  },
  account: {
    dialogTitle: "계정 및 라이선스",
    title: "컷팩 계정",
    description: "Pro를 구독 중인 계정으로 로그인하면 이 Mac에서도 Pro를 사용할 수 있어요.",
    signInGoogle: "Google로 로그인",
    signingIn: "브라우저에서 로그인하는 중… 다시 열기",
    errors: {
      invalid_code: "로그인 링크가 만료되었거나 올바르지 않아요. 다시 로그인해 주세요.",
      storage_unavailable: "이 Mac의 보안 저장소에 접근하지 못했어요. 다시 시도해 주세요.",
      browser_failed: "로그인할 브라우저를 열지 못했어요. 다시 시도해 주세요.",
      request_failed: "계정 상태를 확인하지 못했어요. 다시 시도해 주세요.",
    },
    refresh: "새로고침",
    refreshing: "확인하는 중…",
    signOut: "로그아웃",
    planPro: "Pro",
    planFree: "무료",
    licenseSection: "라이선스 키",
    haveLicenseKey: "라이선스 키가 있으신가요?",
  },
  license: {
    title: "라이선스 키",
    description: (portal) => (
      <>
        Pro 구독 키나 기존 일회성 라이선스 키를 넣으면 영상을 제한 없이 만들 수 있어요.{" "}
        {portal("Polar 고객 포털")}에서 키를 확인하거나 구독을 관리하세요.
      </>
    ),
    label: "라이선스 키",
    placeholder: "라이선스 키를 붙여넣으세요",
    replace: "유효한 새 키를 넣으면 이 Mac에 저장된 키가 바뀌어요.",
    unchanged: "새 키를 사용할 수 없어 기존 라이선스를 그대로 유지했어요.",
    invalid: "유효하지 않은 키예요. Polar 고객 포털에서 다시 복사해 주세요.",
    checking: "확인하는 중…",
    save: "저장",
    granted: "라이선스 키를 저장했어요.",
    ended: "라이선스 키를 저장했지만 요금제가 끝나서 무료 버전으로 쓰고 있어요.",
    full: "라이선스 키를 저장했지만 이 키로 쓸 수 있는 Mac 수를 다 채웠어요. 더 쓰지 않는 Mac에서 Cutfac › 이 Mac 비활성화를 고르면, 다음에 이 Mac으로 돌아올 때 열려요.",
    unavailable: "라이선스 키를 저장했어요. cutfac.com에 연결하지 못해서 아직 확인하지 못했어요.",
  },
  plan: {
    freeTitle: "무료 버전",
    used: (used, limit) => `영상 ${limit}개 중 ${used}개 사용`,
    upgrade: "가격표 보기",
    enterKey: "로그인 또는 라이선스 키",
    manageAccount: "계정 관리",
    accountCue: "계정",
    manage: "관리",
    proBadge: "Pro",
    openSource: "오픈소스 버전",
    getDesktop: "데스크톱 앱 받기",
    limitReached:
      "이 Mac의 무료 영상 한도를 다 썼어요. 컷팩에서 만든 영상은 계속 편집할 수 있어요. 새 영상을 만들거나 컷팩 밖에서 만든 영상을 편집하려면 라이선스 키를 입력하세요.",
  },
};
