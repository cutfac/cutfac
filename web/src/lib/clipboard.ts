import { toast } from "sonner";

import { messages } from "../i18n/index.ts";
import { errorText } from "./notify.ts";
import { createPromptCopy } from "./prompt-copy.ts";

const writeText = async (text: string) => navigator.clipboard.writeText(text);

export function copyText(text: string, done: string, failed?: string) {
  writeText(text)
    .then(() => toast.success(done))
    .catch((cause) => toast.error(failed ?? messages().common.couldNotCopy(errorText(cause))));
}

const promptCopy = createPromptCopy({
  writeText,
  success: (message) => toast.success(message),
  failure: (message) => toast.error(message),
  offerRetry: (message, action) => toast(message, { action }),
  text: () => {
    const t = messages();

    return {
      copied: (request) => t.composer.promptCopied(request),
      ready: (request) => t.composer.promptReady(request),
      copy: t.common.copy,
      failed: (cause) => t.common.couldNotCopy(errorText(cause)),
    };
  },
});

/** Copy a request's prompt, naming the request; only the latest copy asked for wins. */
export function copyPrompt(
  number: number | undefined,
  prompt: Promise<string>,
  onError: (cause: unknown) => void,
) {
  promptCopy.request(number, prompt, onError);
}
