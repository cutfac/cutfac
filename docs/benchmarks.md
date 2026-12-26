# Benchmarks, acceptance, and quality gates

This runbook covers native Blood `0.0.22` checks and an optional local comparison against
the legacy sidecar compiled from commit `680c47787ed57fc64f94bff4f6a4395063ac31b3`
(`cutfac v1.0.2`). It makes no current product-wide parity, benchmark-result, or
timing/memory/speedup claim.

- Local HTTP/MCP checks use loopback only and fresh temp state; they make no
  external/provider calls and never use user projects or provider credentials.
- `cutfac bench` is an in-memory native diagnostic only; never use it for cross-product
  or legacy-vs-native claims.

## Prerequisites and isolation

Run from the repository root on macOS 15+ (Apple Silicon) with `/usr/sbin/lsof`,
`/bin/realpath`, `/bin/ps`, and `/usr/bin/time`. Native workspace tests require all
23 sample assets: `samples/samples.json`, both `copy.{en,ko}.json` and
`preview.{en,ko}.mp4` in each of `samples/{bold,calm,playful}/`, and `samples/fonts/`
including licenses. Build the CLI at `target/cutfac` so it can find these files.

Acceptance and comparison create isolated dummy `HOME`, `TMPDIR`, and
`CUTFAC_DESKTOP_DATA` directories for child processes and use `--no-connect`.
Always use a dummy profile for new tests. Never use or copy user projects or run
the bundled `.app`.

## CI quality gates (native only)

