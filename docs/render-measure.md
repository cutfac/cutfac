# Local MCP render and caption-edit comparison

Use an offline Apple Silicon Mac with Blood `0.0.22` and local `ffmpeg`/`ffprobe`
with lavfi, libx264 and AAC support.

Substitute absolute paths to two **already verified** executables:

- `/abs/legacy`: compiled `680c47787e` sidecar with embedded Pretendard Bold
  (see [legacy preparation](benchmarks.md#prepare-the-legacy-oracle-locally-optional-not-ci)).
  Use MCP over stdio, not a legacy CLI `render` command.
- `/abs/candidate`: prebuilt release CLI, not the desktop app.

Use distinct binaries outside any `.app`. Do not download or bundle anything.
Never use real projects, agent settings or
credentials. Run the blocks in order in one disposable shell, starting at the
repository root with the system `TMPDIR` outside the checkout. Stop on any error.

## Build the standalone package

```sh
set -eu
umask 077
blood="$HOME/.blood/bin/blood"
legacy=/abs/legacy
candidate=/abs/candidate
scratch="$(mktemp -d "${TMPDIR:?}/render-measure.XXXXXX")"
printf 'Scratch: %s\n' "$scratch"
mkdir "$scratch/src" "$scratch/run" "$scratch/home" "$scratch/tmp" "$scratch/data"
cp tools/render-measure/*.blood "$scratch/src/"
cd "$scratch/src"
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
isolated() {
  /usr/bin/env -i PATH="$PATH" BLOOD_OFFLINE=1 HOME="$scratch/home" TMPDIR="$scratch/tmp/" \
    CUTFAC_DESKTOP_DATA="$scratch/data" "$@"
}
compiler() { isolated "$blood" --db "$scratch/db" "$@"; }
compiler -V
compiler check
compiler test
compiler lint .
compiler build --release render_measure.main -o "$scratch/render-measure"
```

## Record the host and check correctness

```sh
cd "$scratch/run"
sw_vers
uname -m
/usr/sbin/sysctl -n machdep.cpu.brand_string
command -v ffmpeg ffprobe
isolated ffmpeg -version
isolated ffprobe -version
shasum -a 256 "$legacy" "$candidate" "$scratch/render-measure"

measure() { isolated "$scratch/render-measure" "$@"; }
measure "$legacy"
measure "$legacy" "$candidate" 1
```

Usage: `/abs/render-measure /absolute/legacy [ /absolute/candidate [samples] ]`.
Legacy alone is a correctness check. With both binaries, `1` checks correctness
only; the default is `5` samples per arm. Use odd counts from `1` through `31`.

Each arm gets a fresh `TempDir` per sample; arm order alternates. The harness
initializes with `--no-connect`, seeds item `film` and creates a synthetic
360×640, 24 fps fixture: two 48-frame scenes with distinctly marked red and blue
PNG plates and a four-second 440 Hz WAV.

After MCP initialization it saves the complete v1 film, reads `compose({id})`
and `get_item`’s `revisions.film`, and requests render with
`{id, composition: <exact revision>, publish: true}`, waiting if running.
In the same workspace and session it changes only the first scene’s centered
white title from `HI` to `WAVE`, saves the complete film against its revision,
reads back the new revision and renders again.

### Media parity gates

- Require the legacy format for both exports: H.264 `yuv420p`, limited-range
  BT.709, and stereo AAC at 48 kHz. Both streams start at zero. Require 96 frames
  over exactly 4 s at 360×640, 24 fps; audio and container duration tolerance
  ±22 ms. Video/audio timestamps must stay within 2/22 µs of schedule.
- In each quarter-second per channel, require RMS ≥0.02 and ≥90% of power at
  440 Hz. RMS may differ by at most 12% between exports or arms.
- Inspect every frame on a 180×320 grid of 2×2 pixel averages. Allow ≤400 bad
  plate cells and ≤60 missing marker cells. In scene one the centered white
  mask must widen from 22–48 to 60–120 cells, gaining ≥24 cells in width and
  ≥50% in white area.
- Per frame, mean absolute RGB channel error must be ≤5, with ≤100 cells
  differing by >40 in any channel. Exclude only the first scene’s caption
  rectangle when comparing before/after. Across arms compare full corresponding
  frames and require ≥70% caption mask intersection over union.

## Measure only after both arms pass

Use at least three samples on a quiet host. Never measure during concurrent
builds, tests, encodes, downloads or other benchmarks. Discard a contended run.

```sh
measure "$legacy" "$candidate" 5
```

Diagnostics go to stderr. Results go to stdout only after all checks pass
(exit `0`). Exit `1` means **not comparable**; exit `2` means invalid usage.
Retain the failure reason. Never drop samples or report partial statistics.

Raw rows are `arm sample cold_ns revision_save_ns warm_ns edit+render_ns`.
The first three intervals measure monotonic wall nanoseconds from request
through completion response for first export, edit save and warm re-export.
`edit+render_ns` is **that sample’s revision save + warm re-export only**.
Each arm’s `median` row takes the median of each column independently, including
the per-sample sums. No ratio is emitted. Setup, startup, revision reads and
probes are excluded. The workspace is fresh, not the OS cache. Cache reuse
alone does not establish a speedup or product-wide performance.

After retaining the run record, remove only this generated scratch directory:

```sh
cd /
rm -rf -- "${scratch:?}"
```

## Initial correctness record only

macOS 27.2.1 arm64, Apple M4 Pro, Blood 0.0.22, FFmpeg/ffprobe 9.0.2.
The compiled, non-bundled `680c47787e` sidecar reported 96 encoded / 0 reused,
`mixed=true` on first export and 48 encoded / 48 reused, `mixed=false` after
the edit. Both exports had 96 frames and stereo 440 Hz audio; caption width
grew from 28 to 89 two-pixel cells. Initial `009339e` was rejected as expected
at the first `compose` save: `packages/mcp/tools.blood:413–419` at that revision
requires `item`, not `id`. No performance inference follows.
