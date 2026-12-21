import type { IfMatch } from "../../../src/core/itemRevision.ts";
import { StyleCheckView, type StyleFrameChoice } from "../../../src/core/styleCheckSchema.ts";
import { q, request, send } from "./client.ts";

export function getStyleCheck(id: string, production: string): Promise<StyleCheckView> {
  return request(
    StyleCheckView,
    `/api/item/style-check${q(id)}&production=${encodeURIComponent(production)}`,
  );
}

export function chooseStyleFrame(
  id: string,
  choice: StyleFrameChoice,
  ifMatch?: IfMatch,
): Promise<StyleCheckView> {
  return send(StyleCheckView, "POST", `/api/item/style-check/frame${q(id)}`, {
    ...choice,
    ifMatch,
  });
}
