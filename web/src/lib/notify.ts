import { toast } from "sonner";

import { FreeLimitReached } from "../api/errors.ts";
import { currentLocale, messages, type Messages } from "../i18n/index.ts";
import { StaleWrite, StoreUncertain } from "./item-store.ts";
import { pricingUrl } from "./license.ts";

export const STALE_WRITE_TOAST = { id: "stale-write" };

const SERVER_MESSAGES = new Map<string, (t: Messages) => string>([
  [
    "The plan changed elsewhere. Open the latest version or save your edits separately.",
    (t) => t.creative.planChanged,
  ],
  ["The plan is being saved. Try again.", (t) => t.creative.planSaving],
  ["The plan changed since it was read. Read it again and retry.", (t) => t.creative.planStale],
  [
    "Cannot read planning.json. Your plan has not been overwritten.",
    (t) => t.creative.planUnreadable,
  ],
  ["That item changed on the board.", (t) => t.canvasChange.changedOnBoard],
  ["That storyboard version is not available.", (t) => t.creative.storyboardVersion],
  [
    "Storyboard image changed. Restore the approved image or make a new style frame.",
    (t) => t.creative.storyboardImage,
  ],
  ["Another process kept this item busy for 10 s. Try again.", (t) => t.creative.itemBusy],
  [
    "Another process took over while saving. Check the latest version before continuing.",
    (t) => t.creative.saveTakenOver,
  ],
]);

/** What went wrong, as the message to show. */
export const errorText = (cause: unknown) => {
  if (cause instanceof FreeLimitReached) return messages().plan.limitReached;

  if (cause instanceof StaleWrite) return messages().item.staleWrite;

  if (cause instanceof StoreUncertain) return messages().item.uncertain;

  const raw = cause instanceof Error ? cause.message : String(cause);
  const known = SERVER_MESSAGES.get(raw);

  return known ? known(messages()) : raw;
};

/** Show why a request, upload or delete did not go through, with a way on past the free limit. */
export const sendFailed = (cause: unknown) => {
  if (
    cause instanceof StaleWrite ||
    (cause instanceof Error && cause.cause instanceof StaleWrite)
  ) {
    toast.error(errorText(cause), STALE_WRITE_TOAST);

    return;
  }

  if (!(cause instanceof FreeLimitReached)) {
    toast.error(errorText(cause));

    return;
  }

  toast.error(errorText(cause), {
    action: {
      label: messages().plan.upgrade,
      onClick: () => window.open(pricingUrl(currentLocale()), "_blank", "noopener"),
    },
  });
};
