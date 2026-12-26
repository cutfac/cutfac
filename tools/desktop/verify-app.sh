#!/bin/bash
# Independently verify a packaged Cutfac .app bundle.
#
# Checks the native Mach-O executable (no wrapper, no old runtime, system-only
# dependencies, no external runtime libraries), Info.plist metadata, the Icon
# Composer icon outputs, developer-path leaks, and the ad-hoc code signature.
#
# Usage: tools/desktop/verify-app.sh APP [--mode dev|release] [--id ID] [--version V]

set +x +a
unset REPORTING_KEY
set -euo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/../.." && pwd -P)"
PROG="verify-app"

fail() {
    printf '%s: FAIL: %s\n' "$PROG" "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Usage: tools/desktop/verify-app.sh APP [options]

Options:
  --mode dev|release   Expected bundle metadata/signature kind (default: dev).
  --dev                Same as --mode dev.
  --release            Same as --mode release.
  --id ID              Expected CFBundleIdentifier (default: com.cutfac.app.dev
                       in dev mode, com.cutfac.app in release mode).
  --version V          Expected CFBundleShortVersionString.
  --team ID            Assert (never override) the release team source pin.
  -h, --help           Show this help.
EOF
}

MODE="dev"
EXPECT_ID=""
EXPECT_VERSION=""
EXPECT_TEAM=""
APP_ARG=""

while [ "$#" -gt 0 ]; do
    case "$1" in
        --mode)
            [ "$#" -ge 2 ] || fail "--mode needs a value"
            MODE="$2"
            shift 2
            ;;
        --dev)
            MODE="dev"
            shift
            ;;
        --release)
            MODE="release"
            shift
            ;;
        --id)
            [ "$#" -ge 2 ] || fail "--id needs a value"
            EXPECT_ID="$2"
            shift 2
            ;;
        --version)
            [ "$#" -ge 2 ] || fail "--version needs a value"
            EXPECT_VERSION="$2"
            shift 2
            ;;
        --team)
            [ "$#" -ge 2 ] || fail "--team needs a value"
            [ -z "$EXPECT_TEAM" ] && [ -n "$2" ] || fail "expected one nonempty --team"
            EXPECT_TEAM="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            fail "unknown option (try --help)"
            ;;
        *)
            [ -z "$APP_ARG" ] || fail "only one app bundle may be verified"
            APP_ARG="$1"
            shift
            ;;
    esac
done

case "$MODE" in
    dev|release) ;;
    *) fail "--mode must be dev or release" ;;
esac
if [ -z "$EXPECT_ID" ]; then
    if [ "$MODE" = "release" ]; then EXPECT_ID="com.cutfac.app"; else EXPECT_ID="com.cutfac.app.dev"; fi
fi
if [ "$MODE" = "release" ]; then
    [ "$EXPECT_ID" = com.cutfac.app ] || fail "unexpected release bundle ID"
    host_file="$REPO_ROOT/packages/desktop/host.blood"
    [ -f "$host_file" ] && [ ! -L "$host_file" ] || fail "missing release pin source"
    pin="$(sed -n 's/^pub const RELEASE_TEAM_ID: str = "\([^"]*\)"$/\1/p' "$host_file")"
    [[ "$pin" =~ ^[A-Z0-9]{10}$ ]] || fail "RELEASE_TEAM_ID is unconfigured or invalid"
    [ -z "$EXPECT_TEAM" ] || [ "$EXPECT_TEAM" = "$pin" ] || fail "--team conflicts with RELEASE_TEAM_ID"
    EXPECT_TEAM="$pin"
elif [ -n "$EXPECT_TEAM" ]; then
    fail "--team is only for release verification"
elif [ "$EXPECT_ID" != com.cutfac.app.dev ]; then
    fail "unexpected dev bundle ID"
fi

[ -n "$APP_ARG" ] || { usage >&2; fail "missing app bundle path"; }
APP_ARG="${APP_ARG%/}"
[ -n "$APP_ARG" ] || fail "missing app bundle path"
[ ! -L "$APP_ARG" ] || fail "app bundle path must not be a symlink"
[ -d "$APP_ARG" ] || fail "app bundle not found"
case "$APP_ARG" in
    *.app) ;;
    *) fail "app bundle path must end in .app" ;;
