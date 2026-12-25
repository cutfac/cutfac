import { Context, Deferred, Effect, Layer, Stdio, Stream } from "effect";

/** RPC drains active calls on EOF. The session's renders must end before that drain. */
export class RenderStdio extends Context.Service<
  RenderStdio,
  { readonly closed: Deferred.Deferred<void> }
>()("cutfac/mcp/RenderStdio") {
  static readonly layer = Layer.effectContext(
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      const closed = yield* Deferred.make<void>();
      const stdin = stdio.stdin.pipe(Stream.ensuring(Deferred.succeed(closed, undefined)));

      return Context.make(RenderStdio, { closed }).pipe(
        Context.add(Stdio.Stdio, Stdio.make({ ...stdio, stdin })),
      );
    }),
  );
}
