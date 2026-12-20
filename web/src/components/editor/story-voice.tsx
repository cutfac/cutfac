import { Volume2Icon, VolumeXIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

import { useLocale, useMessages } from "../../i18n/index.ts";
import type { Shot } from "../../lib/storyboard.ts";

export function useStoryVoice(shot: Shot | undefined, index: number) {
  const t = useMessages().creative;
  const lang = useLocale();
  const [enabled, enable] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const speech = window.speechSynthesis;
  const line = shot?.line.trim() ?? "";
  const spoken = /[가-힣]/.test(line) ? "ko" : /[a-z]/i.test(line) ? "en" : lang;
  const voice = voices.find((v) => v.lang.toLowerCase().startsWith(spoken));
  const label = !voices.length ? t.unavailable : enabled ? t.silent : t.read;
  useEffect(() => {
    if (!speech) return;
    const refresh = () => setVoices(speech.getVoices().filter((v) => v.localService));
    refresh();
    speech.addEventListener("voiceschanged", refresh);

    return () => speech.removeEventListener("voiceschanged", refresh);
  }, [speech]);

  useEffect(() => {
    if (!enabled || !voice || !speech || !line || !shot || index < 0) return;
    const utterance = new SpeechSynthesisUtterance(line);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = Math.min(
      1.65,
      Math.max(1, line.length / (shot.seconds * (spoken === "ko" ? 6 : 14))),
    );
    speech.speak(utterance);

    return () => speech.cancel();
  }, [speech, enabled, voice, line, shot, index, spoken]);

  return { enabled, disabled: !voices.length, label, toggle: () => enable((value) => !value) };
}

export function StoryVoice({ enabled, disabled, label, toggle }: ReturnType<typeof useStoryVoice>) {
  return (
    <Button
      size="icon-sm"
      variant={enabled ? "secondary" : "ghost"}
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={enabled}
      onClick={toggle}
    >
      {enabled ? <Volume2Icon /> : <VolumeXIcon />}
    </Button>
  );
}
