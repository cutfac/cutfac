import {
  Clock,
  Context,
  type Crypto,
  Effect,
  Exit,
  type FileSystem,
  HashMap,
  Layer,
  Option,
  type Path,
  Ref,
  Schema,
} from "effect";

import { COMPOSITION_COMMAND } from "../core/composition.ts";
import type { ExportPlan } from "../core/compositionExport.ts";
import { liveComposition, withFilmLock } from "../core/compositionStore.ts";
import { Conflict, type CutfacError, InvalidRequest } from "../core/errors.ts";
import { FilmIntent, planFilm } from "../core/filmRender.ts";
import { ownerOf } from "../core/itemRevision.ts";
import { getItem } from "../core/items.ts";
import { readRender, Renders, type RenderState } from "../core/render.ts";
import { SceneSpecs } from "../core/sceneSchema.ts";
import { Workspace } from "../core/workspace.ts";
import { type FreeLimitReached, workOn } from "../plan.ts";
import type { RenderCall } from "./render.ts";
import { DesktopRenders } from "./renderDesktop.ts";
import { changedJob, LocalRenders, RenderSession, sameJob } from "./renderSession.ts";
import { guardRun, guardWrite, type McpRun } from "./runGuard.ts";

const CommandIntent = Schema.Struct({
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  scenes: Schema.optional(SceneSpecs),
});

type CommandIntent = typeof CommandIntent.Type;

interface Job {
  readonly film?: FilmIntent | undefined;
  readonly plan?: ExportPlan | undefined;
  readonly command?: CommandIntent | undefined;
  readonly desktop: boolean;
  readonly wait: Effect.Effect<RenderState, CutfacError | FreeLimitReached>;
  readonly cancel: Effect.Effect<void>;
  /** Whether the render behind this job has ended, so another request may take its place. */
  readonly settled: Effect.Effect<boolean>;
  readonly verify: (state: RenderState) => Effect.Effect<void, CutfacError>;
}

const sameFilm = Schema.toEquivalence(FilmIntent);

const sameCommand = Schema.toEquivalence(CommandIntent);

const asks = (job: Job, film: FilmIntent | undefined, command: CommandIntent | undefined) =>
  film === undefined
    ? command !== undefined && job.command !== undefined && sameCommand(command, job.command)
    : job.film !== undefined && sameFilm(film, job.film);

const validate = Effect.fn("mcp.render.validate")(function* (
  id: string,
  plan: ExportPlan,
  state: RenderState,
  desktop: boolean,
) {
  const ws = yield* Workspace;
  const item = yield* getItem(id);
  const live = yield* liveComposition(item);

  if (
    state.item !== id ||
    state.command !== COMPOSITION_COMMAND ||
    state.revision !== plan.revision ||
    state.output !== plan.output ||
    (plan.owner !== undefined && plan.owner !== ownerOf(item)) ||
    Option.isNone(live) ||
    live.value.revision !== plan.revision ||
    (plan.range === undefined && (!live.value.published || live.value.film.output !== plan.output))
  )
    return yield* changedJob();

  const file = `${item.dir}/${plan.output}`;

  if (state.digest === undefined) {
    if (desktop) return yield* changedJob();
    yield* ws.regularFile(file);
  } else if (!Option.contains(yield* Effect.option(ws.digest(file)), state.digest))
    return yield* changedJob();

  if (desktop) {
    const saved = yield* readRender(id);

    if (
      state.jobId === undefined ||
      state.code !== 0 ||
      Option.isNone(saved) ||
      !sameJob(saved.value, state) ||
      saved.value.status !== "done" ||
      saved.value.code !== state.code ||
      saved.value.digest !== state.digest
    )
      return yield* changedJob();
  }

  return plan.range === undefined ? Option.some({ item, film: live.value.film }) : Option.none();
});

