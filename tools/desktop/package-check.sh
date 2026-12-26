#!/bin/bash
# Self-contained packaging check for the native Cutfac .app.
#
# Packages one ad-hoc dev app in an isolated temporary directory using either a
# provided isolated binary (when the workspace is busy) or the default Blood
# build, verifies the result independently, exercises the output-safety guards
# with negative cases, and checks that rebuilding replaces an existing bundle.
# It never launches the app, touches real settings/keychains, or uses network.

set +x +a
unset REPORTING_KEY
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/../.." && pwd -P)"
PACKAGE="$SCRIPT_DIR/package-app.sh"
VERIFY="$SCRIPT_DIR/verify-app.sh"
PROG="package-check"
REAL_BLOOD="${CUTFAC_BLOOD:-$HOME/.blood/bin/blood}"

fail() {
    printf '%s: FAIL: %s\n' "$PROG" "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Usage: tools/desktop/package-check.sh [--binary FILE]

Packages an ad-hoc dev .app into an isolated temporary directory, runs
verify-app.sh on it, and checks the safe-output guards with negative cases.

  --binary FILE   Use this already-built isolated arm64 Mach-O binary instead
                  of building cutfac.main with Blood (for a busy workspace).
  -h, --help      Show this help.

TMPDIR selects the temporary parent (default: /tmp).
EOF
}

BINARY=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --binary)
            [ "$#" -ge 2 ] || fail "--binary needs a value"
            BINARY="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            fail "unknown argument (try --help)"
            ;;
    esac
done

if [ -n "$BINARY" ]; then
    [ -f "$BINARY" ] || fail "provided binary not found"
    case "$BINARY" in
        /*) ;;
        *) BINARY="$PWD/$BINARY" ;;
    esac
    BINARY="$(cd -P "$(dirname "$BINARY")" && pwd -P)/$(basename "$BINARY")"
fi

TMP=""
cleanup() {
    if [ -n "$TMP" ] && [ -d "$TMP" ]; then
        case "$TMP" in
            */cutfac-package-check.*) rm -rf -- "$TMP" ;;
        esac
    fi
}
trap cleanup EXIT
TMP="$(mktemp -d "${TMPDIR:-/tmp}/cutfac-package-check.XXXXXX")" || fail "cannot create temporary directory"
case "$TMP" in
    */cutfac-package-check.*) ;;
    *) fail "temporary directory has an unexpected name: $TMP" ;;
esac

checks=0
pass() {
    checks=$((checks + 1))
    printf '  ok %d: %s\n' "$checks" "$1"
}

# Package inputs: inject --binary only when the caller provided one.
PACKAGE_BIN_ARGS=()
if [ -n "$BINARY" ]; then
    PACKAGE_BIN_ARGS=(--binary "$BINARY")
fi

# must_fail LABEL NEEDLE CMD...
must_fail() {
    local label="$1" needle="$2"
    shift 2
    local log="$TMP/negative.log"
    if "$@" >"$log" 2>&1; then
        cat "$log" >&2
        fail "$label: command unexpectedly succeeded"
    fi
    if ! grep -F -q -- "$needle" "$log"; then
        cat "$log" >&2
        fail "$label: failure did not mention '$needle'"
    fi
    pass "$label refused ($needle)"
}

EXPECT_VERSION="$(sed -n 's/^[[:space:]]*version:[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_ROOT/packages/cli/package.blood" | head -n 1)"
[ -n "$EXPECT_VERSION" ] || EXPECT_VERSION="0.0.0"

OUT="$TMP/out"
APP="$OUT/Cutfac Dev.app"

icon_snapshot() {
    find "$REPO_ROOT/build/icon.icon" -type f -exec /usr/bin/shasum -a 256 {} + | LC_ALL=C sort
}
ICON_BEFORE="$(icon_snapshot)"

printf '%s: packaging into isolated %s\n' "$PROG" "$OUT"
"$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$OUT" --build-number 42
pass "package-app.sh built $APP"

