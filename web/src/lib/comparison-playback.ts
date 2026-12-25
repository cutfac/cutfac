import { frameAt, type Shot } from "../../../src/core/composition.ts";
import { ComparisonNative } from "./comparison-native.ts";
import type { Clip, LiveFilm } from "./composition-clip.ts";
import { ExactPlayback, sharedPicture } from "./playback-exact.ts";
import { exactTarget } from "./playback-frames.ts";
import type { Player } from "./player.ts";
import { stepClock } from "./playerClock.ts";
import { comparisonAudible, prefersDecoder } from "./side-by-side.ts";

interface Position {
  player: Player;
  doc: LiveFilm;
  shot: Shot;
  url: string;
  target: number;
  clock: number;
  origin: number;
}

// Animation-frame callbacks run one pane at a time. Compare both targets at the later refresh,
// not with a pane's last reported frame, which may even be on the other side of a loop.
function matches(a: Position, b: Position) {
  if (a.url !== b.url) return false;
  const left = a.origin + a.clock * 1000;
  const right = b.origin + b.clock * 1000;

  if (Math.abs(left - right) < 0.001) return a.target === b.target;

  const earlier = left < right ? a : b;
  const later = left < right ? b : a;
  const { player, origin, clock, shot, doc } = earlier;

  const step = stepClock({
    now: Math.max(left, right),
    origin,
    time: clock,
    duration: player.getState().duration,
    loop: player.loop,
    period: 0,
    audio: undefined,
  });

  const { fps } = doc.film;
  const index = frameAt(fps, step.kind === "loop" ? step.loopStart : step.time);
  const track = shot.scene.video;

  return (
    !!track &&
    index >= shot.from &&
    index < shot.until &&
    exactTarget(fps, track, index - shot.from) === later.target
  );
}

class Group {
  readonly members = new Set<ComparisonPlayback>();
  readonly decoder = new ExactPlayback("comparison", true);
  readonly native = new ComparisonNative();
  feeding = false;
  displaced = false;
  started = false;
  mismatch = false;

  constructor(
    readonly players: readonly Player[],
    public position: Position,
  ) {}

  get owner() {
    return this.members.values().next().value;
  }

  get active() {
    return this.decoder.decoding || this.feeding || this.displaced;
  }

  admit(position: Position, frame: number) {
    const moved = this.position.target !== position.target;

    if (this.position.url !== position.url) {
      this.started = false;
      this.mismatch = false;
    }

    this.position = position;
    this.displaced = false;
    const { player, doc, shot } = position;
    const active = this.decoder.shot(doc, shot, frame, doc.film.fps);
    const preferred = prefersDecoder(player);

    if (!this.decoder.limited || (!preferred && !(moved && this.mismatch))) return active;

    // A cut or sustained native misses can reveal the need for exact playback.
    // Keep that preference through loops and handoffs; don't trade two equally hard sources.
    for (const other of groups) {
      if (
        other.players !== this.players ||
        !other.decoder.decoding ||
        prefersDecoder(other.position.player) ||
        other.mismatch ||
        (!preferred && (!other.started || other.position.url === position.url))
      )
        continue;
      other.decoder.idle();
      other.displaced = true;

      return this.decoder.shot(doc, shot, frame, doc.film.fps);
    }

    return undefined;
  }
}

const groups = new Set<Group>();

// Warm muted embedded audio after the exact streams start. Native followers only need their
// own element while heard, since the group already has a running picture feed.
function deferVideo(group: Group, position: Position, clip: Clip) {
  const { player, shot, url } = position;
  const { video, clipAudio } = shot.scene;
  const element = clip.element;
  const embedded = !clipAudio && video?.volume !== 0;

  if (embedded && !player.getState().muted) return false;

  if (embedded && !group.feeding) {
    if (!element.paused) return false;
    let waiting = false;

    for (const other of groups) {
      if (other.players === group.players && !other.started && other.active) {
        waiting = true;
        break;
      }
    }

    if (!waiting) return false;
  }

  if (clip.url && (clip.url !== url || !element.readyState)) clip.release();
  else if (!element.paused) element.pause();

  return true;
}

/** The first member drives the shared stream. Changing the speaker never changes ownership. */
export class ComparisonPlayback {
  #group: Group | undefined;

  #join(players: readonly Player[], position: Position) {
    const previous = this.#group;

    if (previous?.players === players && matches(previous.position, position)) return previous;

    let group: Group | undefined;

    for (const candidate of groups) {
      if (candidate.players === players && matches(candidate.position, position)) {
        group = candidate;
        break;
      }
    }

    if (!group && previous?.players === players && previous.owner === this) return previous;
    this.leave();
    group ??= new Group(players, position);
    groups.add(group);
    group.members.add(this);
    this.#group = group;

    return group;
  }

  sync(
    player: Player,
    doc: LiveFilm,
    shot: Shot,
    frame: number,
    { url, time: target, clock }: { url: string; time: number; clock: number },
    local: number,
    feed: Clip,
  ) {
    const link = player.comparison;

    if (!link || !comparisonAudible(link.players)) {
      this.leave();

      return undefined;
    }

    const position = { player, doc, shot, url, target, clock, origin: link.origin };

    const group = this.#join(link.players, position);
    const { decoder, native } = group;
    const drives = group.owner === this;
    let decoded: VideoFrame | undefined;

    if (drives) {
      const active = group.admit(position, frame);
      decoded = decoder.sync(active, undefined).frame;

      if (!decoder.limited) native.clear();
      group.feeding = decoder.limited && native.sync(feed, doc, shot, local, target, url);
      group.mismatch ||=
        native.mismatch ||
        (!!decoded && Math.abs(decoded.timestamp - Math.round(target * 1_000_000)) > 1);
    }

    const picture = decoded ?? sharedPicture(url, target);
    const captured = group.feeding ? native.at(target) : undefined;
    const feeding = drives && group.feeding;
    const hold = group.active;
    group.started ||= !!picture || !!captured;
    const managed = feeding || (hold && deferVideo(group, position, feed));

    return { frame: picture, captured, hold, feed: feeding, managed };
  }

  retry() {
    const group = this.#group;

    if (!group || group.decoder.decoding || group.feeding) return;
    group.decoder.retry();
    group.native.clear();
  }

  leave() {
    const group = this.#group;

    if (!group) return;
    this.#group = undefined;

    if (group.owner === this && group.feeding && group.members.size > 1) {
      group.native.clear();
      group.feeding = false;
      group.displaced = true;
    }

    group.members.delete(this);

    if (group.members.size) return;
    groups.delete(group);
    group.decoder.dispose();
    group.native.clear();
  }
}
