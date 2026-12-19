import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { LiveComposition as LiveFilm } from "../src/core/composition.ts";
import { ItemDoc } from "../src/core/schema.ts";
import { failure, labeled } from "./edit-request-timing-args.ts";

export const ItemDetail = Schema.Struct({
  id: Schema.String,
  running: Schema.optional(Schema.Boolean),
  doc: ItemDoc,
});

export const EditReceipt = Schema.Struct({
  feedbackId: Schema.String,
  sent: Schema.String,
  item: ItemDetail,
  warnings: Schema.optional(Schema.Array(Schema.String)),
});

export const ItemSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  hasComposition: Schema.optional(Schema.Boolean),
});

const requestJson = Effect.fnUntraced(function* <A>(
  request: HttpClientRequest.HttpClientRequest,
  schema: Schema.Decoder<A>,
  label: string,
) {
  const response = yield* HttpClient.execute(request).pipe(Effect.mapError(labeled(label)));
  const text = yield* response.text.pipe(Effect.mapError(labeled(label)));
  const decode = Schema.decodeEffect(Schema.fromJsonString(schema));

  if (response.status < 200 || response.status >= 300)
    return yield* failure(`${label}: HTTP ${response.status}: ${text}`);

  return yield* decode(text).pipe(Effect.mapError(labeled(label)));
});

export const getJson = <A>(schema: Schema.Decoder<A>, url: string, label: string) =>
  requestJson(HttpClientRequest.get(url), schema, label);

export const postJson = <A>(
  schema: Schema.Decoder<A>,
  url: string,
  body: Schema.Json,
  label: string,
) =>
  requestJson(
    HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
    schema,
    label,
  );

export const getItem = (baseUrl: string, itemId: string) =>
  getJson(ItemDetail, `${baseUrl}/api/item?id=${encodeURIComponent(itemId)}`, "GET /api/item");

export const fetchLive = Effect.fnUntraced(function* (baseUrl: string, itemId: string) {
  const label = "GET /api/item/composition";
  const live = yield* getJson(
    Schema.NullOr(LiveFilm),
    `${baseUrl}/api/item/composition?id=${encodeURIComponent(itemId)}`,
    label,
  );

  if (live === null) return yield* failure(`${label}: item ${itemId} has no live composition`);

  return live;
});
