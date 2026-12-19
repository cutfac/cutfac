import { Effect, Option, Ref, Schema } from "effect";
import {
  app,
  BrowserWindow,
  Notification,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";

import type { Locale } from "../web/src/i18n/locale.ts";
import { askingChanges, askingKey, type Asking } from "./asking.ts";
import { ATTENTION_CHANNEL } from "./ipc.ts";
import { listen } from "./ipcHandlers.ts";
import { MESSAGES } from "./messages.ts";
import { busyWork } from "./quitQuestion.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Attention = Schema.Struct({
  waiting: Count,
  busy: Count,
  asking: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      about: Schema.Literals(["approval", "question"]),
    }),
  ),
});

export interface AttentionHost {
  isFromApp: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean;
  bringToFront: () => void;
  workspace: () => Option.Option<string>;
  openItem: (workspace: string, id: string) => void;
  locale: () => Locale;
}

// What each notification is about, and the workspace that showed it. A notification nothing holds on
// to is collected, and a click on it goes nowhere.
const shown = Ref.makeUnsafe<
  ReadonlyMap<Notification, { readonly key: string; readonly workspace: string }>
>(new Map());

const asking = Ref.makeUnsafe<ReadonlySet<string>>(new Set());

const forget = (notice: Notification) =>
  Ref.update(shown, (all) => new Map([...all].filter(([one]) => one !== notice)));

/** Closes every notification up and drops what was asking, for when the workspace or page changes. */
export const closeNotifications = Effect.fn("attention.closeNotifications")(function* () {
  const notices = [...(yield* Ref.get(shown)).keys()];

  yield* Ref.set(shown, new Map());
  yield* Ref.set(asking, new Set());

  for (const notice of notices) notice.close();
});

/**
 * Keeps the Dock's badge on how many videos wait for the user, and puts up a notification when an
 * agent starts asking for an OK or an answer while the app is in the background, since it can't go
 * on until they answer.
 */
export function handleAttention(host: AttentionHost): void {
  const notify = (ask: Asking) =>
    Effect.gen(function* () {
      const workspace = host.workspace();

      if (Option.isNone(workspace)) return;

      const root = workspace.value;
      const runSync = Effect.runSyncWith(yield* Effect.context<never>());
      const messages = MESSAGES[host.locale()];

      const notice = new Notification({
        title: ask.about === "approval" ? messages.asking : messages.question,
        body: ask.title,
      });

      yield* Ref.update(
        shown,
        (all) => new Map([...all, [notice, { key: askingKey(ask), workspace: root }]]),
      );

      notice.on("close", () => runSync(forget(notice)));
      notice.on("click", () => {
        runSync(forget(notice));

        if (!Option.contains(host.workspace(), root)) return;

        host.bringToFront();
        host.openItem(root, ask.id);
      });
      notice.show();
    });

  const update = (attention: typeof Attention.Type) =>
    Effect.gen(function* () {
      app.setBadgeCount(attention.waiting);
      yield* Ref.set(busyWork, attention.busy);

      const away = BrowserWindow.getFocusedWindow() === null && Notification.isSupported();
      const changes = askingChanges(yield* Ref.get(asking), attention.asking, away);

      yield* Effect.forEach(changes.notify, notify, { discard: true });

      for (const [notice, { key }] of yield* Ref.get(shown)) {
        if (!changes.now.has(key)) notice.close();
      }

      yield* Ref.set(asking, changes.now);
    });

  listen(ATTENTION_CHANNEL, host.isFromApp, { schema: Attention, what: "attention" }, update);
}
