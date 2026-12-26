#!/bin/bash
# Package Cutfac as a native, ad-hoc signed macOS app bundle.
#
# Only build tooling lives here: no Electron, no Bun, no wrapper, no JS/Swift/
# ObjC/C runtime and no bundled third-party dylibs. The bundle's executable is
# the native Blood binary itself (system frameworks only), and its icon is
# compiled from the Icon Composer bundle with actool.

set +x +a
unset REPORTING_KEY
set -euo pipefail
export LC_ALL=C
umask 022

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/../.." && pwd -P)"
PROG="package-app"

die() {
    printf '%s: %s\n' "$PROG" "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Usage: tools/desktop/package-app.sh [options]

Build (or accept a provided isolated binary) and write a native ad-hoc signed
macOS .app bundle. The default output is a dev bundle: id com.cutfac.app.dev,
CutfacRelease=false, CutfacReleasedAt=0, signed ad-hoc ("-"). The executable
must depend only on macOS system libraries; packaging rejects any other
dynamic dependency.

Options:
  -o, --output DIR          Parent directory for the .app (default: <repo>/dist).
                            Must be dist/ inside the repo, or outside the repo.
  --name NAME               Bundle name without .app (default: "Cutfac Dev").
  --binary FILE             Package this already-built isolated arm64 Mach-O
                            binary instead of running Blood. For tests while
                            the workspace is busy.
  --version VERSION         Short version, 1-3 dot-separated integers
                            (default: version from packages/cli/package.blood).
  --build-number N          CFBundleVersion, 1-3 dot-separated integers
                            (default: same as --version).
  --icon DIR                Icon Composer .icon bundle (default: <repo>/build/icon.icon).
  --db DIR                  Blood store under <repo>/target/ for the default build
                            (default: <repo>/target/db-dpack).
  --release                 Official release metadata/signing path. Requires
                            --sign-identity, a 3-part SemVer --version, and
                            --released-at; not used for ad-hoc dev packaging.
  --sign-identity NAME      codesign Developer ID Application identity
                            (release mode only; never "-").
  --released-at MS          CutfacReleasedAt in unix milliseconds
                            (release mode; default: now).
  --reporting-key-stdin     Optional CutfacReportingKey read as one line from
                            standard input (release mode only; never argv/env).
  -h, --help                Show this help.

Default build runs (with LIBRARY_PATH removed so no local libraries can leak
in; only macOS system libraries resolve):
  env -u LIBRARY_PATH BLOOD_OFFLINE=1 $HOME/.blood/bin/blood check cutfac.main --db DIR
  env -u LIBRARY_PATH BLOOD_OFFLINE=1 $HOME/.blood/bin/blood build cutfac.main -o <stage> --frozen --db DIR

Environment: CUTFAC_BLOOD overrides the Blood binary.
EOF
}

OUTPUT_DIR=""
APP_NAME=""
BINARY=""
VERSION=""
BUILD_NUMBER=""
ICON="$REPO_ROOT/build/icon.icon"
DB_DIR="$REPO_ROOT/target/db-dpack"
MODE="dev"
SIGN_IDENTITY=""
RELEASED_AT=""
REPORTING_KEY=""
REPORTING_FROM_STDIN="0"
BLOOD="${CUTFAC_BLOOD:-$HOME/.blood/bin/blood}"

while [ "$#" -gt 0 ]; do
    case "$1" in
        -o|--output)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            OUTPUT_DIR="$2"
            shift 2
            ;;
        --name)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            APP_NAME="$2"
            shift 2
            ;;
        --binary)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            BINARY="$2"
            shift 2
            ;;
        --version)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            VERSION="$2"
            shift 2
            ;;
        --build-number)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            BUILD_NUMBER="$2"
            shift 2
            ;;
        --icon)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            ICON="$2"
            shift 2
            ;;
        --db)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            DB_DIR="$2"
            shift 2
            ;;
        --release)
            MODE="release"
            shift
            ;;
        --sign-identity)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            SIGN_IDENTITY="$2"
            shift 2
            ;;
        --released-at)
            [ "$#" -ge 2 ] || die "$1 needs a value"
            RELEASED_AT="$2"
            shift 2
            ;;
        --reporting-key-stdin)
            REPORTING_FROM_STDIN="1"
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown argument (try --help)"
            ;;
    esac
done

xml_escape() {
    printf '%s' "$1" | sed \
        -e 's/\&/\&amp;/g' \
        -e 's/</\&lt;/g' \
        -e 's/>/\&gt;/g' \
        -e 's/"/\&quot;/g' \
        -e "s/'/\&apos;/g"
}

