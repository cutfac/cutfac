import { Option, Schema } from "effect";

import type { FilmRowRequest } from "../../../src/core/filmRowSchema.ts";
import { Planning } from "../../../src/core/planning.ts";
import { apiUrl, q } from "./client.ts";
import { FreeLimitReached } from "./errors.ts";

const FREE_LIMIT = 402;

const CONFLICT = 409;

const ApiFailure = Schema.fromJsonString(Schema.Struct({ error: Schema.String }));

const decodeFailure = Schema.decodeUnknownOption(ApiFailure);

export class FilmRowConflict extends Schema.TaggedError<FilmRowConflict>()("FilmRowConflict", {
  message: Schema.String,
}) {}

async function failure(res: Response): Promise<Error> {
  const body = await res.text().catch(() => "");

  const message = Option.match(decodeFailure(body), {
    onSome: ({ error }) => error,
    onNone: () => `${res.status} ${res.statusText}`,
  });

  if (res.status === FREE_LIMIT) return new FreeLimitReached({ message });

  if (res.status === CONFLICT) return new FilmRowConflict({ message });

  return new Error(message);
}

export async function deriveFilmRow(id: string, request: FilmRowRequest): Promise<Planning> {
  const res = await fetch(apiUrl(`/api/item/film-row${q(id)}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });

  if (!res.ok) throw await failure(res);

  return Schema.decodeUnknownPromise(Planning)(await res.json(), { errors: "all" });
}
