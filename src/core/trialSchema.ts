import { Schema } from "effect";

import { carriesSecret } from "./links.ts";

const post = Schema.String.check(
  Schema.isMaxLength(600),
  Schema.makeFilter((text: string) => text.trim().length > 0),
);

export const Access = Schema.String.check(Schema.isPattern(/^[a-f0-9]{48}$/));

export const ProductUrl = Schema.String.check(
  Schema.isMaxLength(500),
  Schema.makeFilter((text: string) => {
    const url = URL.parse(text);

    return (
      url?.protocol === "https:" &&
      url.hostname.includes(".") &&
      !carriesSecret(text) &&
      url.search === "" &&
      url.hash === "" &&
      !/\s/.test(text)
    );
  }),
);

export const styles = ["전후 비교", "3초 퀴즈", "도구 추천"] as const;

export const Order = Schema.Struct({
  product: ProductUrl,
  audience: Schema.String.check(Schema.isMaxLength(120)),
  notes: Schema.String.check(Schema.isMaxLength(600)),
  style: Schema.Literals(styles),
  channel: Schema.Literals(["Instagram", "TikTok", "YouTube Shorts"]),
});

export type Order = typeof Order.Type;

export const Revision = Schema.Struct({ round: Schema.Int, message: post });

export const Asset = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_-]{1,80}\.(?:mp4|jpg|png|webp)$/),
);

export const Delivery = Schema.Struct({
  files: Schema.Array(Asset).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  caption: Schema.NonEmptyString.check(Schema.isMaxLength(5000)),
});

export const Ticket = Schema.Struct({
  order: Order,
  created: Schema.String,
  changes: Schema.Array(Schema.Struct({ ...Revision.fields, created: Schema.String })),
});

export const Status = Schema.Struct({
  ...Ticket.fields,
  deliveries: Schema.Array(Delivery),
});

export type Status = typeof Status.Type;
