import type { OnboardingMessages } from "./onboarding-en.tsx";

/** 처음 실행할 때의 문구, 해요체. */
export const onboardingKo: OnboardingMessages = {
  step: (current, total) => `${total}단계 중 ${current}단계`,
  linkWaiting: "링크로 받은 영상 요청이 기다리고 있어요. 설정을 마치면 바로 열려요.",
  back: "이전",
  skipAll: "전체 건너뛰기",
  skipToEditor: "건너뛰고 바로 만들기",
  openingEditor: "편집기 여는 중…",
  welcome: {
    title: "컷팩에 오신 걸 환영해요",
    body: [
      "에이전트에게 말로 부탁해서 짧은 영상을 만들어요.",
      "고치고 싶은 순간을 가리키고, 여러 버전을 나란히 비교해 보세요.",
    ],
    start: "시작하기",
    haveAccount: "이미 계정이 있으신가요?",
    signIn: "로그인",
    signedInAs: (email) => `${email} 계정으로 로그인됨`,
    signedInToast: (email) => `${email} 계정으로 로그인했어요.`,
  },
  agent: {
    draftTitle: "어떤 영상을 만들까요?",
    draftBody:
      "지금은 요청을 작성하고 복사할 수 있어요. 여기서 바로 영상을 만들려면 에이전트를 설정하세요.",
    setup: "에이전트 설정",
    later: "나중에 설정",
    title: "에이전트를 준비할게요",
    body: "컷팩은 이 Mac의 Claude Code, Codex, OpenCode, Antigravity 중 하나로 영상을 만들어요. 하나만 있으면 돼요.",
    checking: "이 Mac에서 에이전트를 찾는 중…",
    checkingOne: "확인하는 중…",
    checkFailed: "에이전트를 확인하지 못했어요",
    tryAgain: "다시 시도",
    state: {
      missing: "아직 설치되지 않았어요",
      outdated: (version) =>
        version === undefined ? "업데이트가 필요해요" : `${version} 버전은 업데이트가 필요해요`,
      signedOut: "설치되어 있어요. 로그인하면 쓸 수 있어요.",
      ready: "준비됐어요",
    },
    fix: {
      missing: "설치",
      outdated: "업데이트",
      signedOut: "로그인",
    },
    fixing: {
      missing: "설치하는 중…",
      outdated: "업데이트하는 중…",
      signedOut: "브라우저에서 로그인을 마쳐 주세요…",
    },
    failed: "끝까지 진행되지 않았어요. 대신 터미널에서 실행할 수 있어요:",
    copied: "복사했어요. 터미널에 붙여 넣고 돌아오세요.",
    checkAgain: "다시 확인",
    subscription:
      "OpenCode에서는 무료 모델도 선택할 수 있어요. 제공되는 모델은 계정에 따라 달라요.",
    pick: "영상을 만들 에이전트를 골라 주세요.",
    unavailable:
      "Antigravity가 아직 준비되지 않았어요. 지금이나 나중에 설정하거나, 준비된 다른 에이전트를 골라 주세요.",
    antigravity:
      "자료는 다른 에이전트에 보내지 않고 저장해요. 자료를 바로 읽거나 템플릿을 가져올 때는 해당 작업을 맡길 다른 에이전트를 골라 주세요.",
    picked: "이걸로 쓸게요",
    next: "다음",
  },
  connections: {
    title: "에이전트 채팅에서 컷팩 쓰기",
    body: "어느 폴더에서든 컷팩 도구를 쓸 에이전트를 골라 주세요. 선택을 끄면 연결도 꺼져요.",
    loading: "에이전트 연결을 확인하는 중…",
    checkFailed: "에이전트 연결을 확인하지 못했어요",
    retry: "다시 시도",
    connectOn: (agent) => `${agent}에서 어느 폴더든 컷팩 쓰기`,
    connected: "연결됨",
    off: "꺼짐",
    notConnected: "아직 연결되지 않음",
    notDetected: "감지되지 않음",
    saving: "연결을 저장하는 중…",
    save: "연결 저장",
    saveFailed: "에이전트 연결을 저장하지 못했어요",
    choicesSaved: "연결 선택을 저장했어요.",
    resultError: (agent, detail) => `${agent}: ${detail}`,
    continueWithout: "연결 없이 계속",
    copyPrompt: "에이전트용 프롬프트 복사",
    copyPromptFor: (agent) => `${agent}용 프롬프트 복사`,
    promptCopied: (agent) => `${agent}용 프롬프트를 복사했어요. ${agent}에 붙여 넣어 주세요.`,
    promptUnavailable: "감지된 에이전트를 켜면 프롬프트를 복사할 수 있어요.",
    prompt: (args) =>
      [
        `${args.label}에서만 컷팩을 연결해 주세요. 어느 폴더에서든 ${args.label}가 컷팩의 MCP 도구를 쓸 수 있게 하려는 거예요.`,
        `1. 터미널에서 실행: ${args.command} --agent ${args.agent}`,
        `2. ${args.label}를 다시 시작해 주세요.`,
        `3. ${args.label}의 MCP 서버 목록에 ${args.server}가 있는지 확인해 주세요.`,
        "4. get_skill과 workspace_overview를 먼저 호출한 뒤 get_app_state를 호출해 주세요.",
        "다른 에이전트의 연결과 권한 설정은 바꾸지 마세요.",
      ].join("\n"),
    notice: (agents, settings) => (
      <>
        {agents}에서 컷팩 도구를 쓸 수 있게 연결됐어요. 바꾸려면 {settings}에서 바꿔 주세요.
      </>
    ),
    settingsLink: "설정 > AI 에이전트",
    dismissNotice: "알림 닫기",
    dismissFailed: (detail) => `알림을 닫지 못했어요: ${detail}`,
  },
  access: {
    title: "에이전트가 화면을 보고 쓸 수 있게 해 주세요",
    body: "영상에 쓸 화면을 녹화하고, 부탁하면 앱을 직접 써요.",
    waiting: "목록에 없으면 +로 추가해요.",
    turnOn: "켜기",
    on: "켜짐",
    skip: "나중에 하기",
    next: "다음",
    link: "화면 녹화·앱 쓰기 켜기",
    settingsTitle: "Mac 권한",
    screen: "화면 기록",
    accessibility: "손쉬운 사용",
    deviceControl: "기기 제어 및 데이터 접근",
  },
  ready: {
    title: "첫 영상을 시작해 볼까요?",
    body: "영상과 템플릿은 이 폴더에 저장돼요. 에이전트 설정과 브리프 작성은 나중에 해도 돼요.",
    savedIn: "저장 위치",
    failed: "워크스페이스를 만들지 못했어요. 다시 시도해 주세요.",
    retry: "다시 시도",
    defaultName: "내 영상",
    start: "만들기 시작",
    creating: "준비하는 중…",
  },
};
