import { ArrowRightIcon, LanguagesIcon } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";

import { AccessStep } from "@/components/onboarding/access-step";
import { AgentStep } from "@/components/onboarding/agent-step";
import { OnboardingFrame, SkipButton, type SkipSetup } from "@/components/onboarding/frame";
import { MakeStep } from "@/components/onboarding/make-step";
import { ReadyStep } from "@/components/onboarding/ready-step";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import type { AgentName } from "../api.ts";
import {
  desktop,
  type AccountState,
  type CutfacDesktop,
  type CutfacOnboarding,
  type OnboardingStep,
} from "../desktop.ts";
import { href } from "../hooks.ts";
import {
  isLocale,
  LOCALE_NAMES,
  LOCALES,
  setLocale,
  useLocale,
  useMessages,
} from "../i18n/index.ts";
import { EMPTY_BRIEF } from "../lib/brief.ts";
import { errorText } from "../lib/notify.ts";

type Step = Exclude<OnboardingStep, "welcome">;

const STEPS = ["agent", "make", "access", "folder"] as const satisfies ReadonlyArray<Step>;

/** Each step opens the next by its page, so the app keeps where the user is if they quit. */
const go = (step: Step | "welcome") => {
  location.hash = step === "welcome" ? href("welcome") : href("welcome", step);
};

/**
 * The first launch before there is a workspace: Welcome, then the agent, which everything after it
 * runs on, then what to make, the permissions the agent works under, and where it all is kept,
 * which makes the workspace. One at a time; the app answers them over its bridge, since there is no
 * server yet.
 */
export function Welcome({
  onboarding,
  step,
}: {
  onboarding: CutfacOnboarding;
  step: string | undefined;
}) {
  const current = STEPS.find((candidate) => candidate === step);
  const [afterMake, setAfterMake] = useState<"access" | "folder">("access");
  const [skipping, setSkipping] = useState(false);
  const [savingAgent, setSavingAgent] = useState(false);
  const t = useMessages().onboarding;

  const skip: SkipSetup = {
    busy: skipping,
    run: () => {
      if (skipping) return;
      setSkipping(true);

      const failed = () => {
        setSkipping(false);
        toast.error(t.ready.failed);
      };

      void onboarding.skipSetup(t.ready.defaultName).then((failure) => {
        if (failure !== undefined) failed();
      }, failed);
    },
  };

  const resumeBrief = useCallback(() => {
    setAfterMake("folder");
    location.replace(href("welcome", "make"));
  }, []);

  if (current === "agent") {
    const proceed = (agent: AgentName | undefined) => {
      if (savingAgent) return;

      if (agent === undefined) return go("make");

      setSavingAgent(true);
      void onboarding
        .draft()
        .then((draft) =>
          onboarding.saveDraft({ ...(draft ?? { brief: EMPTY_BRIEF, sources: [] }), agent }),
        )
        .then(
          () => go("make"),
          (cause) => toast.error(errorText(cause), { description: t.agent.tryAgain }),
        )
        .finally(() => setSavingAgent(false));
    };

    return (
      <div className="contents" inert={savingAgent}>
        <OnboardingFrame step={1} skip={skip}>
          <AgentStep
            onboarding={onboarding}
            restoreDraft
            onDone={proceed}
            onBack={() => go("welcome")}
          />
        </OnboardingFrame>
      </div>
    );
  }

  if (current === "make") {
    return (
      <OnboardingFrame step={2} wide skip={skip}>
        <MakeStep
          onboarding={onboarding}
          onDone={() => {
            go(afterMake);
            setAfterMake("access");
          }}
          onBack={() => {
            setAfterMake("access");
            go("agent");
          }}
        />
      </OnboardingFrame>
    );
  }

  if (current === "access") {
    return (
      <OnboardingFrame step={3} skip={skip}>
        <AccessStep onboarding={onboarding} onDone={() => go("folder")} onBack={() => go("make")} />
      </OnboardingFrame>
    );
  }

  if (current === "folder") {
    return (
      <OnboardingFrame step={4} skip={skip}>
        <ReadyStep onboarding={onboarding} onBack={() => go("access")} onNeedsBrief={resumeBrief} />
      </OnboardingFrame>
    );
  }

  return (
    <OnboardingFrame>
      <Greeting onboarding={onboarding} skip={skip} onStart={() => go("agent")} />
    </OnboardingFrame>
  );
}

/**
 * The app's icon, what it does in a sentence, and the one button that starts. The language is the
 * Mac's own; it can be switched under the button before anything else is read.
 */
