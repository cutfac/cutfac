import { Option, Schema } from "effect";

import { ItemPointer } from "../../../src/core/schema.ts";
import { ITEM_POINTER_MIME, pointerOf } from "./item-pointer.ts";

const payload = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    session: Schema.NonEmptyString,
    pointer: ItemPointer,
  }),
);

const decode = Schema.decodeOption(payload);

const encode = Schema.encodeSync(payload);

export function writePointerDrag(transfer: DataTransfer, session: string, pointer: ItemPointer) {
  // An anchor starts with its URL and text already on the drag.
  transfer.clearData();
  transfer.effectAllowed = "copy";
  transfer.setData(
    ITEM_POINTER_MIME,
    encode({ version: 1, session, pointer: pointerOf(pointer.item) }),
  );
}

export function carriesPointer(transfer: DataTransfer): boolean {
  return transfer.types.includes(ITEM_POINTER_MIME);
}

export function readPointerDrag(
  transfer: DataTransfer,
  session: string,
): Option.Option<ItemPointer> {
  const decoded = decode(transfer.getData(ITEM_POINTER_MIME));

  return Option.isSome(decoded) && decoded.value.session === session
    ? Option.some(decoded.value.pointer)
    : Option.none();
}