esac
APP="$(cd -P "$(dirname "$APP_ARG")" && pwd -P)/$(basename "$APP_ARG")"
[ ! -L "$APP" ] || fail "app bundle must not be a symlink"

CONTENTS="$APP/Contents"
PLIST="$CONTENTS/Info.plist"
EXE="$CONTENTS/MacOS/cutfac"
RESOURCES="$CONTENTS/Resources"
FRAMEWORKS="$CONTENTS/Frameworks"

TMP=""
cleanup() {
    if [ -n "$TMP" ] && [ -d "$TMP" ]; then
        case "$TMP" in
            */cutfac-verify.*) rm -rf -- "$TMP" ;;
        esac
    fi
}
trap cleanup EXIT

# ---- required layout --------------------------------------------------------

bundle_symlink="$(find "$APP" -type l -print -quit)"
[ -z "$bundle_symlink" ] || fail "bundle contains a symlink: ${bundle_symlink#"$APP"/}"

for path in \
    "$PLIST" \
    "$EXE" \
    "$RESOURCES/icon.icns" \
    "$RESOURCES/Assets.car" \
    "$RESOURCES/LICENSE.txt" \
    "$RESOURCES/fonts/lucide.ttf" \
    "$RESOURCES/fonts/LICENSE-lucide.txt"; do
    [ -f "$path" ] || fail "missing bundle file: ${path#"$APP"/}"
    [ ! -L "$path" ] || fail "bundle file must not be a symlink: ${path#"$APP"/}"
    [ -s "$path" ] || fail "bundle file is empty: ${path#"$APP"/}"
done
[ ! -L "$RESOURCES/fonts" ] && [ -d "$RESOURCES/fonts" ] || fail "Contents/Resources/fonts must be a real directory"
font_entries="$(find "$RESOURCES/fonts" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')"
[ "$font_entries" = "2" ] || fail "Contents/Resources/fonts must contain only lucide.ttf and LICENSE-lucide.txt"
REPO_FONT="$REPO_ROOT/packages/ui/assets/fonts/lucide.ttf"
REPO_FONT_LICENSE="$REPO_ROOT/packages/ui/assets/fonts/LICENSE-lucide.txt"
[ -f "$REPO_FONT" ] && [ ! -L "$REPO_FONT" ] || fail "missing checkout Lucide font source"
[ -f "$REPO_FONT_LICENSE" ] && [ ! -L "$REPO_FONT_LICENSE" ] || fail "missing checkout Lucide font license"
cmp -s "$RESOURCES/fonts/lucide.ttf" "$REPO_FONT" || fail "Contents/Resources/fonts/lucide.ttf differs from the checkout Lucide font"
cmp -s "$RESOURCES/fonts/LICENSE-lucide.txt" "$REPO_FONT_LICENSE" || fail "Contents/Resources/fonts/LICENSE-lucide.txt differs from the checkout Lucide license"
grep -q "ISC License" "$RESOURCES/fonts/LICENSE-lucide.txt" || fail "Lucide font license text is wrong"
[ -x "$EXE" ] || fail "Contents/MacOS/cutfac is not executable"
/bin/bash "$SCRIPT_DIR/sample-assets.sh" verify "$RESOURCES" || fail "invalid sample resources"

macos_entries="$(find "$CONTENTS/MacOS" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')"
[ "$macos_entries" = "1" ] || fail "Contents/MacOS must contain only the native cutfac executable (found $macos_entries entries)"

# ---- no old runtime, wrapper, or bundled external runtime ------------------

stray_runtime="$(find "$APP" \( \
    -name '*.asar' -o -name 'app.asar*' -o -name '*.js' -o -name '*.mjs' \
    -o -name '*.cjs' -o -name '*.node' -o -name 'node_modules' \
    -o -name 'Electron Framework.framework' -o -name 'Electron' \
    -o -name 'Electron Helper*.app' -o -name '*.pak' -o -name 'snapshot_blob.bin' \
    -o -name 'icudtl.dat' -o -name 'v8_context_snapshot.bin' \
    \) -print -quit)"
[ -z "$stray_runtime" ] || fail "bundle contains old runtime/JavaScript files: ${stray_runtime#"$APP"/}"
for path in "$CONTENTS/MacOS/Electron" "$CONTENTS/Resources/app" "$CONTENTS/Resources/app.asar"; do
    [ ! -e "$path" ] || fail "bundle contains old runtime path: ${path#"$APP"/}"