read_release_team_pin() {
    local file="$REPO_ROOT/packages/desktop/host.blood"
    [ -f "$file" ] && [ ! -L "$file" ] || die "host source not found"
    sed -n 's/^pub const RELEASE_TEAM_ID: str = "\([^"]*\)"$/\1/p' "$file"
}

# ---- mode and metadata validation ------------------------------------------

if [ "$MODE" = "release" ]; then
    [ -z "$BINARY" ] || die "--release cannot use --binary; release builds must be compiled from pinned source"
    [ -n "$SIGN_IDENTITY" ] || die "--release requires --sign-identity (official Developer ID Application identity); ad-hoc release packages are refused"
    case "$SIGN_IDENTITY" in
        -|adhoc|ad-hoc|AdHoc) die "--release refuses an ad-hoc signing identity" ;;
        -*) die "--sign-identity must be a codesign identity name, not an option" ;;
    esac
    case "$SIGN_IDENTITY" in
        *"Developer ID Application"*) ;;
        *) die "--release requires an official Developer ID Application identity" ;;
    esac
    if ! [[ "$SIGN_IDENTITY" =~ \(([A-Z0-9]{10})\)$ ]]; then
        die "--sign-identity must end with its 10-character uppercase Apple Team ID in parentheses"
    fi
    IDENTITY_TEAM="${BASH_REMATCH[1]}"
    [ -n "$RELEASED_AT" ] || RELEASED_AT="$(( $(date +%s) * 1000 ))"
    case "$RELEASED_AT" in
        ''|*[!0-9]*) die "--released-at must be unix milliseconds as an integer" ;;
    esac
    [[ "$RELEASED_AT" =~ ^[1-9][0-9]{12}$ ]] || die "--released-at must be unix milliseconds"
    RELEASE_BOOL="true"
else
    for opt in SIGN_IDENTITY RELEASED_AT REPORTING_KEY REPORTING_FROM_STDIN; do
        val="${!opt}"
        [ -z "$val" ] || [ "$val" = "0" ] || die "release-only option used without --release"
    done
    [ "$REPORTING_FROM_STDIN" = "0" ] || die "--reporting-key-stdin is release-only and requires --release"
    RELEASE_BOOL="false"
    RELEASED_AT="0"
fi

if [ -z "$APP_NAME" ]; then
    if [ "$MODE" = "release" ]; then APP_NAME="Cutfac"; else APP_NAME="Cutfac Dev"; fi
fi
case "$APP_NAME" in
    *.app) die "--name takes the bundle name without .app" ;;
