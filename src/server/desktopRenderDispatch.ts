import { type Crypto, Effect, type FileSystem, Option, type Path } from "effect";

import { AgentProcesses } from "../core/agentProcesses.ts";
import { RunRegistry } from "../core/agentRun.ts";
import { Conflict, InvalidRequest } from "../core/errors.ts";
import { planFilm } from "../core/filmRender.ts";
import { itemOnDisk, lockName } from "../core/itemOnDisk.ts";
import { ownerOf } from "../core/itemRevision.ts";
import { getItem, isItemId } from "../core/items.ts";
import { Renders } from "../core/render.ts";
import { runIsLive, type RunToken } from "../core/runOwnership.ts";
import type { Workspace } from "../core/workspace.ts";
import { requireTrust } from "../core/workspaceTrust.ts";
import type { DesktopHandler } from "../desktopRender.ts";
import { workOn } from "../plan.ts";
import { ServerShutdown } from "./sse.ts";

const refused = () =>
  new Conflict({
    message:
      "This render is not authorized for the current run. Use that run’s own Cutfac MCP connection. If you’re rendering from a terminal, wait for the active board run to end.",
  });

// Also runs under the composition lock. Never wait on the registry's exclusive turn here.
const authorize = Effect.fn("desktopRender.authorize")(function* (
  peer: number,
  id: string,
  owner: RunToken | undefined,
  connected: Effect.Effect<boolean>,
) {
  if (owner !== undefined && (owner.item !== id || owner.request === "" || owner.run === ""))
    return yield* refused();

  if (!isItemId(id) || !Option.contains(yield* itemOnDisk(id), id)) return yield* refused();

  const runs = yield* RunRegistry;

  for (const key of yield* runs.activeKeys) {
    if (key !== id && (yield* lockName(key)) === id) return yield* refused();
  }

  const item = yield* getItem(id);
  const request = item.doc.feedback.find((entry) => entry.id === owner?.request);

  for (const entry of item.doc.feedback) {
    if (entry === request) continue;

    if (entry.id === owner?.request || (yield* runIsLive(entry.run))) return yield* refused();
  }

  if (owner === undefined) {
    if (!(yield* connected) || (yield* runs.isRunning(id))) return yield* refused();

    return ownerOf(item);
  }

  const run = request?.run;

  if (
    run === undefined ||
    run.id !== owner.run ||
    run.host !== process.pid ||
    run.owned !== true ||
    run.status !== "running" ||
    run.finishedAt !== undefined ||
    run.interrupted === true ||
    request?.waiting !== undefined
  )
    return yield* refused();

  yield* requireTrust(run.agent);
  const processes = yield* AgentProcesses;

  if (!(yield* connected) || !(yield* processes.owns(owner, peer))) return yield* refused();
  const active = yield* runs.active(id);

  if (Option.isNone(active) || active.value.ending === true) return yield* refused();
  const { input } = active.value;

  if (
    input.itemId !== id ||
    input.feedbackId !== owner.request ||
    input.agent !== run.agent ||
    input.model !== run.model ||
    input.effort !== run.effort
  )
    return yield* refused();

  return ownerOf(item);
});

export const desktopRenderHandler = Effect.gen(function* () {
  const context = yield* Effect.context<
    Workspace | Crypto.Crypto | Path.Path | FileSystem.FileSystem | RunRegistry | AgentProcesses
  >();

  const renders = yield* Renders;
  const shutdown = yield* ServerShutdown;
  const stopped = Effect.andThen(shutdown.signal, Effect.fail(refused()));

  const handle: DesktopHandler = Effect.fn("desktopRender.handle")(
    function* (...[peer, request, progress, connected]: Parameters<DesktopHandler>) {
      const id = request.kind === "probe" ? request.id : request.intent.id;

      const access = authorize(peer, id, request.owner, connected).pipe(
        Effect.provideContext(context),
        Effect.raceFirst(stopped),
      );

      const incarnation = yield* access;

      if (request.kind === "probe") return { kind: "ready" } as const;
      const { gpu, plan } = yield* planFilm(request.intent);

      if (!gpu)
        return yield* new InvalidRequest({ message: "Only GPU films need desktop rendering." });

      const guard = access.pipe(
        Effect.mapError(refused),
        Effect.filterOrFail((current) => current === incarnation, refused),
        Effect.asVoid,
      );

      yield* guard;
      yield* workOn(id);

      const state = yield* renders.runFilm(
        { item: id, composition: plan, label: request.intent.label },
        guard,
        progress,
      );

      return { kind: "result", state } as const;
    },
    Effect.provideContext(context),
    Effect.raceFirst(stopped),
  );

  return handle;
});
