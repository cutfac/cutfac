import { Option, Schema } from "effect";

import { onItemEvent, q, send } from "./api.ts";
import { RenderState } from "./lib/render.ts";

const NullableRender = Schema.NullOr(RenderState);

const decodeRender = Schema.decodeUnknownOption(Schema.fromJsonString(NullableRender));

/** The item's latest render as it goes, `undefined` until it has one. */
export function onItemRender(id: string, listener: (render: RenderState | undefined) => void) {
  return onItemEvent(id, (event) => {
    if (event.type !== "render") return;

    const render = decodeRender(event.data);

    if (Option.isSome(render)) listener(render.value ?? undefined);
  });
}

/** Ask the agent's server to stop the item's render. */
export const stopRender = (id: string) =>
  send(NullableRender, "POST", `/api/item/render/stop${q(id)}`, {});