esac
if ! [[ "$APP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*( [A-Za-z0-9._-]+)*$ ]]; then
    die "invalid --name (letters, digits, '.', '_', '-' and single spaces only)"
fi

if [ "$MODE" = "release" ]; then
    BUNDLE_ID="com.cutfac.app"
else
    BUNDLE_ID="com.cutfac.app.dev"
fi
DISPLAY_NAME="$APP_NAME"

if [ -z "$VERSION" ]; then
    VERSION="$(sed -n 's/^[[:space:]]*version:[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_ROOT/packages/cli/package.blood" | head -n 1)"
    [ -n "$VERSION" ] || VERSION="0.0.0"
fi
if ! [[ "$VERSION" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
    die "--version must be 1-3 dot-separated integers"
fi
if [ "$MODE" = "release" ] && ! [[ "$VERSION" =~ ^(0|[1-9][0-9]{0,9})(\.(0|[1-9][0-9]{0,9})){2}$ ]]; then
    die "--release requires a 3-part SemVer version X.Y.Z"
fi
if [ "$MODE" = "release" ]; then
    RELEASE_TEAM_PIN="$(read_release_team_pin)"
    if [ -z "$RELEASE_TEAM_PIN" ]; then
        die "RELEASE_TEAM_ID is unconfigured in packages/desktop/host.blood; release packaging is blocked until an operator sets the compile-time Developer ID team pin"
    fi
    if ! [[ "$RELEASE_TEAM_PIN" =~ ^[A-Z0-9]{10}$ ]]; then
        die "RELEASE_TEAM_ID in packages/desktop/host.blood is not a 10-character uppercase alphanumeric Team ID; release packaging is blocked"
    fi
    if [ "$IDENTITY_TEAM" != "$RELEASE_TEAM_PIN" ]; then
        die "--sign-identity Team ID does not match the compile-time RELEASE_TEAM_ID pin"
    fi
fi
[ -n "$BUILD_NUMBER" ] || BUILD_NUMBER="$VERSION"
if ! [[ "$BUILD_NUMBER" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
    die "--build-number must be 1-3 dot-separated integers"
fi

# ---- safe output guard -----------------------------------------------------

check_output_candidate() {
    local dir="${1%/}"
    [ -n "$dir" ] || dir="/"
    case "$dir" in
        /|/Applications|/Applications/*|/System|/System/*|/Library|/Library/*|/usr|/usr/*|/bin|/bin/*|/sbin|/sbin/*|/etc|/etc/*|/cores|/cores/*)
            die "refusing system output directory"
            ;;
    esac
    local home_real=""
    if [ -n "${HOME:-}" ] && [ -d "$HOME" ]; then
        home_real="$(cd -P "$HOME" && pwd -P)"
    fi
    if [ -n "$home_real" ] && [ "$dir" = "$home_real" ]; then
        die "refusing the home directory itself as output"
    fi
    if [ "$dir" = "$REPO_ROOT" ]; then
        die "refusing the repository root as output"
    fi
    case "$REPO_ROOT/" in
        "$dir"/*)
            die "refusing an output directory that contains the repository"
            ;;
    esac
    case "$dir/" in
        "$REPO_ROOT"/*)
            local rel="${dir#"$REPO_ROOT"/}"
            case "$rel" in
                dist|dist/*) ;;
                *) die "refusing output inside the repository outside dist/" ;;
            esac
            ;;
    esac
}

normalize_known_alias() {
    local p="$1"
    case "$p" in
        /tmp)
            if [ -L /tmp ] && [ "$(readlink /tmp)" = "private/tmp" ]; then p="/private/tmp"; fi
            ;;
        /tmp/*)
            if [ -L /tmp ] && [ "$(readlink /tmp)" = "private/tmp" ]; then p="/private/tmp/${p#/tmp/}"; fi
            ;;
        /var)
            if [ -L /var ] && [ "$(readlink /var)" = "private/var" ]; then p="/private/var"; fi
            ;;
        /var/*)
            if [ -L /var ] && [ "$(readlink /var)" = "private/var" ]; then p="/private/var/${p#/var/}"; fi
            ;;
    esac
    printf '%s' "$p"
}

# Reject a symlink at any existing component of an absolute path, before any
# cd -P resolves it. The caller maps macOS /tmp and /var aliases explicitly.
assert_no_symlink_components() {
    local path="$1" label="$2" rest prefix comp
    rest="${path#/}"
    prefix=""
    while [ -n "$rest" ]; do
        comp="${rest%%/*}"
        if [ "$comp" = "$rest" ]; then rest=""; else rest="${rest#*/}"; fi
        [ -n "$comp" ] || continue
        if [ -z "$prefix" ]; then prefix="/$comp"; else prefix="$prefix/$comp"; fi
        if [ -L "$prefix" ]; then
            die "$label traverses a symlink"
        fi
        [ -e "$prefix" ] || break
    done
}

absolute_path() {
    case "$1" in
        /*) printf '%s' "$1" ;;
        *) printf '%s/%s' "$PWD" "$1" ;;
    esac
}

plan_output_dir() {
    local raw="$1" clean probe parent base suffix parent_real candidate
    [ -n "$raw" ] || die "output directory is empty"
    case "$raw" in
        *$'\n'*|*$'\r'*) die "output directory contains a line break" ;;
    esac
    case "/$raw/" in
        */../*) die "output directory must not contain '..'" ;;
    esac
    case "$raw" in
        /*) ;;
        *) raw="$PWD/$raw" ;;
    esac
    # Drop harmless '.' components before resolving the existing prefix.
    clean="$(printf '%s' "$raw" | sed -e 's#/\./#/#g' -e 's#/\.$##' -e 's#//*#/#g')"
    case "$clean" in
        /*) ;;
        *) clean="/$clean" ;;
    esac
    [ "$clean" != "/." ] || clean="/"
    clean="$(normalize_known_alias "$clean")"

    # Check every existing component before anything is created or cd -P runs.
    assert_no_symlink_components "$clean" "output directory"

    # Resolve the longest existing ancestor without creating anything, so a
    # rejected output directory leaves the filesystem untouched.
    probe="${clean%/}"
    [ -n "$probe" ] || probe="/"
    suffix=""
    while [ ! -e "$probe" ] && [ ! -L "$probe" ]; do
        base="${probe##*/}"
        parent="${probe%/*}"
        [ -n "$parent" ] || parent="/"
        suffix="/$base$suffix"
        [ "$parent" != "$probe" ] || break
        probe="$parent"
    done
    if [ -d "$probe" ]; then
        parent_real="$(cd -P -- "$probe" && pwd -P)" || die "cannot resolve output directory ancestor"
        if [ "$parent_real" = "/" ]; then
            candidate="/${suffix#/}"
        else
            candidate="$parent_real$suffix"
        fi
    else
        candidate="$clean"
    fi
    check_output_candidate "$candidate"
    OUTPUT_CANDIDATE="$candidate"
}

create_output_dir() {
    local candidate="$OUTPUT_CANDIDATE"
    [ -n "$candidate" ] || die "internal error: output directory was not planned"
    mkdir -p -- "$candidate" || die "cannot create output directory"
    [ -d "$candidate" ] || die "output path is not a directory"
    assert_no_symlink_components "$candidate" "output directory"
    OUTPUT_DIR="$(cd -P -- "$candidate" && pwd -P)" || die "cannot resolve output directory"
    assert_no_symlink_components "$OUTPUT_DIR" "output directory"
    check_output_candidate "$OUTPUT_DIR"
}

if [ -z "$OUTPUT_DIR" ]; then
    OUTPUT_DIR="$REPO_ROOT/dist"
fi
plan_output_dir "$OUTPUT_DIR"

case "$DB_DIR" in
    target/*) DB_DIR="$REPO_ROOT/$DB_DIR" ;;
esac
db_name="${DB_DIR#"$REPO_ROOT/target/"}"
[ "$db_name" != "$DB_DIR" ] && [[ "$db_name" =~ ^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$ ]] ||
    die "--db must name a direct child of repository target/"
assert_no_symlink_components "$DB_DIR" "--db"
if [ -z "$BINARY" ] && [ -e "$DB_DIR" ]; then
    [ -d "$DB_DIR" ] && [ -O "$DB_DIR" ] || die "--db must be an owned directory"
    db_link="$(find "$DB_DIR" -type l -print -quit)"
    [ -z "$db_link" ] || die "--db contains a symlink"
fi

# ---- input file checks -----------------------------------------------------

check_macho_arm64() {
    local path="$1" label="$2" kind archs
    [ -f "$path" ] || die "$label not found"
    [ ! -L "$path" ] || die "$label must not be a symlink"
    [ -s "$path" ] || die "$label is empty"
    [ -r "$path" ] || die "$label is not readable"
    kind="$(/usr/bin/file -b "$path")" || die "cannot inspect $label"
    case "$kind" in
        *Mach-O*executable*) ;;
        *) die "$label must be a native Mach-O executable, not a script or data file ($kind)" ;;
    esac
    case "$kind" in
        *script*|*text*) die "$label must be a native Mach-O executable ($kind)" ;;
    esac
    archs="$(/usr/bin/lipo -archs "$path" 2>/dev/null || true)"
    [ "$archs" = "arm64" ] || die "$label must be an arm64-only thin Mach-O (got: ${archs:-unknown})"
}

if [ -n "$BINARY" ]; then
    BIN_SRC="$(normalize_known_alias "$(absolute_path "$BINARY")")"
    assert_no_symlink_components "$BIN_SRC" "provided binary"
    check_macho_arm64 "$BIN_SRC" "provided binary"
else
    [ -x "$BLOOD" ] || die "Blood CLI not found or not executable: $BLOOD (use --binary for an isolated build)"
    [ -d "$REPO_ROOT" ] || die "repository root not found: $REPO_ROOT"
fi

case "/$ICON/" in
    */../*) die "--icon path must not contain '..'" ;;
esac
ICON="$(normalize_known_alias "$(absolute_path "$ICON")")"
assert_no_symlink_components "$ICON" "--icon input"
[ -d "$ICON" ] || die "Icon Composer bundle not found"
[ -f "$ICON/icon.json" ] || die "icon bundle lacks icon.json"
[ -d "$ICON/Assets" ] && [ ! -L "$ICON/Assets" ] || die "icon bundle Assets must be a real directory"
icon_symlink="$(find "$ICON" -type l -print -quit)"
[ -z "$icon_symlink" ] || die "icon bundle contains a symlink"

LICENSE_SRC="$REPO_ROOT/LICENSE"
assert_no_symlink_components "$LICENSE_SRC" "project license"
[ -f "$LICENSE_SRC" ] && [ ! -L "$LICENSE_SRC" ] || die "project license not found: $LICENSE_SRC"
FONTS_DIR="$REPO_ROOT/packages/ui/assets/fonts"
FONT_SRC="$FONTS_DIR/lucide.ttf"
FONT_LICENSE_SRC="$FONTS_DIR/LICENSE-lucide.txt"
assert_no_symlink_components "$FONTS_DIR" "Lucide font directory"
[ -d "$FONTS_DIR" ] && [ ! -L "$FONTS_DIR" ] || die "Lucide font directory not found: $FONTS_DIR"
for font_file in "$FONT_SRC" "$FONT_LICENSE_SRC"; do
    assert_no_symlink_components "$font_file" "Lucide font resource"
    [ -f "$font_file" ] && [ ! -L "$font_file" ] && [ -s "$font_file" ] || die "Lucide font resource not found: $font_file"
done
DEV_BADGE="$REPO_ROOT/build/icon-dev-badge.svg"
if [ "$MODE" = "dev" ]; then
    assert_no_symlink_components "$DEV_BADGE" "dev icon badge"
    [ -f "$DEV_BADGE" ] && [ ! -L "$DEV_BADGE" ] || die "dev icon badge not found: $DEV_BADGE"
fi

is_owned_cutfac_bundle() {
    local dir="$1" unsafe part
    for part in "$dir" "$dir/Contents" "$dir/Contents/MacOS"; do
        [ ! -L "$part" ] && [ -d "$part" ] && [ -O "$part" ] || return 1
    done
    unsafe="$(find "$dir" \( ! -user "$EUID" -o -perm -002 -o -perm -020 -o         ! \( -type d -o \( -type f -links 1 \) \) \) -print -quit)" || return 1
    [ -z "$unsafe" ] || return 1
    # Refuse unrelated files even when they have been ad-hoc signed.
    /usr/bin/python3 -IB - "$dir" <<'PY_LAYOUT' || return 1
import os, sys
root = sys.argv[1]
for sub, names in [
    ("", {"Contents"}),
    ("Contents", {"Info.plist", "MacOS", "PkgInfo", "Resources", "_CodeSignature"}),
    ("Contents/_CodeSignature", {"CodeResources"}),
    ("Contents/Resources", {"icon.icns", "Assets.car", "LICENSE.txt", "samples", "fonts"}),
    ("Contents/Resources/fonts", {"lucide.ttf", "LICENSE-lucide.txt"}),
]:
    if set(os.listdir(os.path.join(root, sub))) != names:
        sys.exit(1)
PY_LAYOUT
    "$SCRIPT_DIR/verify-app.sh" "$dir" --mode "$MODE" --id "$BUNDLE_ID" >/dev/null 2>&1
}

# Pin the output, lock, old bundle and stage with open descriptors. Work
# relative to the private stage, not via an output path that could be renamed.
create_output_dir
DEST="$OUTPUT_DIR/$APP_NAME.app"
cd -P -- "$OUTPUT_DIR" || die "cannot enter output directory"
[ -O . ] && [ -z "$(find . -maxdepth 0 \( -perm -002 -o -perm -020 \) -print)" ] || die "expected an owned, non-shared output directory"
exec 7<.
LOCK=.cutfac-publish.lock
mkdir -m 700 "$LOCK" 2>/dev/null || die "another publication is already in progress"
exec 8<"$LOCK"
cleanup() {
    # No recursive removal of staging, destination or backups, even on error.
    /usr/bin/python3 -IB - <<'PY_CLEAN' || true
import os
name = '.cutfac-publish.lock'
if os.path.samestat(os.fstat(8), os.stat(name, dir_fd=7, follow_symlinks=False)):
    os.rmdir(name, dir_fd=7)
PY_CLEAN
}
trap cleanup EXIT
[ ! -L "$DEST" ] || die "refusing to replace a symlink at destination"
REPLACE=0
prefix=.cutfac-stage
if [ -e "$DEST" ]; then
    [ -d "$DEST" ] || die "refusing to replace a non-directory"
    exec 6<"$DEST"
    is_owned_cutfac_bundle "$DEST" || die "existing path is not a recognized Cutfac bundle"
    REPLACE=1
    prefix=.cutfac-backup
fi
STAGE_NAME="$(mktemp -d "$prefix.XXXXXX")" || die "cannot create staging directory"
[ ! -L "$STAGE_NAME" ] || die "unsafe staging directory"
cd -P -- "$STAGE_NAME" || die "unsafe staging directory"
exec 9<.
STAGE=.

if [ -z "$BINARY" ]; then
    printf '%s: building cutfac.main with Blood (offline, no local library path, db=%s)\n' "$PROG" "$DB_DIR" >&2
    # Always sync the store from the actual current sources first: a frozen
    # check on a stale store will not pick up edits, and the frozen build
    # below must verify the head this check accepted.
    if ! (cd "$REPO_ROOT" && env -u LIBRARY_PATH BLOOD_OFFLINE=1 "$BLOOD" check cutfac.main --db "$DB_DIR"); then
        die "Blood check failed; fix the workspace or pass --binary with an isolated build"
    fi
    if ! (cd "$REPO_ROOT" && env -u LIBRARY_PATH BLOOD_OFFLINE=1 "$BLOOD" build cutfac.main -o "$OUTPUT_DIR/$STAGE_NAME/cutfac-bin" --frozen --db "$DB_DIR"); then
        die "Blood build failed; fix the workspace or pass --binary with an isolated build"
    fi
    BIN_SRC="$STAGE/cutfac-bin"
    check_macho_arm64 "$BIN_SRC" "built binary"
fi
if [ "$MODE" = "release" ]; then
    [ "$(read_release_team_pin)" = "$RELEASE_TEAM_PIN" ] || die "RELEASE_TEAM_ID changed during the release build; refusing to package"
fi

# ---- minimum macOS version and Icon Composer icon --------------------------

# Accept exactly one deployment command, never a mixed-platform binary.
MIN_OS="$(/usr/bin/otool -l "$BIN_SRC" | awk '
    $1 == "cmd" {
        cmd = $2
        if (cmd == "LC_BUILD_VERSION" || cmd ~ /^LC_VERSION_MIN_/) commands++
    }
    cmd == "LC_BUILD_VERSION" && $1 == "platform" { platforms++; platform = $2 }
    cmd == "LC_BUILD_VERSION" && $1 == "minos" { modern++; version = $2 }
    cmd == "LC_VERSION_MIN_MACOSX" && $1 == "version" { legacy++; version = $2 }
    END {
        if (commands != 1 || !((modern == 1 && platforms == 1 && platform == "1") || legacy == 1)) exit 1
        print version
    }')" || die "expected exactly one macOS deployment command"
[[ "$MIN_OS" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || die "invalid minimum macOS version"

# Icon Composer compiles Liquid Glass for macOS 26 and flat fallbacks for older
# systems; never advertise a lower deployment target than the executable needs.
case "$MIN_OS" in
    1[0-3].*|1[0-3]|[0-9].*|[0-9]) ICON_TARGET="14.0" ;;
    *) ICON_TARGET="$MIN_OS" ;;
esac

# Dev builds get the original DEV badge as the front layer of a staged copy of
# the Icon Composer bundle (never mutating the source assets), mirroring the
# tried-and-true devIconManifest shape from the old desktop tooling: the first
# group's layers get {image-name:"dev.svg",name:"dev",glass:false} prepended
# and the badge SVG is copied to Assets/dev.svg.
ACTOOL_ICON="$ICON"
if [ "$MODE" = "dev" ]; then
    ICON_STAGE="$STAGE/icon.icon"
    cp -R "$ICON" "$ICON_STAGE" || die "cannot stage icon bundle"
    staged_symlink="$(find "$ICON_STAGE" -type l -print -quit)"
    [ -z "$staged_symlink" ] || die "staged icon contains a symlink"
    [ -d "$ICON_STAGE/Assets" ] && [ ! -L "$ICON_STAGE/Assets" ] || die "staged icon Assets is not a real directory"
    [ ! -L "$ICON_STAGE/Assets/dev.svg" ] || die "staged icon badge path is a symlink"
    cp "$DEV_BADGE" "$ICON_STAGE/Assets/dev.svg" || die "cannot add DEV badge to staged icon"
    chmod u+w "$ICON_STAGE/icon.json" || die "cannot make staged icon manifest writable"
    if ! /usr/bin/plutil -convert json -o /dev/null "$ICON_STAGE/icon.json" >/dev/null 2>&1; then
        die "icon manifest is not valid JSON"
    fi
    if ! /usr/bin/plutil -extract 'groups.0.layers' json -o /dev/null "$ICON_STAGE/icon.json" >/dev/null 2>&1; then
        die "icon manifest lacks groups[0].layers"
    fi
    if ! /usr/bin/plutil -insert 'groups.0.layers.0' -json '{"image-name":"dev.svg","name":"dev","glass":false}' "$ICON_STAGE/icon.json" >/dev/null 2>&1; then
        die "cannot prepend the DEV badge layer to the staged icon manifest"
    fi
    ACTOOL_ICON="$PWD/icon.icon"
fi

ICON_OUT="$STAGE/icon-out"
mkdir -p "$ICON_OUT"
if ! (cd "$REPO_ROOT" && xcrun actool \
    --compile "$OUTPUT_DIR/$STAGE_NAME/icon-out" \
    --platform macosx \
    --minimum-deployment-target "$ICON_TARGET" \
    --app-icon icon \
    --output-partial-info-plist "$OUTPUT_DIR/$STAGE_NAME/icon-out/partial-info.plist" \
    "$ACTOOL_ICON") > "$STAGE/actool.log" 2>&1; then
    cat "$STAGE/actool.log" >&2 || true
    die "actool failed to compile the icon bundle"
fi
[ -s "$ICON_OUT/icon.icns" ] || die "actool produced no icon.icns"
[ -s "$ICON_OUT/Assets.car" ] || die "actool produced no Assets.car"
/usr/bin/plutil -lint "$ICON_OUT/partial-info.plist" >/dev/null || die "actool produced an invalid partial Info.plist"
[ "$(/usr/bin/plutil -extract CFBundleIconFile raw -o - "$ICON_OUT/partial-info.plist" 2>/dev/null || true)" = "icon" ] || die "actool partial Info.plist does not name icon.icns"
[ "$(/usr/bin/plutil -extract CFBundleIconName raw -o - "$ICON_OUT/partial-info.plist" 2>/dev/null || true)" = "icon" ] || die "actool partial Info.plist does not name the icon asset"

# ---- assemble the bundle ---------------------------------------------------

APP="$STAGE/$APP_NAME.app"
CONTENTS="$APP/Contents"
RESOURCES="$CONTENTS/Resources"
EXE="$CONTENTS/MacOS/cutfac"

mkdir "$APP" "$CONTENTS" "$CONTENTS/MacOS" "$RESOURCES"
exec 5<"$APP"
/bin/bash "$SCRIPT_DIR/sample-assets.sh" stage "$RESOURCES" || die "invalid sample resources"

cp "$BIN_SRC" "$EXE"
chmod 755 "$EXE"

cp "$ICON_OUT/icon.icns" "$RESOURCES/icon.icns"
cp "$ICON_OUT/Assets.car" "$RESOURCES/Assets.car"
cp "$LICENSE_SRC" "$RESOURCES/LICENSE.txt"
mkdir "$RESOURCES/fonts"
cp "$FONT_SRC" "$RESOURCES/fonts/lucide.ttf"
cp "$FONT_LICENSE_SRC" "$RESOURCES/fonts/LICENSE-lucide.txt"
chmod 644 "$RESOURCES/icon.icns" "$RESOURCES/Assets.car" "$RESOURCES/LICENSE.txt"
chmod 644 "$RESOURCES/fonts/lucide.ttf" "$RESOURCES/fonts/LICENSE-lucide.txt"
printf 'APPL????' > "$CONTENTS/PkgInfo"

# ---- Info.plist ------------------------------------------------------------

if [ "$MODE" = "release" ] && [ "$REPORTING_FROM_STDIN" = "1" ]; then
    # One optional line from stdin only: never argv or environment. Read it
    # only after every release prerequisite has passed.
    IFS= read -r REPORTING_KEY || true
    REPORTING_KEY="${REPORTING_KEY%$'\r'}"
    case "$REPORTING_KEY" in
        *$'\t'*|*$'\r'*|*$'\n'*) die "--reporting-key-stdin must contain one printable line" ;;
    esac
fi

PLIST="$CONTENTS/Info.plist"
{
    cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>en</string>
	<key>CFBundleDisplayName</key>
	<string>$(xml_escape "$DISPLAY_NAME")</string>
	<key>CFBundleExecutable</key>
	<string>cutfac</string>
	<key>CFBundleIconFile</key>
	<string>icon</string>
	<key>CFBundleIconName</key>
	<string>icon</string>
	<key>CFBundleIdentifier</key>
	<string>$(xml_escape "$BUNDLE_ID")</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>$(xml_escape "$DISPLAY_NAME")</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>$(xml_escape "$VERSION")</string>
	<key>CFBundleVersion</key>
	<string>$(xml_escape "$BUILD_NUMBER")</string>
	<key>CFBundleSupportedPlatforms</key>
	<array>
		<string>MacOSX</string>
	</array>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleURLName</key>
			<string>$(xml_escape "$BUNDLE_ID")</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>cutfac</string>
			</array>
		</dict>
	</array>
	<key>LSApplicationCategoryType</key>
	<string>public.app-category.productivity</string>
	<key>LSMinimumSystemVersion</key>
	<string>$(xml_escape "$MIN_OS")</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSPrincipalClass</key>
	<string>NSApplication</string>
	<key>NSHumanReadableCopyright</key>
	<string>Copyright © Cutfac contributors</string>
	<key>NSMicrophoneUsageDescription</key>
	<string>Record your spoken request and turn it into editable text on this Mac.</string>
	<key>NSSpeechRecognitionUsageDescription</key>
	<string>Use on-device speech recognition to type your request.</string>
	<key>CutfacRelease</key>
	<${RELEASE_BOOL}/>
	<key>CutfacReleasedAt</key>
	<integer>${RELEASED_AT}</integer>
EOF
    if [ -n "$REPORTING_KEY" ]; then
        cat <<EOF
	<key>CutfacReportingKey</key>
	<string>$(xml_escape "$REPORTING_KEY")</string>
EOF
    fi
    cat <<EOF
</dict>
</plist>
EOF
} > "$PLIST"
unset REPORTING_KEY
/usr/bin/plutil -lint "$PLIST" >/dev/null || die "generated Info.plist is invalid"

# ---- sign and verify before replacing the destination ----------------------

SIGN_LOG="$STAGE/codesign.log"
if [ "$MODE" = "release" ]; then
    ENTITLEMENTS="$REPO_ROOT/build/cutfac.entitlements"
    [ -f "$ENTITLEMENTS" ] || die "release entitlements not found: $ENTITLEMENTS"
    if ! /usr/bin/codesign --force --options runtime --timestamp \
        --entitlements "$ENTITLEMENTS" --sign "$SIGN_IDENTITY" "$APP" >"$SIGN_LOG" 2>&1; then
        die "failed to sign app bundle"
    fi
else
    if ! /usr/bin/codesign --force --sign - --timestamp=none "$APP" >"$SIGN_LOG" 2>&1; then
        die "failed to ad-hoc sign app bundle"
    fi
fi

if [ "$MODE" = "release" ]; then
    if ! "$SCRIPT_DIR/verify-app.sh" "$APP" --mode release --id "$BUNDLE_ID" --version "$VERSION" --team "$RELEASE_TEAM_PIN"; then
        die "packaged bundle failed verification; nothing published"
    fi
else
    if ! "$SCRIPT_DIR/verify-app.sh" "$APP" --mode dev --id "$BUNDLE_ID" --version "$VERSION"; then
        die "packaged bundle failed verification; nothing published"
    fi
fi

# Darwin renameatx_np works relative to pinned directories. No mv nesting,
# clobber fallback or rollback by path. Keep the entire swapped-out bundle.
if [ "$REPLACE" = 1 ]; then
    is_owned_cutfac_bundle "$DEST" || die "destination changed during packaging"
fi
assert_no_symlink_components "$OUTPUT_DIR" "output directory"
/usr/bin/python3 -IB - "$OUTPUT_DIR" "$STAGE_NAME" "$APP_NAME.app" "$REPLACE" <<'PY_PUBLISH' || die "publication failed; preserving stage and any previous bundle"
import ctypes, os, stat, sys
_, output, stage, name, replace = sys.argv

def same(parent, child, fd):
    entry = os.stat(child, dir_fd=parent, follow_symlinks=False)
    if not stat.S_ISDIR(entry.st_mode) or not os.path.samestat(entry, os.fstat(fd)):
        sys.exit("publication directory changed")

def check():
    same(None, output, 7)
    same(7, '.cutfac-publish.lock', 8)
    same(7, stage, 9)
    same(None, '.', 9)

check()
same(9, name, 5)
if replace == '1':
    same(7, name, 6)
rename = ctypes.CDLL(None, use_errno=True).renameatx_np
RENAME_SWAP, RENAME_EXCL = 2, 4
if rename(9, os.fsencode(name), 7, os.fsencode(name), RENAME_SWAP if replace == '1' else RENAME_EXCL):
    sys.exit("atomic publication refused")
check()
same(7, name, 5)
if replace == '1':
    same(9, name, 6)

# Only discard known build products inside the pinned private working directory.
# Leave unexpected files (including custom icon files) for manual inspection.
for folder, files in [('icon.icon/Assets', ['back.svg','front.svg','mid.svg','glow.svg','dev.svg']),
                      ('icon.icon', ['icon.json']), ('icon-out', ['icon.icns','Assets.car','partial-info.plist']),
                      ('.', ['actool.log','codesign.log','cutfac-bin'])]:
    parent = 9
    try:
        for component in folder.split('/'):
            ancestor = parent
            parent = os.open(component, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        for file in files:
            try:
                info = os.stat(file, dir_fd=parent, follow_symlinks=False)
                if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid():
                    os.unlink(file, dir_fd=parent)
            except FileNotFoundError:
                pass
        if folder != '.':
            same(ancestor, component, parent)
            os.rmdir(component, dir_fd=ancestor)
    except FileNotFoundError:
        pass
    except OSError:
        print('packaging scratch retained', file=sys.stderr)
check()
if replace == '0' and not os.listdir(9):
    os.rmdir(stage, dir_fd=7)
PY_PUBLISH
if [ "$REPLACE" = 1 ]; then
    printf '  previous bundle preserved: %s/%s/%s.app\n' "$OUTPUT_DIR" "$STAGE_NAME" "$APP_NAME"
fi

printf '%s: packaged %s\n' "$PROG" "$DEST"
printf '  id: %s  version: %s (%s)  minimum macOS: %s  mode: %s\n' "$BUNDLE_ID" "$VERSION" "$BUILD_NUMBER" "$MIN_OS" "$MODE"
printf '  signature: %s\n' "$(if [ "$MODE" = "release" ]; then printf '%s' "$SIGN_IDENTITY"; else printf 'ad-hoc (-)'; fi)"
printf '  verify: %s/verify-app.sh %q\n' "$SCRIPT_DIR" "$DEST"
