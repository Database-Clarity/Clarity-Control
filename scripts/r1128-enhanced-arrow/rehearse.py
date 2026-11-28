"""Rehearse and restage approved tooltip-only changes in a disposable local Git index."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile

parser = argparse.ArgumentParser()
parser.add_argument("scratch", type=Path)
parser.add_argument("head")
parser.add_argument("prefix")
parser.add_argument("plan", type=Path)
parser.add_argument("--approved-diff", type=Path)
parser.add_argument("--approved-diff-sha")
args = parser.parse_args()
scratch = args.scratch.resolve()
index = scratch / (args.prefix + ".index")
diff = scratch / (args.prefix + ".diff")
for target in (index, diff):
    if target.exists():
        raise SystemExit(f"Refusing existing artifact: {target}")

def git(*command, data=None):
    return subprocess.run(
        ["git", "-c", "core.autocrlf=false", f"--git-dir={scratch / 'editor.git'}", *command],
        input=data, check=True, stdout=subprocess.PIPE,
        env={**os.environ, "GIT_INDEX_FILE": str(index)},
    ).stdout

def sha256(raw):
    return hashlib.sha256(raw).hexdigest()

def blob_id(raw):
    return hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()

head = git("rev-parse", args.head).decode().strip()
def require_fresh_head():
    ref = git(
        "ls-remote", "--exit-code",
        "https://github.com/Database-Clarity/Live-Clarity-Database.git",
        "refs/heads/editor-data",
    ).decode().split()
    if ref != [head, "refs/heads/editor-data"]:
        raise SystemExit("Remote editor-data moved: discard and replan")

approved = None
if args.approved_diff is not None:
    approved = args.approved_diff.read_bytes()
    if sha256(approved) != args.approved_diff_sha:
        raise SystemExit("The approved patch must match its reviewed SHA-256")
    require_fresh_head()

tree = {}
for line in git("ls-tree", "-rz", head).split(b"\0"):
    if not line:
        continue
    spec, path = line.split(b"\t", 1)
    mode, kind, blob = spec.decode().split()
    if kind != "blob" or mode not in {"100644", "100755"}:
        raise SystemExit(f"Unexpected tree entry {line!r}")
    tree[path.decode()] = (mode, blob)

if args.approved_diff is None:
    backup = scratch / (args.prefix + "-pristine.tar")
    if backup.exists():
        raise SystemExit("Backup already exists")
    git("archive", "--format=tar", f"--output={backup}", head)
    restore = scratch / (args.prefix + "-restore")
    restore.mkdir()
    with tarfile.open(backup) as archive:
        archive.extractall(restore, filter="data")
    restored = {
        path.relative_to(restore).as_posix(): blob_id(path.read_bytes())
        for path in restore.rglob("*")
        if path.is_file()
    }
    mismatch = sorted(
        path for path in restored.keys() | tree.keys()
        if restored.get(path) != tree.get(path, (None, None))[1]
    )
    if mismatch:
        raise SystemExit(f"Restore did not reproduce {len(mismatch)} paths: {mismatch[:10]}")
    print(f"Restore verified: {len(restored)} files; archive SHA-256 {sha256(backup.read_bytes())}")

git("read-tree", head)
changes = json.loads(args.plan.read_bytes())["changes"]
updates = []
expected = set()
for row in changes:
    path = row["path"]
    hash_name = path.removeprefix("tooltips/").removesuffix(".json")
    if not hash_name.isdecimal() or path != f"tooltips/{hash_name}.json" or path in expected:
        raise SystemExit(f"Unexpected or duplicate path: {path}")
    expected.add(path)
    before = None if row["before"] is None else row["before"].encode()
    after = row["after"].encode()
    old = tree.get(path)
    if (None if old is None else old[1]) != (None if before is None else blob_id(before)):
        raise SystemExit(f"Before-image mismatch: {path}")
    if before == after:
        raise SystemExit(f"Empty change: {path}")
    blob = git("hash-object", "-w", "--stdin", data=after).decode().strip()
    if blob != blob_id(after):
        raise SystemExit(f"After-image mismatch: {path}")
    updates.append(f"{'100644' if old is None else old[0]} {blob}\t{path}\0".encode())
git("update-index", "-z", "--index-info", data=b"".join(updates))
changed = set(filter(None, git("diff", "--cached", "--name-only", "-z", head).decode().split("\0")))
if changed != expected:
    raise SystemExit("Staged path inventory mismatch")
patch = git("diff", "--cached", "--binary", "--no-ext-diff", "--no-color", head)
if approved is not None:
    if patch != approved:
        raise SystemExit("Staged diff differs from reviewed rehearsal")
    require_fresh_head()
with diff.open("xb") as output:
    output.write(patch)
print(f"Head {head}, staged diff SHA-256 {sha256(patch)}, {len(changes)} files")
print(f"Tree {git('write-tree').decode().strip()}")