const make = Effect.gen(function* () {
  const ws = yield* Workspace;
  const session = yield* RenderSession;
  const desktop = yield* DesktopRenders;
  const local = yield* LocalRenders;
  const jobs = yield* Ref.make(HashMap.empty<string, Job>());

  const services = yield* Effect.context<
    Workspace | Crypto.Crypto | Path.Path | FileSystem.FileSystem | McpRun
  >();

  const admit = Effect.fn("mcp.render.admit")(function* (call: RenderCall) {
    const { id, command, cwd, output, scenes, label, composition, range, focus, publish } = call;

    if (
      composition !== undefined &&
      (command !== undefined || scenes !== undefined || cwd !== undefined || output !== undefined)
    )
      return yield* new InvalidRequest({
        message:
          "A composition render uses its own output and renderer. Omit command, scenes, cwd and output.",
      });

    if (
      composition === undefined &&
      (range !== undefined || focus !== undefined || publish !== undefined)
    )
      return yield* new InvalidRequest({
        message: "Pass a composition revision with range, focus or publish.",
      });

    const film =
      composition === undefined
        ? undefined
        : { id, revision: composition, range, focus, label, publish };

    const shell = command === undefined ? undefined : { command, cwd, output, label, scenes };

    const current = HashMap.get(yield* Ref.get(jobs), id);

    if (film === undefined && shell === undefined) {
      if (cwd !== undefined || output !== undefined || scenes !== undefined || label !== undefined)
        return yield* new InvalidRequest({
          message: "To wait for a render, pass only the item id.",
        });

      if (Option.isSome(current)) return current.value;

      return yield* new InvalidRequest({
        message:
          "This session has no pending render for that item. Call compose for the current revision or pass a render command to start one.",
      });
    }

    if (Option.isSome(current)) {
      if (asks(current.value, film, shell)) return current.value;

      if (!(yield* current.value.settled))
        return yield* new Conflict({
          message: "A different render is pending. Wait with id alone.",
        });
    }

    const planned = film === undefined ? undefined : yield* Effect.interruptible(planFilm(film));
    const plan = planned?.plan;
    const gpu = planned?.gpu === true;

    const authorize = Effect.gen(function* () {
      if (gpu) yield* session.check(id);
      yield* workOn(id);
      yield* guardWrite(id, undefined);

      return yield* session.check(id);
    });

    const host = yield* Effect.interruptible(authorize);

    if (gpu && film !== undefined && plan !== undefined) {
      const handle = yield* desktop.start(film, plan.output);

      return {
        desktop: true,
        film,
        plan,
        ...handle,
        verify: (state) => Effect.asVoid(session.check(id, state.owner)),
      } satisfies Job;
    }

    const handle = yield* local.start(
      {
        item: id,
        command: command ?? COMPOSITION_COMMAND,
        cwd,
        output,
        label,
        scenes,
        composition: plan,
      },
      host,
    );

    return {
      desktop: false,
      film,
      plan,
      command: shell,
      ...handle,
      verify: () => handle.verify,
    } satisfies Job;
  });

  const render = Effect.fn("mcp.render")(function* (call: RenderCall) {
    const { id } = call;
    const key = `mcp:render:${id}`;

    const acquire = ws.exclusive(
      key,
      admit(call).pipe(Effect.tap((job) => Ref.update(jobs, HashMap.set(id, job)))),
    );

    return yield* Effect.acquireUseRelease(
      acquire,
      Effect.fnUntraced(function* (job: Job) {
        const state = yield* job.wait;

        const publication =
          state.status === "done" && job.plan !== undefined
            ? yield* withFilmLock({ id }, validate(id, job.plan, state, job.desktop))
            : Option.none();

        yield* guardRun();
        yield* job.verify(state);

        return { state, publication, desktop: job.desktop, now: yield* Clock.currentTimeMillis };
      }),
      (job, exit) => {
        if (Exit.isSuccess(exit) && exit.value.state.status === "running") return Effect.void;

        const forget = Ref.update(jobs, (all) =>
          Option.exists(HashMap.get(all, id), (pending) => pending === job)
            ? HashMap.remove(all, id)
            : all,
        );

        return ws.exclusive(
          key,
          Exit.isFailure(exit) ? Effect.andThen(job.cancel, forget) : forget,
        );
      },
    );
  }, Effect.provideContext(services));

  return { render, probe: desktop.probe };
});

export class McpRenders extends Context.Service<McpRenders, Effect.Success<typeof make>>()(
  "cutfac/mcp/McpRenders",
) {
  static readonly layer = Layer.effect(McpRenders, make).pipe(
    Layer.provide([DesktopRenders.layer, LocalRenders.layer]),
    Layer.provide([Renders.layer, RenderSession.layer]),
  );
}

export type RenderReport = Effect.Success<ReturnType<McpRenders["Service"]["render"]>>;