function Greeting({
  onboarding,
  onStart,
  skip,
}: {
  onboarding: CutfacOnboarding;
  onStart: () => void;
  skip: SkipSetup;
}) {
  const t = useMessages().onboarding.welcome;
  const [icon, setIcon] = useState<string>();

  useEffect(() => {
    onboarding.appIcon().then(
      (app) => setIcon(app.icon),
      () => undefined,
    );
  }, [onboarding]);

  return (
    <div className="flex flex-col items-center gap-8 text-center">
      {/* The space is kept while the icon loads, so nothing below it moves. */}
      <div className="size-24">
        {icon === undefined ? null : (
          <img
            src={icon}
            alt=""
            draggable={false}
            className="size-24 animate-in duration-500 zoom-in-90 fade-in"
          />
        )}
      </div>
      <header className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight text-balance">{t.title}</h1>
        <p className="text-sm/relaxed text-balance text-muted-foreground">
          {t.body.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </p>
      </header>
      <div className="flex w-full flex-col items-center gap-3">
        <div className="flex w-full max-w-64 flex-col gap-1.5">
          <Button size="lg" className="w-full" disabled={skip.busy} onClick={onStart}>
            {t.start}
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
          <SkipButton skip={skip} welcome />
        </div>
        {desktop === undefined ? null : (
          <WelcomeAccount desktopApi={desktop} disabled={skip.busy} />
        )}
      </div>
      <LanguagePicker />
    </div>
  );
}

interface WelcomeAccountState {
  account: AccountState;
  signedInHere: boolean;
  pendingSignIn: boolean;
}

function WelcomeAccount({
  desktopApi,
  disabled,
}: {
  desktopApi: CutfacDesktop;
  disabled: boolean;
}) {
  const t = useMessages().onboarding.welcome;
  const [state, setState] = useState<WelcomeAccountState>();

  const notifySignedIn = useEffectEvent((email: string) => {
    toast.success(t.signedInToast(email));
  });

  useEffect(() => {
    let active = true;
    let received = false;
    let previousSignedIn: boolean | undefined;

    const apply = (next: AccountState) => {
      if (
        next.status === "signing-in" ||
        (next.status === "refreshing" && previousSignedIn === false)
      ) {
        if (previousSignedIn === undefined) previousSignedIn = false;

        setState((prev) => ({
          account: next,
          signedInHere: (prev?.signedInHere ?? false) && next.signedIn,
          pendingSignIn: true,
        }));

        return;
      }

      const confirmed = next.signedIn && next.user !== null && next.status === "signed-in";
      const justSignedIn = previousSignedIn === false && confirmed;
      previousSignedIn = next.signedIn;

      if (justSignedIn && next.user !== null) notifySignedIn(next.user.email);

      setState((prev) => ({
        account: next,
        signedInHere: justSignedIn || ((prev?.signedInHere ?? false) && next.signedIn),
        pendingSignIn: false,
      }));
    };

    const unsubscribe = desktopApi.account.onChange((next) => {
      if (!active) return;
      received = true;
      apply(next);
    });

    void desktopApi.account.get().then(
      (next) => {
        if (active && !received) apply(next);
      },
      () => undefined,
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktopApi]);

  if (state === undefined) return null;

  const signedInUser = state.account.signedIn && !state.pendingSignIn ? state.account.user : null;

  if (signedInUser !== null && signedInUser.plan === "pro" && !state.signedInHere) return null;

  return (
    <p className="max-w-full truncate text-xs text-muted-foreground">
      {signedInUser === null ? <>{t.haveAccount} </> : null}
      <button
        type="button"
        disabled={disabled}
        onClick={() => desktopApi.requestLicenseKey()}
        className={
          signedInUser === null
            ? "font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
            : "underline-offset-4 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:outline-none"
        }
      >
        {signedInUser === null ? t.signIn : t.signedInAs(signedInUser.email)}
      </button>
    </p>
  );
}

function LanguagePicker() {
  const t = useMessages();
  const locale = useLocale();

  return (
    // The icon hangs off the left of the choices, so the choices themselves sit centred.
    <div className="relative -mt-4 text-muted-foreground">
      <LanguagesIcon
        className="absolute top-1/2 right-full mr-1.5 size-3.5 -translate-y-1/2"
        aria-hidden
      />
      <ToggleGroup
        size="sm"
        aria-label={t.language.label}
        value={[locale]}
        onValueChange={([picked]) => {
          if (picked !== undefined && isLocale(picked)) setLocale(picked);
        }}
      >
        {LOCALES.map((option) => (
          <ToggleGroupItem key={option} value={option} lang={option}>
            {LOCALE_NAMES[option]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
