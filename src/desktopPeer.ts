import { Effect, Function, HashMap, Layer, Option, Ref, Schema } from "effect";

import { AgentProcesses } from "./core/agentProcesses.ts";
import type { RunToken } from "./core/runOwnership.ts";

const loadDarwin = Option.liftThrowable(() => {
  const { dlopen, ptr }: typeof import("bun:ffi") = require("bun:ffi");

  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    getpeereid: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" },
    proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
  } as const);

  return { lib, ptr };
});

const system = Function.memoize((host: NodeJS.Process) =>
  host.platform === "darwin" &&
  (host.arch === "arm64" || host.arch === "x64") &&
  host.versions.bun !== undefined
    ? loadDarwin()
    : Option.none(),
);

const decodeFd = Schema.decodeUnknownOption(Schema.Natural.check(Schema.isInt32()));

const isPid = Schema.is(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 0x7fffffff })));

interface LiveProcess {
  readonly pid: number;
  readonly parent: number;
  readonly birth: bigint;
  readonly id: bigint;
  readonly parentId: bigint;
  readonly version: number;
}

// Darwin's PROC_PIDT_BSDINFOWITHUNIQID returns proc_bsdinfo (136 bytes) followed by
// proc_uniqidentifierinfo (56 bytes) in one snapshot. Never interpret a different layout.
const BSD_WITH_UNIQUE_ID = 18;

const IN_EXIT = 4;

const RUNNING = 2;

const SLEEPING = 3;

const snapshot = Option.liftThrowable((pid: number): Option.Option<LiveProcess> => {
  const darwin = system(process);

  if (Option.isNone(darwin) || !isPid(pid)) return Option.none();

  const { lib, ptr } = darwin.value;
  const info = new DataView(new ArrayBuffer(192));
  const size = lib.symbols.proc_pidinfo(pid, BSD_WITH_UNIQUE_ID, 0n, ptr(info), info.byteLength);

  if (size !== info.byteLength) return Option.none();

  const status = info.getUint32(4, true);
  const uid = process.geteuid?.();

  if (
    (info.getUint32(0, true) & IN_EXIT) !== 0 ||
    (status !== RUNNING && status !== SLEEPING) ||
    info.getUint32(12, true) !== pid ||
    info.getUint32(20, true) !== uid ||
    info.getUint32(28, true) !== uid
  )
    return Option.none();

  const seconds = info.getBigUint64(120, true);
  const micros = info.getBigUint64(128, true);
  const id = info.getBigUint64(152, true);
  const parentId = info.getBigUint64(160, true);
  const version = info.getUint32(168, true);

  if (seconds === 0n || micros >= 1_000_000n || id === 0n || parentId === 0n || version === 0)
    return Option.none();

  return Option.some({
    pid,
    parent: info.getUint32(16, true),
    birth: seconds * 1_000_000n + micros,
    id,
    parentId,
    version,
  });
});

const live = (pid: number) => Option.flatten(snapshot(pid));

const SOL_LOCAL = 0;

const LOCAL_PEERPID = 2;

const LOCAL_PEERTOKEN = 6;

const connectedPeer = Option.liftThrowable((socket: Bun.Socket<unknown>): Option.Option<number> => {
  const darwin = system(process);

  // Bun exposes fd through a prototype getter, not the public Socket type.
  if (Option.isNone(darwin) || socket.readyState !== 1 || !("fd" in socket)) return Option.none();

  const descriptor = decodeFd(socket.fd);

  if (Option.isNone(descriptor)) return Option.none();

  const fd = descriptor.value;
  const { lib, ptr } = darwin.value;
  const uid = new Uint32Array(1);
  const gid = new Uint32Array(1);

  if (lib.symbols.getpeereid(fd, ptr(uid), ptr(gid)) !== 0 || uid[0] !== process.geteuid?.())
    return Option.none();

  const read = (option: number, out: Uint32Array) => {
    const length = new Uint32Array([out.byteLength]);

    return (
      lib.symbols.getsockopt(fd, SOL_LOCAL, option, ptr(out), ptr(length)) === 0 &&
      length[0] === out.byteLength
    );
  };

  const pid = new Uint32Array(1);
  const audit = new Uint32Array(8);

  if (!read(LOCAL_PEERPID, pid) || !read(LOCAL_PEERTOKEN, audit)) return Option.none();

  // The connection's audit token pins both pid and pidversion, even if the pid is reused.
  const peer = pid[0];

  if (peer === undefined || audit[5] !== peer) return Option.none();

  return Option.filter(live(peer), (current) => current.version === audit[7]).pipe(
    Option.map((current) => current.pid),
  );
});

export const peerPid = <Data>(socket: Bun.Socket<Data>): Option.Option<number> =>
  Option.flatten(connectedPeer(socket));

const sameProcess = (a: LiveProcess, b: LiveProcess) =>
  a.pid === b.pid &&
  a.id === b.id &&
  a.birth === b.birth &&
  a.parent === b.parent &&
  a.parentId === b.parentId;

const inTree = (agent: LiveProcess, child: LiveProcess, depth = 0): boolean => {
  if (child.pid === agent.pid) return sameProcess(agent, child);

  if (child.parent === process.pid || child.birth < agent.birth || depth >= 64) return false;

  const parent = live(child.parent);

  // Check the kernel's parent identity on the way up, then recheck each child on the way back.
  return (
    Option.isSome(parent) &&
    parent.value.id === child.parentId &&
    parent.value.birth <= child.birth &&
    inTree(agent, parent.value, depth + 1) &&
    Option.exists(live(child.pid), (current) => sameProcess(child, current))
  );
};

interface Attempt {
  readonly token: RunToken;
  readonly agent: Option.Option<LiveProcess>;
}

export const agentProcessesLayer: Layer.Layer<AgentProcesses> = Layer.effect(
  AgentProcesses,
  Effect.gen(function* () {
    const active = yield* Ref.make(HashMap.empty<string, Attempt>());

    const track = Effect.fn("AgentProcesses.track")(function* (token: RunToken, pid: number) {
      const agent = Option.filter(live(pid), (child) => child.parent === process.pid);
      const attempt = { token, agent };

      yield* Effect.acquireRelease(Ref.update(active, HashMap.set(token.item, attempt)), () =>
        Ref.update(active, (all) =>
          Option.exists(HashMap.get(all, token.item), (one) => one === attempt)
            ? HashMap.remove(all, token.item)
            : all,
        ),
      );
    });

    const owns = Effect.fn("AgentProcesses.owns")(function* (token: RunToken, peer: number) {
      const attempt = HashMap.get(yield* Ref.get(active), token.item);

      if (Option.isNone(attempt)) return false;
      const { token: expected, agent } = attempt.value;

      return (
        expected.request === token.request &&
        expected.run === token.run &&
        Option.isSome(agent) &&
        Option.exists(live(peer), (child) => inTree(agent.value, child))
      );
    });

    return AgentProcesses.of({ track, owns });
  }),
);
