import { Option, Schema } from "effect";

import { isPlaybackInfo, PLAYBACK_SCHEME } from "../../../src/playback.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { FreeLimitReached } from "./errors.ts";

const params = new URLSearchParams(location.search);

const API_BASE = readApiBase();

const playbackId = params.get("playback");

const playbackBase =
  globalThis.window?.cutfacDesktop && Schema.is(Schema.String.check(Schema.isUUID(4)))(playbackId)
    ? `${PLAYBACK_SCHEME}://${playbackId}`
    : "";

function readApiBase(): string {
  const fromQuery = params.get("api");

  if (fromQuery !== null) writeStored("cutfac.api", fromQuery);

  return fromQuery ?? readStored("cutfac.api") ?? "";
}

export const apiUrl = (path: string) => `${API_BASE}${path}`;

export const playbackUrl = (src: string) =>
  playbackBase && src.startsWith("/") ? playbackBase + src : src;

export function fileUrl(rel: string, version?: number): string {
  const path = rel.split("/").map(encodeURIComponent).join("/");

  return apiUrl(version === undefined ? `/files/${path}` : `/files/${path}?v=${version}`);
}

export const q = (id: string) => `?id=${encodeURIComponent(id)}`;

const FREE_LIMIT = 402;

const Stale = Schema.Struct({
  part: Schema.Literals(["owner", "item", "planning", "history", "kept", "film", "style"]),
  current: Schema.String,
});

export class StaleRevisionError extends Schema.TaggedError<StaleRevisionError>()(
  "StaleRevisionError",
  { ...Stale.fields, message: Schema.String },
) {}

const decodeStale = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ stale: Stale })),
);

const ApiFailure = Schema.fromJsonString(Schema.Struct({ error: Schema.String }));

const decodeFailure = Schema.decodeUnknownOption(ApiFailure);

export async function failure(res: Response): Promise<Error> {
  const body = await res.text().catch(() => "");

  const message = Option.match(decodeFailure(body), {
    onSome: ({ error }) => error,
    onNone: () => `${res.status} ${res.statusText}`,
  });

  if (res.status === 409) {
    const decoded = decodeStale(body);

    if (Option.isSome(decoded)) return new StaleRevisionError({ ...decoded.value.stale, message });
  }

  return res.status === FREE_LIMIT ? new FreeLimitReached({ message }) : new Error(message);
}

export async function request<A>(
  schema: Schema.Decoder<A>,
  path: string,
  init?: RequestInit,
): Promise<A> {
  const url = apiUrl(path);
  const playback = (init?.method ?? "GET") === "GET" && isPlaybackInfo(path.split("?")[0] ?? "");
  const res = await fetch(playback ? playbackUrl(url) : url, init);

  if (!res.ok) throw await failure(res);

  return Schema.decodeUnknownPromise(schema)(await res.json(), { errors: "all" });
}

export function send<A, Body>(
  schema: Schema.Decoder<A>,
  method: "POST" | "PATCH",
  path: string,
  body: Body,
  signal?: AbortSignal,
): Promise<A> {
  return request(schema, path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal !== undefined && { signal }),
  });
}

export interface Upload {
  file: File;
  path: string;
}

export function uploadForm(
  uploads: ReadonlyArray<Upload>,
  fields: Record<string, string | undefined> = {},
) {
  const form = new FormData();

  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(name, value);
  }

  for (const { file, path } of uploads) {
    form.append("files", file);
    form.append("paths", path);
  }

  return form;
}

export const Ok = Schema.Struct({ ok: Schema.Literal(true) });