done

if [ -e "$FRAMEWORKS" ] || [ -L "$FRAMEWORKS" ]; then
    fail "bundle carries a Contents/Frameworks directory; packaging expects system-only dependencies"
fi
bundled_libs="$(find "$APP" \( -name '*.dylib' -o -name '*.framework' -o -name '*.so' -o -name '*.bundle' \) -print | wc -l | tr -d ' ')"
[ "$bundled_libs" = "0" ] || fail "bundle carries $bundled_libs bundled dynamic library/framework file(s); packaging expects system-only dependencies"

# ---- native executable ------------------------------------------------------

exe_kind="$(/usr/bin/file -b "$EXE")" || fail "cannot inspect Contents/MacOS/cutfac"
case "$exe_kind" in
    *Mach-O*executable*) ;;
    *) fail "Contents/MacOS/cutfac is not a Mach-O executable ($exe_kind)" ;;
esac
case "$exe_kind" in
    *script*|*text*) fail "Contents/MacOS/cutfac is a script/wrapper, not a native binary ($exe_kind)" ;;
esac
exe_archs="$(/usr/bin/lipo -archs "$EXE" 2>/dev/null || true)"
[ "$exe_archs" = "arm64" ] || fail "Contents/MacOS/cutfac must be an arm64-only thin Mach-O (got: ${exe_archs:-unknown})"

# Accept exactly one deployment command, never a mixed-platform binary.
exe_min_os="$(/usr/bin/otool -l "$EXE" | awk '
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
    }')" || fail "expected exactly one macOS deployment command"
