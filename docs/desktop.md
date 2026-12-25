# Desktop app

Cutfac Desktop is a native macOS app: `Cutfac Dev.app` or `Cutfac.app` runs the
native Blood binary `Contents/MacOS/cutfac` directly. There is no Electron, Bun,
JavaScript, Swift, ObjC or C runtime wrapper, no bundled dynamic library or
framework, and no legacy Electron release tooling.

## Startup and workspace

- Launching the app bundle from Finder (no arguments or `-psn_*`) starts the
  desktop flow, never CLI help or a CWD-inferred workspace. A bare unbundled
  `cutfac` still prints help.
- `cutfac studio` with no explicit workspace starts the desktop flow. With a
  saved profile workspace it reopens that workspace; with none it shows setup
  before opening a workspace. **Skip** opens the prepared workspace if one is
  available, otherwise the default workspace.
- `cutfac studio --workspace DIR` retains the existing direct workspace entry.
- `cutfac studio --user-data-dir ABS` (or `--user-data-dir=ABS`) uses an absolute
  profile directory for isolated development/QA only and cannot be combined with
  `--workspace`. With no override, the profile lives in the account's
  `~/Library/Application Support/Cutfac Dev` or `.../Cutfac`.
- The profile stores workspace/library choice, language, setup step and answers,
  draft brief fields, follow-up mode, auto-correct, port, page and editor state.
  Setup and language changes are saved as they happen; switching workspaces
  reopens the selected existing workspace or creates one through setup. On a
  successful switch the UI replaces its workspace and stops old runs.
- Library switching is available through the desktop package APIs
  (`list_workspaces`, `switch_workspace`, `create_workspace`, setup preparation
  and finish, editor state load/save). These APIs and the desktop package as a
  whole are not a claim that every control in the studio window is already
  wired to them.

## Language and dictation

- Language follows macOS: a Korean preferred language selects Korean, everything
  else selects English. The saved profile language (`en`/`ko`) persists across
  launches.
- Dictation uses native Speech framework recognition. Currently it requires
  both microphone and speech-recognition access on every macOS version, and the
  on-device recognition language assets must already be installed on the Mac.
  Native recognition is the legacy path on macOS 26+, not a replacement for
  Apple's newer dictation APIs; there is no Swift helper and no asset downloader
  in the app.
- Dictation requires an explicit action. The profile can store an auto-correct
  preference, but automatic agent correction and Undo are not wired up.
