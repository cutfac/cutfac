import { AdoptionPreview, type AdoptionPreviewRequest } from "../../../src/core/adoptionSchema.ts";
import { q, send } from "./client.ts";

export function previewAdoption(
  id: string,
  request: AdoptionPreviewRequest,
): Promise<AdoptionPreview> {
  return send(AdoptionPreview, "POST", `/api/item/adopt/preview${q(id)}`, request);
}