Use Xcode 26+ selected for `actool` (`.icon`), `/usr/bin/python3` (build tool), `/usr/bin/curl`,
Blood `0.0.22`, and `ffmpeg`/`ffprobe` supporting `libx264`, `libx265`, AAC, `setts`, and
a strict 10-bit `yuv420p10le` libx264 encode. Desktop is mandatory and links only
macOS system libraries. The [package check](desktop.md#packaging-and-verification)
is required, dev-only, and never launches the app.

CI uses private dummy home, temp, desktop and XDG paths outside the checkout.
Tests must use private paths, never a live profile or inherited credentials.
Reproduce in one disposable Bash shell at the repo root with system `TMPDIR`
outside the checkout. Copy the current files directly, including untracked
packages, tools and assets; a Git archive can omit them. Use only reviewed,
regular source files, never `.env*`, `reference-repos`, or caches. Run no gates
in the working copy. Keep the shell for the optional local steps.

```sh
set -eu
umask 077
cd -P .
blood="$(/bin/realpath "$(type -P blood)")"
gate="$(mktemp -d "${TMPDIR:?}/cutfac-gates.XXXXXX")"
gate="$(cd -P "$gate" && pwd)"
case "$gate/" in "$PWD/"*) exit 1 ;; esac
printf 'Gate scratch: %s\n' "$gate"
mkdir "$gate"/{work,render,home,tmp,data,config,cache,share,state,run}
packages=(packages/{core,mcp,server,ui,desktop,cli})
if [ -d packages/objc ]; then packages+=(packages/objc); fi
for pkg in "${packages[@]}"; do
  mkdir -p "$gate/work/$pkg"
  cp "$pkg"/*.blood "$gate/work/$pkg/"
done
/usr/bin/rsync -rR --exclude='.env*' --exclude='.DS_Store' workspace.blood package.lock \
  LICENSE samples build/{icon.icon,icon-dev-badge.svg,cutfac.entitlements} \
  tools/desktop/*.sh tools/acceptance/*.blood "$gate/work/"
cp tools/render-measure/*.blood "$gate/render/"
extra_path=
isolated() {
  /usr/bin/env -i PATH="${extra_path}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    HOME="$gate/home" TMPDIR="$gate/tmp/" CUTFAC_DESKTOP_DATA="$gate/data" \
    XDG_CONFIG_HOME="$gate/config" XDG_CACHE_HOME="$gate/cache" XDG_DATA_HOME="$gate/share" \
    XDG_STATE_HOME="$gate/state" XDG_RUNTIME_DIR="$gate/run" "$@"
}
native() ( cd -P "$gate/work"; isolated "$blood" "$@" )
(
  cd -P "$gate/work"
  native pkg fetch
  native check
  native test
  native lint "${packages[@]}"
  mkdir -p target
  native build cutfac.main -o ./target/cutfac
  isolated tools/desktop/package-check.sh --binary "$PWD/target/cutfac"
  for check in process lifecycle events media; do
    native run "tools/acceptance/$check.blood" -- "$PWD/target/cutfac"
  done
)
candidate="$(/bin/realpath "$gate/work/target/cutfac")"
printf 'Native candidate: %s\n' "$candidate"
(
  cd -P "$gate/render"
  compiler() { isolated BLOOD_OFFLINE=1 "$blood" --db "$gate/render-db" "$@"; }
  compiler check
  compiler test
  compiler lint .
  compiler build --release render_measure.main -o "$gate/render-measure"
)
```

The [standalone render tool](render-measure.md) builds independently, not as a
workspace dependency. CI never runs it, comparisons, oracle preparation, Bun or
the legacy sidecar. Retain `$gate` through any local rechecks.

All commands must exit `0`. Missing `ffmpeg`/`ffprobe` or
required codecs is a failure, never a skip. Acceptance guards original contracts:
`process.blood` protects static v1 film, planning, nested items, and revision guards;
`lifecycle.blood` protects queue, region, takes, pick, and history on restart;
`events.blood` asserts live later change while health stays responsive and SIGTERM;
`media.blood` tests rendered content. A failing check means an unresolved integration
gap, NOT app support.

## Prepare the legacy oracle locally (optional, not CI)

Local prerequisites: macOS arm64; Bun `1.3.13` with prepopulated
`${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}`; `git`, `tar`, `codesign`, `shasum`,
`stat`. The sanitized install uses only a dead localhost registry, so a cache miss fails.
Verified on macOS arm64: 320 files, matching lock digest, build, signature, `cutfac v1.0.2`.

```sh
set -eu
[ "$(uname -s)/$(uname -m)" = "Darwin/arm64" ]
for cmd in git tar bun ffmpeg ffprobe codesign shasum stat; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "missing prerequisite: $cmd" >&2; exit 1; }
done

BUN_BIN="$(command -v bun)"
BUN_DIR="$(dirname "$BUN_BIN")"
BUN_CACHE="${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}"
[ -d "$BUN_CACHE" ] || { echo "prepopulated Bun cache missing: $BUN_CACHE" >&2; exit 1; }

REPO="$PWD"
[ -f "$REPO/workspace.blood" ] || { echo "run from the repository root" >&2; exit 1; }
mkdir -p "$gate/work/tools/benchmarks"
cp tools/benchmarks/compare.blood "$gate/work/tools/benchmarks/"
extra_path="$BUN_DIR:"

TMP_BASE="${TMPDIR:?}"
TMP_BASE="${TMP_BASE%/}"
D="$(mktemp -d "${TMP_BASE}/cutfac oracle.XXXXXX")"
mkdir -p "$D/oracle" "$D/profile" "$D/tmp"

git -C "$REPO" archive 680c47787ed57fc64f94bff4f6a4395063ac31b3 -- \
  package.json bun.lock bunfig.toml tsconfig.json src \
  skills/cutfac/SKILL.md samples/fonts/Pretendard-Bold.otf | tar -x -C "$D/oracle"
[ "$(find "$D/oracle" -type f | wc -l | tr -d ' ')" = "320" ]
[ "$(shasum -a 256 "$D/oracle/bun.lock" | awk '{print $1}')" = \
  "49a3a56ef334758077063037e4cd53a4a07824d6a86880036ce497d9603b5fef" ]

(
  cd "$D/oracle"
  bun_version="$(env -i HOME="$D/profile" TMPDIR="$D/tmp/" \
    PATH="$BUN_DIR:/usr/bin:/bin:/usr/sbin:/sbin" DO_NOT_TRACK=1 \
    BUN_INSTALL_CACHE_DIR="$BUN_CACHE" bun --version)"
  [ "$bun_version" = "1.3.13" ] || { echo "Bun 1.3.13 required" >&2; exit 1; }
  env -i HOME="$D/profile" TMPDIR="$D/tmp/" PATH="$BUN_DIR:/usr/bin:/bin:/usr/sbin:/sbin" \
    DO_NOT_TRACK=1 BUN_INSTALL_CACHE_DIR="$BUN_CACHE" \
    bun install --production --ignore-scripts --frozen-lockfile --prefer-offline \
      --registry=http://127.0.0.1:1 --backend=copyfile
  env -i HOME="$D/profile" TMPDIR="$D/tmp/" PATH="$BUN_DIR:/usr/bin:/bin:/usr/sbin:/sbin" \
    DO_NOT_TRACK=1 BUN_INSTALL_CACHE_DIR="$BUN_CACHE" bun run build:sidecar
  codesign --verify --strict dist/sidecar/cutfac
  oracle_version="$(env -i HOME="$D/profile" TMPDIR="$D/tmp/" PATH="$BUN_DIR:/usr/bin:/bin:/usr/sbin:/sbin" \
    DO_NOT_TRACK=1 BUN_INSTALL_CACHE_DIR="$BUN_CACHE" \
    ./dist/sidecar/cutfac --version)" || exit 1
  [ "$oracle_version" = "cutfac v1.0.2" ]
)

for exe in "$candidate" "$D/oracle/dist/sidecar/cutfac"; do
  [ -x "$exe" ] || { echo "executable missing: $exe" >&2; exit 1; }
  sha_line="$(shasum -a 256 "$exe")" || { echo "shasum failed: $exe" >&2; exit 1; }
  digest="${sha_line%% *}"
  case "$digest" in
    ''|*[!0-9a-f]*) echo "invalid SHA-256 for $exe" >&2; exit 1 ;;
  esac
  bytes="$(stat -f %z "$exe")" || { echo "stat failed: $exe" >&2; exit 1; }
  case "$bytes" in
    ''|*[!0-9]*) echo "invalid byte count for $exe" >&2; exit 1 ;;
  esac
  printf '%s\t%s\t%s\n' "$digest" "$bytes" "$exe"
done > "$D/executables.sha256.txt"
cat "$D/executables.sha256.txt"
printf 'scratch directory: %s\n' "$D"
```

`$D/oracle` is the extracted tree, `$D/profile` is the sanitized HOME used by Bun (not
empty after the build), and `$D/tmp` is its temp directory. The native executable stays
at `$candidate` in the prepared workspace, outside the oracle tree. The manifest
records each executable's actual SHA-256 and bytes. Retain `$D` and `$gate` on failure;
after all rechecks and comparisons succeed, remove only those generated directories.

## Recheck the prepared oracle

```sh
native run tools/acceptance/process.blood -- "$D/oracle/dist/sidecar/cutfac" --oracle
native run tools/acceptance/lifecycle.blood -- "$D/oracle/dist/sidecar/cutfac"
native run tools/acceptance/events.blood -- "$D/oracle/dist/sidecar/cutfac"
```

Only `process.blood` takes `--oracle`. Keep `media.blood` native-only because the
legacy sidecar has no `render` verb. Stop on any recheck or comparison mismatch;
preserve the failure and report no benchmark numbers.

## Optional local comparison

Run only outside CI on a quiet macOS arm64 host, with no concurrent builds, tests, encodes,
downloads, or benchmarks. With prepared `$D`, `1` is wiring/smoke only; `21` measure wall-clock median/p95:

```sh
native run --release tools/benchmarks/compare.blood -- "$candidate" "$D/oracle" 1
native run --release tools/benchmarks/compare.blood -- "$candidate" "$D/oracle" 21
```

Methodology and reporting:

- Each subprocess gets a fresh, equivalent 50-item workspace: distinct IDs/titles, varied
  statuses/formats, one open feedback per item. Every arm captures `--help` stdout through a
  private file in its run directory instead of a pipe, so small pipe buffers cannot truncate it.
- Validate the normalized full JSON contract of every successful response, not raw bytes.
  Read each REST body and complete MCP stdio sequence; cover independent `--help`, the
  50-item REST `/api/items` list, and MCP `list_items`.
- `1` is a semantic smoke check with no ratios or statistics. For `21`, warm up once per
  arm, then run 21 measured rounds with rotated arm order. Wall times come from separate
  direct process runs, not `/usr/bin/time` wrappers; report monotonic median and
  nearest-rank p95.
- Any nonzero exit/status, incomplete response, semantic mismatch, or runtime failure
  invalidates the result and suppresses all ratios, except intentional documented shutdown
  statuses and legacy MCP EOF status. Preserve the case and reason; never drop cases,
  retry until they pass, or report one-sided speedups.
- Memory: macOS `/usr/bin/time -l` max RSS applies only to the help and MCP runs, from
  separate wrapper runs. If available, report a live server RSS snapshot taken after the
  validated list separately; do not treat it as a peak or report memory-consumption ratios.
- Report the Bun source arm separately as reference only, with no ratio; keep source
  checks separate from binary timing and memory. Never compare performance under
  contention; discard or invalidate such a run.
- Legacy MCP exits `130` at stdin EOF after valid responses; record that documented EOF
  status separately and accept it only after complete expected responses validate. Never
  normalize exit statuses or hide truncated, missing, or invalid data.
