import {
  Context,
  type Crypto,
  Effect,
  type FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Semaphore,
} from "effect";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import { parseDocument } from "yaml";

import { newUuid } from "../src/core/crypto.ts";
import { type AgentName, WorkspaceConfig } from "../src/core/schema.ts";
import { decodeYaml, Workspace } from "../src/core/workspace.ts";
import { CONFIG_FILE, isWorkspaceRoot } from "../src/core/workspaceRoot.ts";
import { AppState } from "./appState.ts";
import type { PortTaken } from "./ports.ts";
import { loadPort, savePort, type Settings, type SettingsNotSaved } from "./settings.ts";
import { Install, startSidecar, type ServerEnv, type Sidecar, SidecarFailed } from "./sidecar.ts";

interface ActiveServer extends Sidecar {
  readonly playbackId: string;
}

interface Served {
  readonly workspace: string;
  readonly sidecar: ActiveServer;
}

export class WorkspaceServer extends Context.Service<
  WorkspaceServer,
  {
    /** An explicit setup choice can change the workspace's default. Ordinary opens omit it. */
    serve(
      workspace: string,
      agent?: AgentName,
    ): Effect.Effect<Option.Option<ActiveServer>, SidecarFailed | PortTaken | SettingsNotSaved>;
    readonly active: Effect.Effect<Option.Option<ActiveServer>>;
    readonly stop: Effect.Effect<void>;
    readonly kill: Effect.Effect<void>;
    readonly crashes: Queue.Dequeue<string>;
  }
>()("cutfac/desktop/WorkspaceServer") {
  static readonly layer = Layer.effect(
    WorkspaceServer,
    Effect.suspend(() => make),
  );
}

const changeAgent = Effect.fn("WorkspaceServer.changeAgent")(
  function* (root: string, agent: AgentName) {
    if (!(yield* isWorkspaceRoot(root))) return false;

    const path = yield* Path.Path;
    const ws = Context.get(yield* Layer.build(Workspace.layer(root)), Workspace);

    if (ws.root !== path.resolve(root)) {
      return yield* new SidecarFailed({ message: `No ${CONFIG_FILE} in ${root}` });
    }

    yield* ws.regularFile(CONFIG_FILE);

    if (ws.config.agent.default === agent) return false;

    const text = yield* ws.readText(CONFIG_FILE);

    const updated = yield* Effect.try({
      try: () => {
        const document = parseDocument(text);
        document.setIn(["agent", "default"], agent);

        return document.toString();
      },
      catch: (cause) =>
        new SidecarFailed({ message: `Could not update ${CONFIG_FILE}: ${String(cause)}` }),
    });

    yield* decodeYaml(CONFIG_FILE, updated, WorkspaceConfig);
    yield* ws.writeText(CONFIG_FILE, updated);

    return true;
  },
  Effect.scoped,
  Effect.mapError((error) => new SidecarFailed({ message: error.message })),
);

const make = Effect.gen(function* () {
  const { devPort } = yield* Install;
  const { quitting, freeVersionData } = yield* AppState;

  const services = yield* Effect.context<
    | ChildProcessSpawner.ChildProcessSpawner
    | HttpClient.HttpClient
    | FileSystem.FileSystem
    | Path.Path
    | Crypto.Crypto
    | Install
    | ServerEnv
    | Settings
  >();

  const lock = yield* Semaphore.make(1);
  const current = yield* Ref.make(Option.none<Served>());
  const crashes = yield* Queue.unbounded<string>();

  const stopCurrent = Effect.flatMap(
    Ref.getAndSet(current, Option.none()),
    Option.match({ onNone: () => Effect.void, onSome: ({ sidecar }) => sidecar.stop }),
  );

  yield* Effect.addFinalizer(() => stopCurrent);

  const start = Effect.fnUntraced(function* (workspace: string, agent: AgentName | undefined) {
    const server = yield* startSidecar({
      workspace,
      agent,
      env: Option.match(yield* Ref.get(freeVersionData), {
        onNone: () => ({}),
        onSome: (data) => ({ CUTFAC_DESKTOP_DATA: data }),
      }),
      port: Option.isSome(devPort) ? { fixed: devPort.value } : { last: yield* loadPort },
      watch: Option.isSome(devPort),
      onCrash: (message) =>
        Effect.andThen(Ref.set(current, Option.none()), Queue.offer(crashes, message)),
    });

    if (yield* Ref.get(quitting)) {
      yield* server.stop;

      return Option.none<ActiveServer>();
    }

    const sidecar = { ...server, playbackId: yield* newUuid };
    yield* Ref.set(current, Option.some({ workspace, sidecar }));

    if (Option.isNone(devPort)) yield* savePort(sidecar.port);

    return Option.some(sidecar);
  });

  const serve = (workspace: string, agent?: AgentName) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const changed = agent !== undefined && (yield* changeAgent(workspace, agent));
        const served = yield* Ref.get(current);

        if (!changed && Option.isSome(served) && served.value.workspace === workspace) {
          return Option.some(served.value.sidecar);
        }

        yield* stopCurrent;

        return yield* start(workspace, agent);
      }).pipe(Effect.provideContext(services)),
    );

  const kill = Effect.flatMap(
    Ref.get(current),
    Option.match({ onNone: () => Effect.void, onSome: ({ sidecar }) => sidecar.kill }),
  );

  const active = Effect.map(
    Ref.get(current),
    Option.map(({ sidecar }) => sidecar),
  );

  return WorkspaceServer.of({
    serve,
    active,
    stop: lock.withPermits(1)(stopCurrent),
    kill,
    crashes,
  });
});
