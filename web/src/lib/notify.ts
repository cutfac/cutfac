import { toast } from "sonner";

import { FreeLimitReached } from "../api/errors.ts";
import { currentLocale, messages } from "../i18n/index.ts";
import { StaleWrite, StoreUncertain } from "./item-store.ts";
import { pricingUrl } from "./license.ts";

export const STALE_WRITE_TOAST = { id: "stale-write" };

/** What went wrong, as the message to show. */
export const errorText = (cause: unknown) => {
  if (cause instanceof FreeLimitReached) return messages().plan.limitReached;

  if (cause instanceof StaleWrite) return messages().item.staleWrite;

  if (cause instanceof StoreUncertain) return messages().item.uncertain;

  return cause instanceof Error ? cause.message : String(cause);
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