- Packaging and the app carry both required usage descriptions:
  microphone ("Record your spoken request and turn it into editable text on
  this Mac.") and speech recognition ("Use on-device speech recognition to type
  your request."). They are mandatory in every bundle, dev included.

## Plan, license, updates, logs and sharing

- `cutfac.desktop` contains APIs for plans, licenses, updates, logging, sharing
  and feedback. An API or saved preference does not mean the studio schedules
  that work. Do not expect automatic license refresh, a background updater,
  automatic telemetry or a complete feedback UI in this build.
- The signed `Info.plist` carries `CutfacRelease` (boolean, `false` in dev),
  `CutfacReleasedAt` (integer Unix epoch milliseconds, `0` in dev) and, when
  configured, `CutfacReportingKey` (optional string, release only). Metadata
  alone cannot activate a release: the signed bundle must also match the
  official identity and configured Developer ID team pin in
  `packages/desktop/host.blood`. The pin is intentionally unset for development.

## Packaging and verification

```sh
tools/desktop/package-app.sh                 # dist/Cutfac Dev.app (ad-hoc dev build)
tools/desktop/package-app.sh --binary FILE   # package an isolated arm64 Mach-O binary
tools/desktop/verify-app.sh "dist/Cutfac Dev.app"
tools/desktop/package-check.sh --binary ./target/cutfac
```

- Default output is `dist/Cutfac Dev.app`, id `com.cutfac.app.dev`,
  `CutfacRelease=false`, `CutfacReleasedAt=0`, no reporting key, ad-hoc signed
  (`codesign --sign -`), version read from `packages/cli/package.blood`, and
  minimum macOS version read from the binary's Mach-O `minos`. Output inside the
  repository is allowed only under `dist/`; root, `/Applications`, system paths,
  home, repository root/ancestors, `..`, and symlinks at the output directory or
  any ancestor are refused before writing (only macOS's own `/tmp`/`/var`
  aliases are resolved safely). Use an owned, non-shared output directory.
  Publication requires an exclusive lock and an atomic macOS rename. A rebuild
  accepts only an owned, verified bundle of the same kind and preserves it in
  `.cutfac-backup.*/` under the output directory. Inspect and remove previous
  builds manually. On failure, staging files may remain for inspection.
- Packaging uses the Xcode command-line tools, including `/usr/bin/python3`
  for build-time file checks and atomic publication. No interpreter ships in
  the app. `--db` accepts only a direct, non-symlink child of `target/`.
- `Contents/Resources/samples/` contains the 23 assets pinned in
  `packages/core/sample_catalog.blood`: `samples.json`, English and Korean
  copy and preview videos for bold, calm and playful, and fonts with their OFL
  licenses. Only regular, single-link files are copied. Staging compares bytes
  with the checkout; verification checks the exact file set, sizes and SHA-256
  hashes against the catalog, independently of the signature.
- Default builds run Blood with `LIBRARY_PATH` unset: a fresh non-frozen
  `blood check cutfac.main --db target/db-dpack` syncs the current sources, then
  `blood build cutfac.main --frozen --db target/db-dpack` builds the isolated
  output. No local library path is required. Packaging links only macOS system
  libraries; the verifier rejects any non-system dependency, bundled dylib or
  framework, or `LC_RPATH`.
- `--release` is reserved for official distribution builds and refuses to make
  a release while the compile-time `RELEASE_TEAM_ID` pin in
  `packages/desktop/host.blood` is unconfigured or invalid. It cannot use
  `--binary` (release binaries must be compiled from the pinned source),
  requires a `Developer ID Application` identity whose 10-character Team ID
  matches that pin, a canonical X.Y.Z version (1–10 digits per component), and
  optional `--released-at MS`; `--reporting-key-stdin` reads an optional
  reporting key from one stdin line only, after all release prerequisites pass
  (never argv or environment). Ad-hoc, `Apple Development`, non-SemVer,
  mismatched-team, unconfigured-pin and argv-key attempts are refused. The
  verifier requires the Apple trust anchor, Developer ID Application certificate
  chain, official bundle ID and pinned team. Do not
  perform distribution signing, notarization, upload or key handling during
  packaging work; only ad-hoc dev bundles are created locally.
- Icons are compiled from `build/icon.icon` with `actool` (`icon.icns` and
  `Assets.car`). Input icon paths are rejected if any component or asset is a
  symlink. Dev builds stage a temporary copy, add the original
  `build/icon-dev-badge.svg` as `Assets/dev.svg` and prepend the front `dev`
  badge layer in the staged manifest; source icon assets are never modified.
  Release builds compile the icon without the badge. The verifier checks both
  icon outputs and the project license; `package-check.sh` compares a dev icon
  against a production-icon control and confirms source icon checksums stay
  unchanged.
- Security caveat: the license code uses system `Security.framework` Ed25519
  `SecKey`. The SDK's `Security.tbd` advertises Ed25519 constants that are not
  declared in public headers; activation must fail closed (no activation) if
  those symbols are unavailable at runtime.
- `verify-app.sh` checks bundle layout (including no symlinks), a native arm64
  executable with no script wrapper or old runtime files, macOS-only
  `LC_BUILD_VERSION` platform (or legacy macOS load command), system-only
  `otool -L` dependencies with no search paths, `Info.plist` keys (ids,
  versions, minimum OS, icon keys, both usage descriptions, `cutfac` URL
  scheme, release metadata) via `plutil`, icon validity via `iconutil`,
  absence of developer/checkout/Cellar paths, and the signature. The only
  binary-string `/opt/homebrew` exemption is the exact directory
  `/opt/homebrew/bin` plus the valid executable candidates
  `/opt/homebrew/bin/claude`, `/opt/homebrew/bin/codex`, and the literal
  `/opt/homebrew/bin/$name`; anything else such as `codex.dylib`, `../`,
  `Cellar`, `opt` or `lib` fails. `--team ID` can only assert the source
  pin, never override it.
  `package-check.sh` additionally exercises safe-output refusals, symlinked
  output/ancestor/icon inputs, the publication lock, owned-bundle rebuild,
  foreign-directory protection, option-leak guards and the release guards in a
  temporary directory. None of these checks launch the app, request permissions,
  touch keychains/settings or use the network.