"$VERIFY" "$APP" --mode dev --id com.cutfac.app.dev --version "$EXPECT_VERSION"
pass "verify-app.sh accepted the packaged dev app"

# Exercise the resource guard itself, not just the eventual signature failure.
SAMPLES="$APP/Contents/Resources/samples"
[ "$(find "$SAMPLES" -type f | wc -l | tr -d ' ')" = 23 ] || fail "expected 23 sample resources"
while IFS= read -r -d '' file; do
    cmp -s "$file" "$REPO_ROOT/samples/${file#"$SAMPLES"/}" || fail "sample differs from checkout"
done < <(find "$SAMPLES" -type f -print0)
pass "all 23 sample resources match the checkout byte for byte"
sample="$SAMPLES/bold/copy.en.json"
mv "$sample" "$TMP/original.json"
must_fail "missing sample" "invalid sample resources" "$VERIFY" "$APP"
cp "$TMP/original.json" "$sample"
printf '!' | dd of="$sample" bs=1 count=1 conv=notrunc 2>/dev/null
must_fail "same-size altered sample" "invalid sample resources" "$VERIFY" "$APP"
mv "$TMP/original.json" "$sample"
printf 'extra' > "$SAMPLES/extra.txt"
must_fail "unexpected sample" "invalid sample resources" "$VERIFY" "$APP"
rm "$SAMPLES/extra.txt"

# The Lucide icon font and its license ship under Contents/Resources/fonts.
FONTS="$APP/Contents/Resources/fonts"
[ "$(find "$FONTS" -mindepth 1 -maxdepth 1 -type f | wc -l | tr -d ' ')" = 2 ] || fail "expected two bundled Lucide font resources"
cmp -s "$FONTS/lucide.ttf" "$REPO_ROOT/packages/ui/assets/fonts/lucide.ttf" || fail "bundled Lucide font differs from the checkout"
cmp -s "$FONTS/LICENSE-lucide.txt" "$REPO_ROOT/packages/ui/assets/fonts/LICENSE-lucide.txt" || fail "bundled Lucide license differs from the checkout"
pass "both Lucide font resources match the checkout byte for byte"
mv "$FONTS/lucide.ttf" "$TMP/lucide.ttf"
must_fail "missing Lucide font" "missing bundle file: Contents/Resources/fonts/lucide.ttf" "$VERIFY" "$APP"
cp "$TMP/lucide.ttf" "$FONTS/lucide.ttf"
printf '!' | dd of="$FONTS/lucide.ttf" bs=1 count=1 conv=notrunc 2>/dev/null
must_fail "altered Lucide font" "lucide.ttf differs from the checkout Lucide font" "$VERIFY" "$APP"
mv "$TMP/lucide.ttf" "$FONTS/lucide.ttf"
printf 'extra' > "$FONTS/extra.txt"
must_fail "unexpected font resource" "must contain only lucide.ttf and LICENSE-lucide.txt" "$VERIFY" "$APP"
rm "$FONTS/extra.txt"

# ---- metadata assertions the verifier does not own --------------------------

PLIST="$APP/Contents/Info.plist"
[ "$(/usr/bin/plutil -extract CFBundleDisplayName raw -o - "$PLIST")" = "Cutfac Dev" ] || fail "default dev display name is not 'Cutfac Dev'"
[ "$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$PLIST")" = "42" ] || fail "--build-number was not written to CFBundleVersion"
[ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$PLIST")" = "$EXPECT_VERSION" ] || fail "default version was not read from packages/cli/package.blood"
[ "$(/usr/bin/plutil -extract NSMicrophoneUsageDescription raw -o - "$PLIST")" = "Record your spoken request and turn it into editable text on this Mac." ] || fail "microphone usage description is missing or changed"
[ "$(/usr/bin/plutil -extract NSSpeechRecognitionUsageDescription raw -o - "$PLIST")" = "Use on-device speech recognition to type your request." ] || fail "speech recognition usage description is missing or changed"
[ "$(/usr/bin/plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw -o - "$PLIST")" = "cutfac" ] || fail "cutfac URL scheme is missing"
[ "$(/usr/bin/plutil -extract CFBundleURLTypes.0.CFBundleURLName raw -o - "$PLIST")" = "com.cutfac.app.dev" ] || fail "dev URL bundle name is wrong"
if /usr/bin/plutil -extract CutfacReportingKey raw -o - "$PLIST" >/dev/null 2>&1; then
    fail "dev bundle unexpectedly carries CutfacReportingKey"
