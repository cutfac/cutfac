import { Schema } from "effect";

import { request } from "./client.ts";

const PointerFrame = Schema.Struct({ frame: Schema.String });

export async function uploadPointerFrame(frame: Blob): Promise<string> {
  const form = new FormData();
  form.set("file", frame, "frame.jpg");
  const result = await request(PointerFrame, "/api/pointer-frame", { method: "POST", body: form });

  return result.frame;
}
