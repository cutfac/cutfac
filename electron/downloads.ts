import {
  type Cause,
  Context,
  Effect,
  Exit,
  type FileSystem,
  Layer,
  Option,
  Path,
  Ref,
} from "effect";

import { newUuid } from "../src/core/crypto.ts";
import { AppState } from "./appState.ts";
import { failed, inspect, publish, saveError } from "./downloadPublication.ts";
import { MESSAGES } from "./messages.ts";
import { inWorkspace } from "./workspacePath.ts";

interface Host {
  readonly downloads: () => string;
  readonly choose: (
    defaultPath: string,
  ) => Effect.Effect<Option.Option<string>, Cause.UnknownError>;
  readonly reveal: (path: string) => void;
}

const maxPending = 16;

interface Request {
  readonly token: string;
  readonly sender: number;
  readonly root: string;
}

interface Destination extends Request {
  readonly path: string;
}

type Grant =
  | (Request & { readonly phase: "choosing" })
  | (Destination & { readonly phase: "checking" | "copying" })
  | (Destination & {
      readonly phase: "ready";
      readonly previous: Option.Option<FileSystem.File.Info>;
    });

interface Session {
  readonly active: readonly Grant[];
  readonly draining: readonly Destination[];
  readonly saved: readonly Destination[];
}

const make = (host: Host) =>
  Effect.gen(function* () {
    const app = yield* AppState;
    const path = yield* Path.Path;
    const session = yield* Ref.make<Session>({ active: [], draining: [], saved: [] });

    // Writers lose their grants now, but keep their paths reserved until cleanup finishes.
    const revoke = Ref.update(session, (state) => ({
      active: [],
      draining: [
        ...state.draining,
        ...state.active.flatMap((item) => (item.phase === "copying" ? [item] : [])),
      ],
      saved: [],
    }));

    const messages = Effect.map(Ref.get(app.locale), (locale) => MESSAGES[locale]);

    const workspace = Effect.gen(function* () {
      if (yield* Ref.get(app.switching)) return Option.none<string>();

      return yield* Ref.get(app.workspace);
    });

    const release = (token: string) =>
      Ref.update(session, (state) => ({
        ...state,
        active: state.active.filter((item) => item.token !== token),
        draining: state.draining.filter((item) => item.token !== token),
      }));

    const choose = Effect.fn("Downloads.choose")(function* (sender: number, name: string) {
      const text = yield* messages;
      const root = yield* workspace;

      if (Option.isNone(root)) return yield* failed(text.chooseSaveLocation);

      const token = yield* newUuid;
      const request = { token, sender, root: root.value };

      const admitted = yield* Ref.modify(session, (state): [boolean, Session] => {
        if (state.active.length >= maxPending) return [false, state];

        return [true, { ...state, active: [...state.active, { ...request, phase: "choosing" }] }];
      });

      if (!admitted) return yield* failed(text.saveLimit);

      return yield* Effect.gen(function* () {
        const suggested = path.basename(name);

        const choice = yield* host
          .choose(path.join(host.downloads(), suggested === ".." ? "" : suggested))
          .pipe(Effect.mapError(() => failed(text.saveFailed)));

        if (Option.isNone(choice) || !Option.contains(yield* workspace, request.root)) return null;

        const destination = { ...request, path: path.normalize(choice.value) };

        const reservation = yield* Ref.modify(
          session,
          (state): ["revoked" | "busy" | "ok", Session] => {
            if (!state.active.some((item) => item.token === token)) return ["revoked", state];

            if (
              state.draining.some((item) => item.path === destination.path) ||
              state.active.some(
                (item) => item.phase !== "choosing" && item.path === destination.path,
              )
            )
              return ["busy", state];

            const active = state.active.map((item): Grant =>
              item.token === token ? { ...destination, phase: "checking" } : item,
            );

            return ["ok", { ...state, active }];
          },
        );

        if (reservation === "revoked") return null;

        if (reservation === "busy") return yield* failed(text.saveInProgress);

        const previous = yield* inspect(destination.path).pipe(Effect.mapError(saveError(text)));

        return yield* Ref.modify(session, (state) => {
          if (!state.active.some((item) => item.token === token)) return [null, state];

          const active = state.active.map((item): Grant =>
            item.token === token ? { ...destination, phase: "ready", previous } : item,
          );

          return [
            { token, name: path.basename(destination.path) },
            { ...state, active },
          ];
        });
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) && exit.value !== null ? Effect.void : release(token),
        ),
      );
    });

    const copy = Effect.fn("Downloads.copy")(function* (
      sender: number,
      token: string,
      source: string,
    ) {
      const text = yield* messages;
      const root = yield* workspace;

      const claim = yield* Ref.modify(session, (state) => {
        const grant = state.active.find((item) => item.token === token && item.sender === sender);

        if (grant?.phase !== "ready" || !Option.contains(root, grant.root))
          return [Option.none(), state];

        const active = state.active.map((item): Grant =>
          item === grant ? { ...grant, phase: "copying" } : item,
        );

        return [Option.some(grant), { ...state, active }];
      });

      if (Option.isNone(claim)) return yield* failed(text.chooseSaveLocation);

      const destination = claim.value;

      const checkGrant = Effect.gen(function* () {
        const current = yield* Ref.get(session);

        if (
          !current.active.some((item) => item.token === token) ||
          !Option.contains(yield* workspace, destination.root)
        )
          return yield* failed(text.chooseSaveLocation);
      });

      yield* Effect.gen(function* () {
        const file = yield* inWorkspace(root, source);
        yield* publish(file, destination.path, destination.previous, checkGrant, text);
        yield* Ref.update(session, (state) =>
          state.active.some((item) => item.token === token)
            ? { ...state, saved: [...state.saved.slice(-63), destination] }
            : state,
        );
      }).pipe(
        Effect.catchTag("PlatformError", (error) => Effect.fail(saveError(text)(error))),
        Effect.ensuring(release(token)),
      );
    });

    const cancel = (sender: number, token: string) =>
      Ref.update(session, (state) => ({
        ...state,
        active: state.active.filter(
          (item) => item.sender !== sender || item.token !== token || item.phase !== "ready",
        ),
      }));

    const reveal = Effect.fn("Downloads.reveal")(function* (sender: number, token: string) {
      const target = (yield* Ref.get(session)).saved.find(
        (item) => item.sender === sender && item.token === token,
      );

      if (!target || !Option.contains(yield* workspace, target.root))
        return yield* failed((yield* messages).chooseSaveLocation);

      host.reveal(target.path);
    });

    return { choose, copy, reveal, cancel, revoke };
  });

export class Downloads extends Context.Service<
  Downloads,
  Effect.Success<ReturnType<typeof make>>
>()("cutfac/desktop/Downloads") {
  static readonly layer = (host: Host) => Layer.effect(Downloads, make(host));
}