fi
pass "dev metadata defaults, usage descriptions, URL scheme, and overrides are written"

# ---- icon, license, and system-only runtime layout -------------------------

[ -s "$APP/Contents/Resources/icon.icns" ] || fail "icon.icns is missing"
[ -s "$APP/Contents/Resources/Assets.car" ] || fail "Assets.car is missing"
[ -s "$APP/Contents/Resources/LICENSE.txt" ] || fail "project license is missing"
grep -q "GNU AFFERO GENERAL PUBLIC LICENSE" "$APP/Contents/Resources/LICENSE.txt" || fail "project license text is wrong"
[ -s "$FONTS/lucide.ttf" ] || fail "Lucide font is missing"
[ -s "$FONTS/LICENSE-lucide.txt" ] || fail "Lucide font license is missing"
grep -q "ISC License" "$FONTS/LICENSE-lucide.txt" || fail "Lucide font license text is wrong"
[ -x "$APP/Contents/MacOS/cutfac" ] || fail "native executable is not executable"
[ ! -e "$APP/Contents/Frameworks" ] || fail "bundle must not carry Contents/Frameworks"
bundled_libs="$(find "$APP" \( -name '*.dylib' -o -name '*.framework' -o -name '*.so' -o -name '*.bundle' \) | wc -l | tr -d ' ')"
[ "$bundled_libs" = "0" ] || fail "bundle carries $bundled_libs dynamic library/framework files"
dep_count=0
while IFS= read -r dep; do
    [ -n "$dep" ] || continue
    dep_count=$((dep_count + 1))
    case "$dep" in
        /usr/lib/*|/System/Library/*) ;;
        *) fail "executable depends on non-system runtime library: $dep" ;;
    esac
done < <(/usr/bin/otool -L "$APP/Contents/MacOS/cutfac" | tail -n +2 | awk '{print $1}')
[ "$dep_count" -ge 1 ] || fail "could not read executable dependencies"
[ ! -e "$APP/Contents/MacOS/Electron" ] || fail "Electron executable present"
leftover="$(find "$OUT" -maxdepth 1 -name '.cutfac-stage.*' -print -quit)"
[ -z "$leftover" ] || fail "staging directory was left behind: $leftover"
pass "icon, project license, native executable, system-only dependencies, and staging cleanup are present"

# The dev bundle must carry the DEV band from the original static badge, built
# from a staged copy; the same actool call on the pristine icon is the control.
TARGET_OS="$(/usr/bin/plutil -extract LSMinimumSystemVersion raw -o - "$PLIST")"
PLAIN="$TMP/plain-icon"
mkdir -p "$PLAIN/out"
cp -R "$REPO_ROOT/build/icon.icon" "$PLAIN/icon.icon"
if ! xcrun actool \
    --compile "$PLAIN/out" \
    --platform macosx \
    --minimum-deployment-target "$TARGET_OS" \
    --app-icon icon \
    --output-partial-info-plist "$PLAIN/out/partial.plist" \
    "$PLAIN/icon.icon" >"$TMP/plain-actool.log" 2>&1; then
    cat "$TMP/plain-actool.log" >&2
    fail "control actool build of the pristine production icon failed"
fi
[ -s "$PLAIN/out/icon.icns" ] || fail "control actool build produced no icon.icns"
if cmp -s "$PLAIN/out/icon.icns" "$APP/Contents/Resources/icon.icns"; then
    fail "dev icon matches the production-only icon; DEV badge was not applied"
fi
[ "$(icon_snapshot)" = "$ICON_BEFORE" ] || fail "source icon.icon assets were modified during packaging"
pass "dev icon differs from the production-only control icon and source assets are unchanged"

# ---- safe output guards -----------------------------------------------------

GUARD_DIR="dpack-guard-$$"
must_fail "outside-target store" "direct child" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --db "$TMP/db" --output "$TMP/db-out"
must_fail "repository root output" "refusing the repository root" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$REPO_ROOT"
must_fail "repository packages/ output" "outside dist/" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$REPO_ROOT/packages/$GUARD_DIR"
[ ! -e "$REPO_ROOT/packages/$GUARD_DIR" ] || fail "rejected packages/ output directory was created"
must_fail "repository build/ output" "outside dist/" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$REPO_ROOT/build/$GUARD_DIR"
[ ! -e "$REPO_ROOT/build/$GUARD_DIR" ] || fail "rejected build/ output directory was created"
must_fail "repository ancestor output" "contains the repository" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$(dirname "$REPO_ROOT")"
must_fail "parent traversal output" "must not contain '..'" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$REPO_ROOT/dist/../packages"
must_fail "root output" "refusing system output" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output /
must_fail "Applications output" "refusing system output" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output /Applications

FAKE_HOME="$TMP/fake-home"
mkdir -p "$FAKE_HOME"
must_fail "home output" "home directory itself" \
    env HOME="$FAKE_HOME" CUTFAC_BLOOD="$REAL_BLOOD" "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$FAKE_HOME"
[ -z "$(find "$FAKE_HOME" -mindepth 1 -print -quit)" ] || fail "rejected home output directory received files"

SYMLINK_OUT="$TMP/symlink-out"
SYMLINK_TARGET="$TMP/symlink-target"
mkdir -p "$SYMLINK_OUT" "$SYMLINK_TARGET"
printf 'sentinel' > "$SYMLINK_TARGET/marker"
ln -s "$SYMLINK_TARGET" "$SYMLINK_OUT/Cutfac Dev.app"
must_fail "symlink destination" "symlink at" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$SYMLINK_OUT"
[ "$(cat "$SYMLINK_TARGET/marker")" = "sentinel" ] || fail "symlink destination target was modified"
[ -z "$(find "$SYMLINK_TARGET" -mindepth 1 ! -name marker -print -quit)" ] || fail "symlink destination target received bundle files"

REAL_PARENT="$TMP/real-parent"
LINK_PARENT="$TMP/link-parent"
mkdir -p "$REAL_PARENT"
ln -s "$REAL_PARENT" "$LINK_PARENT"
must_fail "symlinked output ancestor" "traverses a symlink" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$LINK_PARENT/out"
[ -z "$(find "$REAL_PARENT" -mindepth 1 -print -quit)" ] || fail "symlinked output ancestor target was modified"

REAL_OUT="$TMP/real-out"
LINK_OUT="$TMP/link-out"
mkdir -p "$REAL_OUT"
ln -s "$REAL_OUT" "$LINK_OUT"
must_fail "symlinked output directory" "traverses a symlink" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$LINK_OUT"
[ -z "$(find "$REAL_OUT" -mindepth 1 -print -quit)" ] || fail "symlinked output directory target was modified"

EVIL_ICON="$TMP/evil-icon"
EVIL_ASSETS="$TMP/evil-icon-assets"
mkdir -p "$EVIL_ICON" "$EVIL_ASSETS"
cp "$REPO_ROOT/build/icon.icon/icon.json" "$EVIL_ICON/icon.json"
ln -s "$EVIL_ASSETS" "$EVIL_ICON/Assets"
must_fail "symlinked icon Assets directory" "Assets must be a real directory" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --icon "$EVIL_ICON" --output "$TMP/evil-icon-out"
[ -z "$(find "$EVIL_ASSETS" -mindepth 1 -print -quit)" ] || fail "symlinked icon Assets target received files"
[ ! -e "$TMP/evil-icon-out" ] || fail "rejected symlinked icon still created an output directory"

EVIL_ICON_FILE="$TMP/evil-icon-file"
mkdir -p "$EVIL_ICON_FILE"
cp -R "$REPO_ROOT/build/icon.icon/Assets" "$EVIL_ICON_FILE/Assets"
cp "$REPO_ROOT/build/icon.icon/icon.json" "$EVIL_ICON_FILE/icon.json"
rm "$EVIL_ICON_FILE/Assets/back.svg"
ln -s "$TMP/evil-icon-out-sentinel" "$EVIL_ICON_FILE/Assets/back.svg"
must_fail "symlink inside icon bundle" "icon bundle contains a symlink" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --icon "$EVIL_ICON_FILE" --output "$TMP/evil-icon-out"
[ ! -e "$TMP/evil-icon-out-sentinel" ] || fail "symlink inside icon bundle was followed"
[ ! -e "$TMP/evil-icon-out" ] || fail "rejected icon with symlink still created an output directory"

FAKE_BINARY="$TMP/fake-cutfac"
printf '#!/bin/sh\necho not a native binary\n' > "$FAKE_BINARY"
chmod 755 "$FAKE_BINARY"
must_fail "script as --binary" "Mach-O" \
    "$PACKAGE" --binary "$FAKE_BINARY" --output "$TMP/fake-bin-out"
[ ! -e "$TMP/fake-bin-out" ] || fail "rejected --binary still created an output directory"

FOREIGN_OUT="$TMP/foreign-out"
mkdir -p "$FOREIGN_OUT/Something.app"
printf 'user-data' > "$FOREIGN_OUT/Something.app/marker"
must_fail "foreign existing .app directory" "not a recognized Cutfac bundle" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --name Something --output "$FOREIGN_OUT"
[ "$(cat "$FOREIGN_OUT/Something.app/marker")" = "user-data" ] || fail "refused foreign .app directory was modified"
[ -z "$(find "$FOREIGN_OUT/Something.app" -mindepth 1 ! -name marker -print -quit)" ] || fail "refused foreign .app directory received files"
[ ! -e "$FOREIGN_OUT/.cutfac-publish.lock" ] || fail "publication lock was left after refused foreign bundle"

LOCKED_OUT="$TMP/locked-out"
mkdir -p "$LOCKED_OUT/.cutfac-publish.lock"
must_fail "publication already locked" "another publication is already in progress" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$LOCKED_OUT"
[ -d "$LOCKED_OUT/.cutfac-publish.lock" ] || fail "refused publication removed another owner's lock"
[ ! -e "$LOCKED_OUT/Cutfac Dev.app" ] || fail "locked publication still produced a bundle"

must_fail "reporting key on argv" "unknown argument" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --reporting-key synthetic-key-value --output "$TMP/key-out"
if grep -q 'synthetic-key-value' "$TMP/negative.log"; then
    fail "rejected argv reporting key leaked into diagnostic output"
fi
if grep -q -- '--reporting-key' "$TMP/negative.log"; then
    fail "rejected unknown option name leaked into diagnostic output"
fi
[ ! -e "$TMP/key-out" ] || fail "rejected argv reporting key still created an output directory"
must_fail "reporting key equals form on argv" "unknown argument" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --reporting-key=synthetic-equals-key --output "$TMP/key-out"
if grep -F -q -e 'synthetic-equals-key' -e '--reporting-key' "$TMP/negative.log"; then
    fail "rejected --reporting-key=value argument leaked into diagnostic output"
fi
must_fail "unknown option with sensitive value" "unknown argument" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --credential=synthetic-secret-value --output "$TMP/key-out"
if grep -F -q -e 'synthetic-secret-value' -e '--credential' "$TMP/negative.log"; then
    fail "rejected unknown option argument leaked into diagnostic output"
fi
must_fail "reporting key stdin without release" "release-only" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --reporting-key-stdin --output "$TMP/key-out"

# ---- release path is refused without an official identity and configured pin

must_fail "release without identity" "--release requires --sign-identity" \
    "$PACKAGE" --release --output "$TMP/release-out"
must_fail "release with --binary" "--release cannot use --binary" \
    "$PACKAGE" --binary "${BINARY:-$TMP/does-not-matter}" --release --sign-identity "Developer ID Application: Test (AB12CD34EF)" --version 2.0.0 --output "$TMP/release-out"
must_fail "release with ad-hoc identity" "refuses an ad-hoc signing identity" \
    "$PACKAGE" --release --sign-identity - --output "$TMP/release-out"
must_fail "release with non-Developer-ID identity" "official Developer ID Application" \
    "$PACKAGE" --release --sign-identity "Apple Development: Test (TESTTEAM)" --output "$TMP/release-out"
must_fail "release identity without Team ID" "10-character uppercase Apple Team ID" \
    "$PACKAGE" --release --sign-identity "Developer ID Application: Test" --output "$TMP/release-out"
must_fail "release with non-SemVer version" "3-part SemVer" \
    "$PACKAGE" --release --sign-identity "Developer ID Application: Test (AB12CD34EF)" --version 2.0 --output "$TMP/release-out"
if grep -q 'RELEASE_TEAM_ID: str = ""' "$REPO_ROOT/packages/desktop/host.blood"; then
    must_fail "explicit verification team without source pin" "RELEASE_TEAM_ID is unconfigured" \
        "$VERIFY" "$APP" --release --team AB12CD34EF
    must_fail "release with unconfigured team pin" "RELEASE_TEAM_ID is unconfigured" \
        "$PACKAGE" --release --sign-identity "Developer ID Application: Test (AB12CD34EF)" --version 2.0.0 --output "$TMP/release-out"
fi
[ ! -e "$TMP/release-out" ] || fail "rejected release packaging created an output directory"

# ---- rebuild replaces the existing app and cleans staging -------------------

printf 'stale' > "$APP/stale-marker"
must_fail "bundle with unrelated data" "not a recognized Cutfac bundle" \
    "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$OUT"
[ "$(cat "$APP/stale-marker")" = stale ] || fail "unrelated data was lost"
rm "$APP/stale-marker"
for part in Contents/MacOS Contents; do
    mv "$APP/$part" "$TMP/original"
    ln -s "$TMP/original" "$APP/$part"
    must_fail "symlinked $part" "not a recognized Cutfac bundle" \
        "$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$OUT"
    [ -L "$APP/$part" ] || fail "symlink was replaced"
    unlink "$APP/$part"
    mv "$TMP/original" "$APP/$part"
done
old_id="$(/usr/bin/stat -f '%d:%i' "$APP")"
"$PACKAGE" ${PACKAGE_BIN_ARGS[@]+"${PACKAGE_BIN_ARGS[@]}"} --output "$OUT" --version 9.8.8 --build-number 43
"$VERIFY" "$APP" --mode dev --id com.cutfac.app.dev --version 9.8.8
[ "$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$PLIST")" = "43" ] || fail "rebuilt CFBundleVersion is not 43"
leftover="$(find "$OUT" -maxdepth 1 -name '.cutfac-stage.*' -print -quit)"
[ -z "$leftover" ] || fail "rebuild left a staging directory behind: $leftover"
[ ! -e "$OUT/.cutfac-publish.lock" ] || fail "rebuild left a publication lock behind"
backup="$(find "$OUT" -maxdepth 1 -name '.cutfac-backup.*' -print -quit)/Cutfac Dev.app"
[ "$(/usr/bin/stat -f '%d:%i' "$backup")" = "$old_id" ] || fail "previous bundle not preserved"
"$VERIFY" "$backup" --mode dev --version "$EXPECT_VERSION"
[ "$(icon_snapshot)" = "$ICON_BEFORE" ] || fail "source icon.icon assets were modified during rebuild"
pass "rebuild preserves the verified previous bundle, updates metadata, cleans lock/staging and leaves source icons unchanged"

printf '%s: OK (%d checks)\n' "$PROG" "$checks"
