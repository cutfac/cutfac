import { Context, type Deferred, Effect, Layer, Option, Ref } from "effect";
import type { BrowserWindow, WebFrameMain } from "electron";

import type { Delivery } from "../src/core/schema.ts";
import type {
  ControlState,
  ControlPresence,
  ControlWorkspace,
} from "../src/desktopControlProtocol.ts";
import type { Locale } from "../web/src/i18n/locale.ts";

interface BoardSnapshot {
  readonly frame: WebFrameMain;
  readonly state: ControlState;
}

interface ShowDelivery {
  readonly frame: WebFrameMain;
  readonly token: string;
  readonly delivered: Deferred.Deferred<void>;
}

export class AppState extends Context.Service<
  AppState,
  {
    readonly quitting: Ref.Ref<boolean>;
    readonly discardingWindow: Ref.Ref<boolean>;
    readonly window: Ref.Ref<Option.Option<BrowserWindow>>;
    readonly workspace: Ref.Ref<Option.Option<string>>;
    readonly origin: Ref.Ref<string>;
    readonly switching: Ref.Ref<boolean>;
    readonly snapshot: Ref.Ref<Option.Option<BoardSnapshot>>;
    readonly showDelivery: Ref.Ref<Option.Option<ShowDelivery>>;
    readonly presence: Ref.Ref<readonly ControlPresence[]>;
    readonly clearPresence: Ref.Ref<Effect.Effect<void>>;
    readonly listWorkspaces: Ref.Ref<Effect.Effect<readonly ControlWorkspace[]>>;
    readonly switchWorkspace: Ref.Ref<(root: string) => Effect.Effect<boolean>>;
    readonly locale: Ref.Ref<Locale>;
    readonly followUp: Ref.Ref<Delivery>;
    /** The dev build's data folder while its Dev Panel tries the free version, where the server counts videos. */
    readonly freeVersionData: Ref.Ref<Option.Option<string>>;
  }
>()("cutfac/desktop/AppState") {
  static readonly make = Effect.all({
    quitting: Ref.make(false),
    discardingWindow: Ref.make(false),
    window: Ref.make(Option.none<BrowserWindow>()),
    workspace: Ref.make(Option.none<string>()),
    origin: Ref.make(""),
    switching: Ref.make(false),
    snapshot: Ref.make(Option.none<BoardSnapshot>()),
    showDelivery: Ref.make(Option.none<ShowDelivery>()),
    presence: Ref.make<readonly ControlPresence[]>([]),
    clearPresence: Ref.make<Effect.Effect<void>>(Effect.void),
    listWorkspaces: Ref.make<Effect.Effect<readonly ControlWorkspace[]>>(Effect.succeed([])),
    switchWorkspace: Ref.make<(root: string) => Effect.Effect<boolean>>(() =>
      Effect.succeed(false),
    ),
    locale: Ref.make<Locale>("en"),
    followUp: Ref.make<Delivery>("steer"),
    freeVersionData: Ref.make(Option.none<string>()),
  }).pipe(Effect.map(AppState.of));

  static readonly layer = Layer.effect(AppState, AppState.make);
}
