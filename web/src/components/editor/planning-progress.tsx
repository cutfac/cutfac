import { ArrowLeftIcon, MessageCircleQuestionIcon } from "lucide-react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { PlanValue } from "../../../../src/core/planningResult.ts";
import { useMessages } from "../../i18n/index.ts";
import type { CreativeRequest } from "../../lib/creative.ts";
import { sendFailed } from "../../lib/notify.ts";
import { PlanPreview } from "./plan-preview.tsx";
import { usePlanning } from "./planning-context.ts";

function material({ ideas, outline, plan }: CreativeRequest): PlanValue | undefined {
  if (plan) return { kind: "board", plan };

  if (outline) return { kind: "outline", outline };
  const [first, ...rest] = ideas ?? [];

  if (first) return { kind: "ideas", ideas: [first, ...rest] };
}

export function PlanningProgress() {
  const { creative: t } = useMessages();
  const { page, disabled, close, show, retry } = usePlanning()!;
  const { creative, feedback, pending, queued, parent, question } = page;
  const source = material(creative);
  const retryable = !pending && !queued && !question;

  const status = pending
    ? t.working[creative.kind]
    : queued
      ? t.wait
      : question
        ? t.answer
        : t.problem;

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {parent && (
          <Button size="sm" variant="ghost" onClick={() => show(parent)}>
            <ArrowLeftIcon />
            {t[parent.value.kind]}
          </Button>
        )}
        <Button variant="quiet" size="sm" className="ml-auto" onClick={close}>
          {t.editor}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-3xl border bg-muted/20 p-4">
        <div className="mx-auto my-auto grid w-full max-w-2xl gap-5 py-5">
          <output className="flex items-center justify-center gap-2 text-center text-sm break-keep">
            {pending && <Spinner className="shrink-0" />}
            {question && <MessageCircleQuestionIcon className="size-4 shrink-0" />}
            {status}
          </output>
          {retryable && (
            <Button
              className="justify-self-center"
              disabled={disabled}
              onClick={() => void retry().catch(sendFailed)}
            >
              {t.retry}
            </Button>
          )}
          <SelectionArea className="grid min-w-0 gap-3 rounded-3xl border bg-background p-4 text-sm">
            <p className="max-h-36 overflow-y-auto wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              {feedback.body}
            </p>
            {source && <PlanPreview value={source} />}
          </SelectionArea>
        </div>
      </div>
    </section>
  );
}
