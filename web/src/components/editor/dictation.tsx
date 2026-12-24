import { Option } from "effect";
import { CheckIcon, MicIcon, Undo2Icon, XIcon } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";

import { InputGroupButton } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";

import type { AgentChoice } from "../../api.ts";
import { desktop } from "../../desktop.ts";
import { currentLocale, useMessages } from "../../i18n/index.ts";
import { insertTranscript, recordRequest } from "../../lib/dictation.ts";
import { Hint } from "./hint.tsx";

interface VoiceInput {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  agent: AgentChoice;
  body: string;
  onBody: (body: string) => void;
  enabled: boolean;
}

type Phase =
  | { name: "idle" | "starting" | "transcribing" | "correcting" }
  | { name: "recording"; stream: MediaStream };

type Draft = ReturnType<typeof insertTranscript>;

interface Session {
  controller: AbortController;
  stop?: () => void;
}

const claimMic = "cutfac:record";

export const DICTATION_SHORTCUT = "⌃⇧M";

function Recording({ stream }: { stream: MediaStream }) {
  const meter = useRef<HTMLCanvasElement>(null);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((v) => v + 1), 1000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const canvas = meter.current;
    const ctx = canvas?.getContext("2d");

    if (!canvas || !ctx || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const bars = new Uint8Array(16);
    ctx.fillStyle = getComputedStyle(canvas).color;

    const update = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const power = samples.reduce((sum, v) => sum + v * v, 0) / samples.length;
      bars.copyWithin(0, 1);
      bars[bars.length - 1] = Math.min(canvas.height, 2 + Math.round(140 * Math.sqrt(power)));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      bars.forEach((height, i) => ctx.fillRect(i * 6, (canvas.height - height) / 2, 4, height));
    }, 80);

    return () => {
      window.clearInterval(update);
      void audio.close();
    };
  }, [stream]);

  return (
    <>
      <canvas
        ref={meter}
        width={96}
        height={32}
        aria-hidden="true"
        className="h-4 w-12 motion-reduce:hidden"
      />
      <span aria-hidden="true" className="tabular-nums">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </span>
    </>
  );
}

export function useDictation({ inputRef, agent, body, onBody, enabled }: VoiceInput) {
  const t = useMessages().composer.dictation;
  const voice = desktop?.dictation;
  const target = enabled && voice ? agent : undefined;
  const active = useRef<Session | null>(null);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [undo, setUndo] = useState<{ original: Draft; corrected: string }>();
  const recording = phase.name === "recording";
  const locked = phase.name !== "idle" && phase.name !== "correcting";

  const cancel = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
    setPhase({ name: "idle" });
    setUndo(undefined);
  }, []);

  function insert(draft: Draft) {
    onBody(draft.body);
    const input = inputRef.current;
    input?.focus();

    requestAnimationFrame(() => {
      if (input?.value === draft.body && document.activeElement === input) {
        input.setSelectionRange(draft.cursor, draft.cursor);
      }
    });
  }

  async function start() {
    const input = inputRef.current;

    if (!enabled || !voice || !input || active.current) return;

    window.dispatchEvent(new Event(claimMic));
    const session: Session = { controller: new AbortController() };
    const { signal } = session.controller;
    const locale = currentLocale();
    const { selectionStart, selectionEnd } = input;
    const atCursor = (text: string) => insertTranscript(body, selectionStart, selectionEnd, text);

    const current = (value: string) =>
      !signal.aborted && inputRef.current === input && input.value === value;

    active.current = session;
    setPhase({ name: "starting" });
    setUndo(undefined);
    input.focus();

    try {
      const audio = await recordRequest(signal, voice.requestMicrophone, (stop, stream) => {
        session.stop = stop;
        setPhase({ name: "recording", stream });
      });

      delete session.stop;

      if (Option.isNone(audio) || !current(body)) return;

      setPhase({ name: "transcribing" });
      const result = await voice.transcribe(audio.value, locale);

      if (!current(body)) return;

      if (result.status !== "ok") {
        toast.error(t[result.status]);

        return;
      }

      const original = atCursor(result.text);
      insert(original);

      if (
        agent === "queue" ||
        agent === "opencode" ||
        agent === "antigravity" ||
        !(await voice.autoCorrect()) ||
        signal.aborted
      )
        return;

      setPhase({ name: "correcting" });
      const corrected = await voice.correct(result.text, agent);

      if (corrected && corrected !== result.text && current(original.body)) {
        const updated = atCursor(corrected);
        insert(updated);
        setUndo({ original, corrected: updated.body });
      }
    } catch (error) {
      if (signal.aborted || !current(body)) return;
      const denied = error instanceof DOMException && error.name === "NotAllowedError";
      toast.error(denied ? t.microphone : t.failed);
    } finally {
      if (active.current === session) {
        active.current = null;
        setPhase({ name: "idle" });
      }
    }
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;

    const toggle =
      event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && event.code === "KeyM";

    if (active.current && event.key === "Escape") {
      cancel();
    } else if (locked && event.key === "Enter" && event.target === inputRef.current) {
      if (recording && !event.repeat) active.current?.stop?.();
    } else if (toggle && (active.current || event.target === inputRef.current)) {
      if (!event.repeat) {
        if (recording) active.current?.stop?.();
        else if (phase.name === "idle") void start();
      }
    } else return;

    event.preventDefault();
    event.stopPropagation();
  });

  useEffect(() => {
    if (target === undefined) return;

    const key = (event: KeyboardEvent) => onKey(event);

    const stop = () => {
      if (active.current) cancel();
    };

    const onBlur = () => {
      if (active.current?.stop) stop();
    };

    window.addEventListener("keydown", key, true);
    window.addEventListener(claimMic, stop);
    window.addEventListener("pagehide", stop);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", stop);

    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener(claimMic, stop);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", stop);
      stop();
    };
  }, [cancel, target]);

  const controls = !voice ? null : phase.name === "idle" ? (
    <>
      {undo && body === undo.corrected ? (
        <Hint label={t.restore}>
          <InputGroupButton
            variant="quiet"
            size="icon-sm"
            aria-label={t.restore}
            onClick={() => {
              insert(undo.original);
              setUndo(undefined);
            }}
          >
            <Undo2Icon />
          </InputGroupButton>
        </Hint>
      ) : null}
      <Hint label={t.start} keys={DICTATION_SHORTCUT}>
        <InputGroupButton
          variant="quiet"
          size="icon-sm"
          disabled={!enabled}
          aria-label={t.start}
          aria-keyshortcuts="Control+Shift+M"
          onClick={() => void start()}
        >
          <MicIcon />
        </InputGroupButton>
      </Hint>
    </>
  ) : (
    <>
      <span
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        aria-live="polite"
      >
        {recording ? (
          <span className="size-2 rounded-full bg-destructive motion-safe:animate-pulse" />
        ) : (
          <Spinner />
        )}
        <span className="truncate">{t[phase.name]}</span>
        {recording && <Recording stream={phase.stream} />}
      </span>
      <InputGroupButton size="icon-sm" aria-label={t.cancel} title={t.cancel} onClick={cancel}>
        <XIcon />
      </InputGroupButton>
      {recording ? (
        <InputGroupButton
          variant="default"
          size="icon-sm"
          aria-label={t.finish}
          title={t.finish}
          onClick={() => active.current?.stop?.()}
        >
          <CheckIcon />
        </InputGroupButton>
      ) : null}
    </>
  );

  return { controls, locked, cancel };
}
