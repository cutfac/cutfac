import { Option, Schema } from "effect";
import { toast } from "sonner";

import { DraftValue, PlanVersion, type Planning } from "../../../../src/core/planning.ts";
import { canvasOf } from "../../../../src/core/planningCanvas.ts";
import { Concept, Shot } from "../../../../src/core/storyboard.ts";
import type { EditInput, ItemDetail } from "../../api.ts";
import { messages } from "../../i18n/index.ts";
import { STALE_WRITE_TOAST } from "../../lib/notify.ts";
import { bookOf } from "../../lib/planning-lane.ts";
import { followShots } from "../../lib/storyboard.ts";
import { rowPlan } from "./canvas-data.ts";
import { sameContent } from "./canvas-history.ts";

export function selectionChanged() {
  toast.error(messages().creative.selectionChanged, STALE_WRITE_TOAST);
}

const sameShot = Schema.toEquivalence(Shot);

const samePlan = Schema.toEquivalence(Concept);

const sameValue = Schema.toEquivalence(DraftValue);

const sameVersion = Schema.toEquivalence(PlanVersion);

function sameRow(before: Planning, after: Planning, key: string) {
  const a = rowPlan(before, key);
  const b = rowPlan(after, key);

  return a && b && samePlan(a, b);
}

function sameBase(before: Planning, after: Planning, key: string) {
  const a = before.versions.find((entry) => entry.id === key);
  const b = after.versions.find((entry) => entry.id === key);

  if (!a || !b || !sameVersion(a, b)) return false;
  const old = before.drafts.find((draft) => draft.base === key);
  const fresh = after.drafts.find((draft) => draft.base === key);

  return old && fresh ? sameValue(old.value, fresh.value) : old === fresh;
}

/** A retry may follow the same shots to new positions, but must never shrink the selection. */
export function planningSelection(
  input: EditInput,
  seen: ItemDetail,
  fresh: ItemDetail,
): EditInput | undefined {
  if (seen.revisions.planning === fresh.revisions.planning) return input;
  const before = bookOf(seen);
  const after = bookOf(fresh);
  const { canvas, creative, storyboard } = input;

  if (canvas || creative?.row) {
    const from = canvasOf(before).items;
    const to = canvasOf(after).items;
    const whole = canvas?.selected.length === 0;

    if (whole && from.length !== to.length) return;
    const ids = new Set(whole ? from.map((entry) => entry.id) : canvas?.selected);

    if (creative?.row) ids.add(creative.row);

    for (const id of ids) {
      const a = from.find((entry) => entry.id === id);
      const b = to.find((entry) => entry.id === id);

      if (!a || !b || !sameContent(a, b)) return;

      if (a.kind === "row" && !sameRow(before, after, a.version)) return;
    }
  }

  if (creative?.base && !sameBase(before, after, creative.base)) return;

  if (!storyboard?.base) return input;
  const plan = rowPlan(after, storyboard.base);

  if (!plan) return;
  const selected = followShots(plan.shots, storyboard);

  if (Option.isNone(selected)) return;
  const shots = selected.value.selected.map((n) => plan.shots[n - 1]);

  for (const n of storyboard.selected) {
    const old = storyboard.plan.shots[n - 1];

    if (!old || !shots.some((shot) => shot && sameShot(old, shot))) return;
  }

  return { ...input, storyboard: { ...storyboard, ...selected.value, plan } };
}
