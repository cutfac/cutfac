import { Option, Schema } from "effect";
import { useSyncExternalStore } from "react";

import { Delivery } from "../../../src/core/schema.ts";
import { desktop } from "../desktop.ts";
import { readStored, writeStored } from "./storage.ts";

const KEY = "cutfac.editor.followUp";

const decode = Schema.decodeUnknownOption(Delivery);

const read = (): Delivery =>
  Option.getOrElse(decode(desktop?.followUp() ?? readStored(KEY)), () => "steer");

let current = read();

const listeners = new Set<() => void>();

function update(mode: Delivery) {
  if (current === mode) return;
  current = mode;

  for (const listener of listeners) listener();
}

export async function setFollowUp(mode: Delivery) {
  if (desktop) await desktop.setFollowUp(mode);
  else writeStored(KEY, mode);

  update(mode);
}

if (!desktop) {
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) update(read());
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export const useFollowUp = () => useSyncExternalStore(subscribe, () => current);
