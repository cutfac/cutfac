import { Option, Schema } from "effect";

import type { CutfacDesktop } from "../desktop.ts";

const Destination = Schema.NullOr(Schema.Struct({ token: Schema.String, name: Schema.String }));

type Desktop = Pick<
  CutfacDesktop,
  "chooseDownload" | "downloadFile" | "cancelDownload" | "revealDownload"
>;

export type ExportSource = { path: string } | { render: () => Promise<string | null> };

export async function deliver(
  desktop: Desktop,
  suggestion: string,
  source: ExportSource,
  start: () => void,
) {
  const destination = Schema.decodeSync(Destination)(await desktop.chooseDownload(suggestion));

  if (!destination) return Option.none();

  const { token, name } = destination;
  let copied = false;

  try {
    start();
    const file = "path" in source ? source.path : await source.render();

    if (!file) return Option.none();

    await desktop.downloadFile(file, token);
    copied = true;

    return Option.some({ name, reveal: () => desktop.revealDownload(token) });
  } finally {
    if (!copied) await desktop.cancelDownload(token);
  }
}
