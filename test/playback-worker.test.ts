import { expect, test } from "bun:test";

import { EncodedPacket } from "mediabunny";

import type { PlaybackReply } from "../web/src/lib/playback-protocol.ts";
import { Stream } from "../web/src/lib/playback-stream.ts";
import { PlaybackTransfers } from "../web/src/lib/playback-transfers.ts";
import { PacketDecoder } from "../web/src/lib/video-packet-decoder.ts";

const bytes = 3840 * 2160 * 4;

test("an undelivered UHD frame still occupies a transfer slot after recycling its source", () => {
  const transfers = new PlaybackTransfers();
  let receive: (event: MessageEvent<PlaybackReply>) => void;

  const stream = new Stream({
    postMessage(request) {
      if (request.type === "credit") transfers.release(request.ticket);
    },
    onMessage(listener) {
      receive = listener;
    },
    onError() {},
    terminate() {},
  });

  function queue(timestamp: number) {
    const ticket = transfers.reserve(bytes);
    const serial = stream.serial;
    // SAFETY: the stream inspects the timestamp and coded raster and owns close().
    const frame = { timestamp, codedWidth: 3840, codedHeight: 2160, close() {} } as VideoFrame;

    return () =>
      receive(
        new MessageEvent<PlaybackReply>("message", {
          data: { type: "frame", serial, ticket, frame },
        }),
      );
  }

  stream.open("a.mp4", 30, false, 30);
  stream.seek(0);
  queue(0)();
  const delayed = queue(33_333);
  stream.recycle();
  stream.open("b.mp4", 30, false, 30);
  stream.seek(0);
  queue(0)();
  queue(33_333)();
  expect(transfers.available(bytes)).toBeFalse();
  delayed();
  expect(transfers.available(bytes)).toBeTrue();
  queue(66_666)();
  expect(transfers.available(bytes)).toBeFalse();
  stream.ring.trim(1 / 30);
  expect(transfers.available(bytes)).toBeTrue();
  stream.dispose();
});

test("a codec accepting every chunk but withholding output cannot consume an entire UHD GOP", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "VideoDecoder");
  const submitted: number[] = [];
  const controller = new AbortController();
  let closed = false;

  class DelayedCodec extends EventTarget {
    decodeQueueSize = 0;
    configure() {}
    decode(chunk: EncodedVideoChunk) {
      submitted.push(chunk.timestamp);
    }
    close() {
      closed = true;
    }
  }

  class Packet extends EncodedPacket {
    override toEncodedVideoChunk() {
      // SAFETY: the delayed codec reads only the submitted presentation time.
      return { timestamp: this.microsecondTimestamp } as EncodedVideoChunk;
    }
  }

  Object.assign(globalThis, { VideoDecoder: DelayedCodec });

  try {
    const decoder = new PacketDecoder(
      {
        config: { codec: "avc1.42c033", codedWidth: 3840, codedHeight: 2160 },
        bytes,
        skipDisposable: true,
        rotation: 0,
        flip: false,
        displayWidth: 3840,
        displayHeight: 2160,
      },
      controller.signal,
      (frame) => frame.close(),
    );

    const send = (i: number) =>
      decoder.submit(new Packet(new Uint8Array(1), i ? "delta" : "key", i / 30, 1 / 30));

    for (let i = 0; i < 6; i++) await send(i);
    const waiting = send(6);
    controller.abort();
    await expect(waiting).rejects.toThrow();
    expect(submitted).toHaveLength(6);
    expect(closed).toBeTrue();
  } finally {
    controller.abort();

    if (previous) Object.defineProperty(globalThis, "VideoDecoder", previous);
    else Reflect.deleteProperty(globalThis, "VideoDecoder");
  }
});
