#!/bin/bash
# Build-time only. Read the same closed catalog as cutfac.core; never expand
# paths from samples.json or copy a directory recursively.
set +x +a
unset REPORTING_KEY
set -euo pipefail
root="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
/usr/bin/python3 -IB - "$root" "$@" <<'PY'
import hashlib, os, re, stat, sys

def require(ok):
    if not ok:
        sys.exit("sample resources: catalog, layout or content mismatch")

def directory(parent, name):
    return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)

def open_path(path):
    fd = directory(None, "/" if path.startswith("/") else ".")
    for part in path.split("/"):
        require(part != "..")
        if part and part != ".":
            child = directory(fd, part)
            os.close(fd)
            fd = child
    return fd

def read(parent, name, size=None):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    require(size is None or info.st_size == size)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, "rb") as f:
        current = os.fstat(fd)
        require(os.path.samestat(info, current) and current.st_nlink == 1)
        return f.read(info.st_size + 1)

def main():
    _, root, action, resources = sys.argv
    require(action in ("stage", "verify"))
    repo = open_path(root)
    core = directory(directory(repo, "packages"), "core")
    catalog = read(core, "sample_catalog.blood").decode()
    pins = re.findall(r'"([^"]+)" => \.Some\(SampleAssetPin \{\s*size: (\d+),\s*sha256: "([0-9a-f]{64})",\s*\}\)', catalog)
    require(len(pins) == len(set(p[0] for p in pins)) == 23)
    allowed = (r'samples\.json|(?:bold|calm|playful)/(?:copy\.(?:en|ko)\.json|preview\.(?:en|ko)\.mp4)'
               r'|fonts/(?:[A-Za-z0-9-]+\.(?:otf|ttf)|OFL-[A-Za-z0-9-]+\.txt)')
    layout = {"": {"bold", "calm", "playful", "fonts"}, "bold": set(), "calm": set(), "playful": set(), "fonts": set()}
    for rel, _, _ in pins:
        require(re.fullmatch(allowed, rel))
        sub, name = os.path.split(rel)
        layout[sub].add(name)

    def tree(parent, create=False):
        if create:
            os.mkdir("samples", dir_fd=parent)
        dirs = {"": directory(parent, "samples")}
        for sub in layout:
            if sub:
                if create:
                    os.mkdir(sub, dir_fd=dirs[""])
                dirs[sub] = directory(dirs[""], sub)
        return dirs

    target = tree(open_path(resources), action == "stage")
    if action == "stage":
        source = tree(repo)
    for rel, size, digest in pins:
        sub, name = os.path.split(rel)
        if action == "stage":
            data = read(source[sub], name, int(size))
            require(hashlib.sha256(data).hexdigest() == digest)
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=target[sub])
            with os.fdopen(fd, "wb") as f:
                f.write(data)
        staged = read(target[sub], name, int(size))
        require(hashlib.sha256(staged).hexdigest() == digest)
        require(action != "stage" or staged == data)
    for sub, expected in layout.items():
        require(set(os.listdir(target[sub])) == expected)

try:
    main()
except (OSError, ValueError):
    sys.exit("sample resources: missing or unsafe input")
PY
