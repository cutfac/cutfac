import { ArrowLeftIcon, MessageCircleQuestionIcon } from "lucide-react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { PlanValue } from "../../../../src/core/planningResult.ts";
import { isoMillis } from "../../../../src/core/time.ts";
import { useMessages } from "../../i18n/index.ts";
import type { CreativeRequest } from "../../lib/creative.ts";
import { sendFailed } from "../../lib/notify.ts";
import { spanTime } from "../../lib/render.ts";
import { PlanPreview } from "./plan-preview.tsx";
import { usePlanning } from "./planning-context.ts";
import { useNow } from "./render-card.tsx";

function material({ ideas, outline, plan }: CreativeRequest): PlanValue | undefined {
  if (plan) return { kind: "board", plan };

  if (outline) return { kind: "outline", outline };
  const [first, ...rest] = ideas ?? [];

  if (first) return { kind: "ideas", ideas: [first, ...rest] };
}

export function PlanningElapsed() {
  const {
    page: { feedback },
  } = usePlanning()!;

  const { render } = useMessages();
  const start = feedback ? isoMillis(feedback.run?.startedAt ?? feedback.at) : 0;
  const now = useNow(start > 0);

  if (start <= 0) return null;

  return (
    <span className="text-sm text-muted-foreground tabular-nums">
      {render.elapsed(spanTime(Math.max(0, now - start)))}
    </span>
  );
}

export function PlanningProgress() {
  const { creative: t } = useMessages();
  const { page, disabled, close, show, retry } = usePlanning()!;
  const { creative, feedback, pending, queued, parent, question } = page;

  if (!feedback) return null;

  const source = material(creative);
  const retryable = !pending && !queued && !question;

  const hint =
    creative.kind === "auto" || creative.kind === "produce" ? undefined : t.guidance[creative.kind];

  const request =
    !pending ||
    ![
      t.suggest,
      t.boardBody,
      t.developBody,
      t.blendBody,
      t.moreBody,
      t.scriptFile,
      t.ideaFile,
      t.fromFiles,
    ].includes(feedback.body);

  const status = page.approval
    ? t.approval
    : pending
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
          <div className="grid justify-items-center gap-2 text-center break-keep">
            <div className="flex items-center gap-2">
              <output className="flex items-center gap-2 font-medium">
                {pending && !page.approval && <Spinner className="shrink-0" />}
                {(question || page.approval) && (
                  <MessageCircleQuestionIcon className="size-4 shrink-0" />
                )}
                {status}
              </output>
              {pending && <PlanningElapsed />}
            </div>
            {pending && !page.approval && hint && (
              <p className="text-sm text-muted-foreground">{hint}</p>
            )}
          </div>
          {retryable && (
            <Button
              className="justify-self-center"
              disabled={disabled}
              onClick={() => void retry().catch(sendFailed)}
            >
              {t.retry}
            </Button>
          )}
          {(request || source) && (
            <SelectionArea className="grid min-w-0 gap-3 rounded-3xl border bg-background p-4 text-sm">
              {request && (
                <p className="max-h-36 overflow-y-auto wrap-anywhere whitespace-pre-wrap text-muted-foreground">
                  {feedback.body}
                </p>
              )}
              {source && <PlanPreview value={source} />}
            </SelectionArea>
          )}
        </div>
      </div>
    </section>
  );
}
