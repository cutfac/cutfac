import { Option, Schema } from "effect";
import type { KeyboardEvent } from "react";

import type { Delivery } from "../api.ts";

export { cn } from "cn";

export const urlOf = Schema.decodeOption(Schema.URLFromString);

/** Only http(s) URLs may reach an `href`, so a `javascript:` or `data:` source can't sneak in. */
export const safeHttpUrl = (url: string) =>
  urlOf(url).pipe(
    Option.filter(({ protocol }) => protocol === "http:" || protocol === "https:"),
    Option.as(url),
  );

export const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

// An IME can replay Enter with the original keydown's stamp, even if that key was "Process".
let lastCompositionStamp = -Infinity;

const imeKey = (event: KeyboardEvent<HTMLElement>) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

export const composing = (event: KeyboardEvent<HTMLElement>): boolean => {
  if (imeKey(event)) {
    lastCompositionStamp = event.nativeEvent.timeStamp;

    return true;
  }

  return event.key === "Enter" && event.nativeEvent.timeStamp <= lastCompositionStamp;
};

interface TextKeys {
  readonly onEnter: () => void;
  readonly onModifiedEnter?: () => void;
  readonly onEscape?: ((event: KeyboardEvent<HTMLElement>) => void) | undefined;
}

/** A text box's keys: Enter sends and Shift+Enter starts a new line. */
export const sendOnEnter =
  ({ onEnter, onModifiedEnter, onEscape }: TextKeys) =>
  (event: KeyboardEvent<HTMLElement>) => {
    if (composing(event)) {
      // Cancel the replay's newline, never the IME's own commit.
      if (!imeKey(event) && !event.shiftKey) event.preventDefault();

      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();

      if (onModifiedEnter !== undefined && (event.metaKey || event.ctrlKey)) onModifiedEnter();
      else onEnter();
    } else if (event.key === "Escape") onEscape?.(event);
  };

export const blurOnEscape = (event: KeyboardEvent<HTMLElement>) => event.currentTarget.blur();

export const alternateDelivery = (primary: Delivery): Delivery =>
  primary === "steer" ? "queue" : "steer";

export const sendEditOnEnter = (
  primary: Delivery,
  send: (mode: Delivery) => void,
  onEscape?: TextKeys["onEscape"],
) =>
  sendOnEnter({
    onEnter: () => send(primary),
    onModifiedEnter: () => send(alternateDelivery(primary)),
    onEscape,
  });
