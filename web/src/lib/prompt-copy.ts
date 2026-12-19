/** The words a prompt copy shows, in the user's language, for a chat request number. */
export interface PromptCopyText {
  readonly copied: (request: number | undefined) => string;
  readonly ready: (request: number | undefined) => string;
  readonly copy: string;
  readonly failed: (cause: unknown) => string;
}

/** What copying a prompt touches outside this module: the clipboard and the toasts. */
export interface PromptCopyEffects {
  readonly writeText: (prompt: string) => Promise<void>;
  readonly success: (message: string) => void;
  readonly failure: (message: string) => void;
  readonly offerRetry: (message: string, action: { label: string; onClick: () => void }) => void;
  readonly text: () => PromptCopyText;
}

export interface PromptCopy {
  /**
   * Copies the prompt of request `number` once `prompt` resolves. Only the latest copy asked for
   * reaches the clipboard: an older prompt that arrives later is dropped instead of overwriting it.
   */
  readonly request: (
    number: number | undefined,
    prompt: Promise<string>,
    onError: (cause: unknown) => void,
  ) => void;
}

export function createPromptCopy(effects: PromptCopyEffects): PromptCopy {
  let latest = 0;
  let writes: Promise<void> = Promise.resolve();

  const enqueue = (token: number, run: () => Promise<void>) => {
    writes = writes.then(
      async () => {
        if (token !== latest) return;

        await run();
      },
      () => undefined,
    );
  };

  const retry = (prompt: string, number: number | undefined) => {
    const token = ++latest;

    enqueue(token, async () => {
      try {
        await effects.writeText(prompt);
      } catch (cause) {
        if (token === latest) effects.failure(effects.text().failed(cause));

        return;
      }

      if (token === latest) effects.success(effects.text().copied(number));
    });
  };

  const copy = (token: number, prompt: string, number: number | undefined) => {
    enqueue(token, async () => {
      try {
        await effects.writeText(prompt);
      } catch {
        if (token !== latest) return;

        const t = effects.text();

        effects.offerRetry(t.ready(number), {
          label: t.copy,
          onClick: () => retry(prompt, number),
        });

        return;
      }

      if (token === latest) effects.success(effects.text().copied(number));
    });
  };

  return {
    request(number, prompt, onError) {
      const token = ++latest;

      void prompt.then(
        (text) => {
          if (token === latest) copy(token, text, number);
        },
        (cause) => {
          if (token === latest) onError(cause);
        },
      );
    },
  };
}
