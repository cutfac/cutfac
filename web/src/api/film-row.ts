import { Schema } from "effect";

import type { FilmRowRequest } from "../../../src/core/filmRowSchema.ts";
import type { IfMatch } from "../../../src/core/itemRevision.ts";
import { apiUrl, failure, q, StaleRevisionError } from "./client.ts";
import { PlanningResult } from "./items.ts";

export class FilmRowConflict extends Schema.TaggedError<FilmRowConflict>()("FilmRowConflict", {
  message: Schema.String,
}) {}

export async function deriveFilmRow(
  id: string,
  request: FilmRowRequest & { ifMatch: IfMatch },
  signal?: AbortSignal,
): Promise<PlanningResult> {
  const res = await fetch(apiUrl(`/api/item/film-row${q(id)}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
    ...(signal && { signal }),
  });

  if (!res.ok) {
    const error = await failure(res);

    if (res.status === 409 && (!(error instanceof StaleRevisionError) || error.part === "film"))
      throw new FilmRowConflict({ message: error.message });
    throw error;
  }

  return Schema.decodeUnknownPromise(PlanningResult)(await res.json(), { errors: "all" });
}
