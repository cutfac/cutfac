import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { InvalidRequest } from "../core/errors.ts";
import { getItem } from "../core/items.ts";
import { Workspace } from "../core/workspace.ts";
import { readControl, showControl } from "../desktopControl.ts";
import { type ControlError, ControlState } from "../desktopControlProtocol.ts";
import { McpSession } from "./session.ts";
import { Id, tool, toolRunner } from "./tool.ts";

const GetAppState = tool("get_app_state", {
  description:
    "Read the matching Cutfac desktop workspace, open item tabs and focused item, including its playhead (seconds or null) and selection (time range, cuts or canvas items, or null).",
  success: ControlState,
  readonly: true,
});

const Show = tool("show", {
  description:
    "Bring Cutfac to the front. Pass an existing item id to open or focus it, and optionally time in seconds to seek. The result confirms delivery, not playback.",
  parameters: Schema.Struct({
    id: Schema.optionalKey(Id),
    time: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  success: ControlState,
});

export const AppToolkit = Toolkit.make(GetAppState, Show);

const unavailable = (error: ControlError) => new InvalidRequest({ message: error.message });

export const appHandlers = AppToolkit.toLayer(
  Effect.gen(function* () {
    const { root } = yield* Workspace;
    const session = yield* McpSession;
    const run = yield* toolRunner;

    const state = Effect.flatMap(session.clientMeta, (meta) => readControl(false, meta)).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(session.observe),
    );

    return AppToolkit.of({
      get_app_state: () => run.app(state),
      show: (input) =>
        run.app(
          Effect.gen(function* () {
            yield* state;

            if (input.time !== undefined && input.id === undefined) {
              return yield* new InvalidRequest({
                message: "To seek, pass an item id with time in seconds.",
              });
            }

            if (input.id !== undefined) yield* getItem(input.id);

            const shown = yield* showControl({ ...input, root }, yield* session.clientMeta).pipe(
              Effect.mapError(unavailable),
            );

            return yield* session.observe(shown);
          }),
        ),
    });
  }),
);