[[ "$exe_min_os" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || fail "invalid minimum macOS version"

# ---- system-only dependencies: no external runtime -------------------------

dep_count=0
dependencies="$(/usr/bin/otool -L "$EXE" | tail -n +2)" || fail "cannot inspect dependencies"
while IFS= read -r dep; do
    dep="${dep#$'\t'}"
    dep="${dep% (compatibility version *}"
    case "$dep/" in
        */../*|*/./*|*//*|*[[:cntrl:]]*) fail "noncanonical dependency path" ;;
    esac
    dep_count=$((dep_count + 1))
    case "$dep" in
        /usr/lib/*|/System/Library/*) ;;
        @*|/*)
            case "$dep" in
                /opt/homebrew/*|/usr/local/*|/Users/*|/private/var/*)
                    fail "executable depends on a non-system external runtime library: $dep"
                    ;;
                @*) fail "executable depends on a non-system external runtime library ($dep); only macOS system paths are allowed" ;;
                *) fail "executable depends on a library outside /usr/lib and /System/Library: $dep" ;;
            esac
            ;;
        *) fail "executable depends on a non-system external runtime library: $dep" ;;
    esac
done <<< "$dependencies"
[ "$dep_count" -ge 1 ] || fail "could not read the executable's dynamic library dependencies"

rpaths="$(/usr/bin/otool -l "$EXE" | awk '/cmd LC_RPATH/{f=1} f && $1=="path"{print $2; f=0}')"
[ -z "$rpaths" ] || fail "executable carries LC_RPATH entries; packaging expects no runtime library search paths: $rpaths"

if ! grep -q "GNU AFFERO GENERAL PUBLIC LICENSE" "$RESOURCES/LICENSE.txt"; then
    fail "Contents/Resources/LICENSE.txt is not the project AGPL license text"
fi

# ---- Info.plist -------------------------------------------------------------

/usr/bin/plutil -lint "$PLIST" >/dev/null || fail "Info.plist is not a valid property list"

plist_raw() {
    local value
    value="$(/usr/bin/plutil -extract "$1" raw -o - "$PLIST" 2>/dev/null)" || return 1
    printf '%s' "$value"
}
plist_xml() {
    /usr/bin/plutil -extract "$1" xml1 -o - "$PLIST" 2>/dev/null
}
expect_string() {
    local key="$1" expected="$2" actual
    actual="$(plist_raw "$key")" || fail "Info.plist is missing string key $key"
    [ "$actual" = "$expected" ] || fail "Info.plist $key does not match"
}

expect_string CFBundleExecutable "cutfac"
expect_string CFBundleIdentifier "$EXPECT_ID"
expect_string CFBundlePackageType "APPL"
expect_string CFBundleIconFile "icon"
expect_string CFBundleIconName "icon"
expect_string CFBundleInfoDictionaryVersion "6.0"
expect_string NSMicrophoneUsageDescription "Record your spoken request and turn it into editable text on this Mac."
expect_string NSSpeechRecognitionUsageDescription "Use on-device speech recognition to type your request."

url_scheme="$(plist_raw CFBundleURLTypes.0.CFBundleURLSchemes.0)" || fail "Info.plist is missing CFBundleURLTypes[0].CFBundleURLSchemes[0]"
[ "$url_scheme" = "cutfac" ] || fail "Info.plist URL scheme is '$url_scheme', expected 'cutfac'"
url_name="$(plist_raw CFBundleURLTypes.0.CFBundleURLName)" || fail "Info.plist is missing CFBundleURLTypes[0].CFBundleURLName"
[ "$url_name" = "$EXPECT_ID" ] || fail "Info.plist URL name is '$url_name', expected '$EXPECT_ID'"
if plist_raw CFBundleURLTypes.1.CFBundleURLSchemes.0 >/dev/null 2>&1; then
    fail "Info.plist carries an unexpected second CFBundleURLTypes entry"
fi

short_version="$(plist_raw CFBundleShortVersionString)" || fail "Info.plist is missing CFBundleShortVersionString"
[ -n "$short_version" ] || fail "Info.plist CFBundleShortVersionString is empty"
if [ -n "$EXPECT_VERSION" ] && [ "$short_version" != "$EXPECT_VERSION" ]; then
    fail "Info.plist CFBundleShortVersionString does not match"
fi
if [ "$MODE" = release ]; then
    [[ "$short_version" =~ ^(0|[1-9][0-9]{0,9})(\.(0|[1-9][0-9]{0,9})){2}$ ]] || fail "release version must be canonical X.Y.Z"
fi

build_version="$(plist_raw CFBundleVersion)" || fail "Info.plist is missing CFBundleVersion"
if ! [[ "$build_version" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
    fail "Info.plist CFBundleVersion is not 1-3 dot-separated integers: $build_version"
fi

display_name="$(plist_raw CFBundleDisplayName)" || fail "Info.plist is missing CFBundleDisplayName"
[ -n "$display_name" ] || fail "Info.plist CFBundleDisplayName is empty"
bundle_name="$(plist_raw CFBundleName)" || fail "Info.plist is missing CFBundleName"
[ -n "$bundle_name" ] || fail "Info.plist CFBundleName is empty"

minimum_os="$(plist_raw LSMinimumSystemVersion)" || fail "Info.plist is missing LSMinimumSystemVersion"
[ "$minimum_os" = "$exe_min_os" ] || fail "Info.plist LSMinimumSystemVersion '$minimum_os' does not match executable minos '$exe_min_os'"

[ "$(/usr/bin/plutil -extract CFBundleSupportedPlatforms raw -expect array -o - "$PLIST")" = 1 ] || fail "expected one supported platform"
expect_string CFBundleSupportedPlatforms.0 MacOSX

release_xml="$(plist_xml CutfacRelease)" || fail "Info.plist is missing CutfacRelease"
case "$release_xml" in
    *"<true/>"*) release_bool="true" ;;
    *"<false/>"*) release_bool="false" ;;
    *) fail "Info.plist CutfacRelease is not a boolean" ;;
esac
if [ "$MODE" = "dev" ]; then
    [ "$release_bool" = "false" ] || fail "dev bundle must have CutfacRelease=false"
else
    [ "$release_bool" = "true" ] || fail "release bundle must have CutfacRelease=true"
fi

released_xml="$(plist_xml CutfacReleasedAt)" || fail "Info.plist is missing CutfacReleasedAt"
if ! grep -q '<integer>' <<< "$released_xml"; then
    fail "Info.plist CutfacReleasedAt is not an integer"
fi
released_at="$(plist_raw CutfacReleasedAt)" || fail "Info.plist CutfacReleasedAt is unreadable"
case "$released_at" in
    ''|*[!0-9]*) fail "Info.plist CutfacReleasedAt is not a non-negative integer: $released_at" ;;
esac
if [ "$MODE" = "dev" ]; then
    [ "$released_at" = "0" ] || fail "dev bundle must have CutfacReleasedAt=0 (got $released_at)"
else
    [ "$released_at" -ge 1000000000000 ] || fail "release bundle CutfacReleasedAt must be unix milliseconds: $released_at"
    now_ms="$(( $(date +%s) * 1000 ))"
    [ "$released_at" -le "$(( now_ms + 60000 ))" ] || fail "release bundle CutfacReleasedAt is in the future: $released_at"
fi

if [ "$MODE" = "dev" ]; then
    if /usr/bin/plutil -extract CutfacReportingKey xml1 -o /dev/null "$PLIST" >/dev/null 2>&1; then
        fail "dev bundle must not carry CutfacReportingKey"
    fi
else
    if /usr/bin/plutil -extract CutfacReportingKey xml1 -o /dev/null "$PLIST" >/dev/null 2>&1; then
        if ! /usr/bin/plutil -extract CutfacReportingKey raw -expect string -o /dev/null "$PLIST" >/dev/null 2>&1; then
            fail "Info.plist CutfacReportingKey is not a string"
        fi
        if /usr/bin/plutil -extract CutfacReportingKey xml1 -expect string -o - "$PLIST" 2>/dev/null | grep -q '<string></string>'; then
            fail "Info.plist CutfacReportingKey is empty"
        fi
    fi
fi

# ---- icon outputs -----------------------------------------------------------

TMP="$(mktemp -d "${TMPDIR:-/tmp}/cutfac-verify.XXXXXX")" || fail "cannot create temporary directory for icon verification"
if ! /usr/bin/iconutil -c iconset -o "$TMP/icon.iconset" "$RESOURCES/icon.icns" >/dev/null 2>&1; then
    fail "Contents/Resources/icon.icns cannot be converted to an iconset"
fi
icon_pngs="$(find "$TMP/icon.iconset" -maxdepth 1 -type f -name 'icon_*.png' | wc -l | tr -d ' ')"
[ "$icon_pngs" -ge 4 ] || fail "icon.icns contains only $icon_pngs PNG representations (expected at least 4)"
[ "$(wc -c < "$RESOURCES/Assets.car" | tr -d ' ')" -gt 1024 ] || fail "Assets.car is too small to be an actool asset catalog"

# ---- no developer paths -----------------------------------------------------

# /opt/homebrew is rejected everywhere except the exact public runtime CLI
# search locations the app legitimately uses to find agent CLIs:
#   /opt/homebrew/bin itself (end, ':', or a single trailing '/' directory
#   prefix) and the explicit candidates /opt/homebrew/bin/claude,
#   /opt/homebrew/bin/codex, or the literal /opt/homebrew/bin/$name template,
#   each only at end or before ':'. Codex.dylib, claude/../..., other names,
#   Cellar, opt, lib and any other /opt/homebrew path fail.
has_disallowed_homebrew_path() {
    awk '
        {
            line = $0
            start = 1
            while (start <= length(line)) {
                rel = index(substr(line, start), "/opt/homebrew")
                if (rel == 0) break
                pos = start + rel - 1
                rest = substr(line, pos)
                after = substr(rest, length("/opt/homebrew/bin") + 1)
                allowed = 0
                if (substr(rest, 1, length("/opt/homebrew/bin")) == "/opt/homebrew/bin") {
                    if (after == "" || after == "/" || after ~ /^:/) {
                        allowed = 1
                    } else if (after ~ /^\/(claude|codex)(:|$)/) {
                        allowed = 1
                    } else if (after ~ /^\/(\$name|\$\{name\})(:|$)/) {
                        allowed = 1
                    }
                }
                if (!allowed) bad = 1
                start = pos + length("/opt/homebrew")
            }
        }
        END { exit bad ? 0 : 1 }
    '
}

has_disallowed_var_folders_path() {
    awk '
        {
            if ($0 == "/var/folders" || $0 == "/var/folders/" ||
                $0 == "/private/var/folders" || $0 == "/private/var/folders/") {
                next
            }
            if (index($0, "/private/var/folders") > 0 || index($0, "/var/folders") > 0) {
                bad = 1
            }
        }
        END { exit bad ? 0 : 1 }
    '
}

check_no_developer_paths_text() {
    local text="$1" label="$2" needle
    for needle in "/opt/homebrew" "/usr/local/Cellar" "/Users/" "$REPO_ROOT" "/private/var/folders" "/var/folders" "/Library/Developer" "/Applications/Xcode"; do
        if grep -F -q -e "$needle" <<< "$text"; then
            fail "$label contains a developer path ('$needle')"
        fi
    done
    if [ -n "${HOME:-}" ]; then
        case "$HOME" in
            /|/Users|/var|/private|/tmp)
                ;;
            *)
                if grep -F -q -e "$HOME" <<< "$text"; then
                    fail "$label contains the current home path"
                fi
                ;;
        esac
    fi
}

check_no_developer_paths_binary() {
    local file="$1" label="$2" needle strings_out
    strings_out="$(/usr/bin/strings -a "$file")" || fail "cannot read strings from $label"
    for needle in "/usr/local/Cellar" "/Users/" "$REPO_ROOT" "/Library/Developer" "/Applications/Xcode"; do
        if grep -F -q -e "$needle" <<< "$strings_out"; then
            fail "$label contains a developer path ('$needle')"
        fi
    done
    if grep -F -q -e "/var/folders" <<< "$strings_out"; then
        if has_disallowed_var_folders_path <<< "$strings_out"; then
            fail "$label contains a developer path ('/var/folders') outside the known runtime temp-folder prefixes"
        fi
    fi
    if grep -F -q -e "/opt/homebrew" <<< "$strings_out"; then
        if has_disallowed_homebrew_path <<< "$strings_out"; then
            fail "$label contains a developer path ('/opt/homebrew') outside the known runtime CLI search paths"
        fi
    fi
    if [ -n "${HOME:-}" ]; then
        case "$HOME" in
            /|/Users|/var|/private|/tmp)
                ;;
            *)
                if grep -F -q -e "$HOME" <<< "$strings_out"; then
                    fail "$label contains the current home path"
                fi
                ;;
        esac
    fi
}

check_no_developer_paths_text "$(cat "$PLIST")" "Info.plist"
check_no_developer_paths_binary "$EXE" "Contents/MacOS/cutfac"
check_no_developer_paths_text "$(/usr/bin/otool -l "$EXE" | tail -n +2)" "executable load commands"

# ---- code signature ---------------------------------------------------------

app_sig="$(/usr/bin/codesign -dv --verbose=4 "$APP" 2>&1)" || fail "app bundle is not signed"
if ! grep -F -x -q "Identifier=$EXPECT_ID" <<< "$app_sig"; then
    fail "code signature identifier does not match CFBundleIdentifier '$EXPECT_ID'"
fi

if [ "$MODE" = "dev" ]; then
    grep -F -x -q "Signature=adhoc" <<< "$app_sig" || fail "dev app bundle is not ad-hoc signed"
    if grep -q '^Authority=' <<< "$app_sig"; then
        fail "dev app bundle carries a signing authority; expected ad-hoc only"
    fi
else
    requirement="identifier \"com.cutfac.app\" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$EXPECT_TEAM\""
    /usr/bin/codesign --verify --strict -R="$requirement" "$APP" >/dev/null 2>&1 || fail "signature does not meet the pinned Apple Developer ID Application requirement"
    grep -q '^Authority=Developer ID Application' <<< "$app_sig" || fail "release app bundle is not signed by a Developer ID Application identity"
    grep -F -x -q "TeamIdentifier=$EXPECT_TEAM" <<< "$app_sig" || fail "release app bundle TeamIdentifier does not match expected Team ID '$EXPECT_TEAM'"
    if grep -q '^Signature=adhoc' <<< "$app_sig"; then
        fail "release app bundle is ad-hoc signed"
    fi
fi

if ! /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP" >/dev/null 2>&1; then
    fail "codesign --verify --deep --strict rejected the app bundle"
fi

printf '%s: OK %s\n' "$PROG" "$APP"
printf '  id=%s version=%s (%s) arch=%s minos=%s mode=%s deps=%s(system-only) signature=%s\n' \
    "$EXPECT_ID" "$short_version" "$build_version" "$exe_archs" "$minimum_os" "$MODE" "$dep_count" \
    "$(if [ "$MODE" = "dev" ]; then printf 'ad-hoc'; else printf 'Developer ID'; fi)"
