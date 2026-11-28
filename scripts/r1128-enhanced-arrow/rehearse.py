"""Rehearse and restage an exact reviewed tooltip-only Git tree."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def blob_id(raw):
    return hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()


def write_new(path, data):
    with path.open("xb") as output:
        output.write(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("scratch", type=Path)
    parser.add_argument("head")
    parser.add_argument("prefix")
    parser.add_argument("plan", type=Path)
    parser.add_argument("proof", type=Path)
    parser.add_argument("--approval", type=Path)
    parser.add_argument("--approval-sha")
    args = parser.parse_args()
    scratch = args.scratch.resolve()
    head = args.head
    if not re.fullmatch(r"[a-f0-9]{40}", head):
        raise SystemExit("Expected a full reviewed editor-data commit")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]*", args.prefix):
        raise SystemExit("Invalid artifact prefix")
    prefix = scratch / args.prefix
    index = prefix.with_suffix(".index")
    diff = prefix.with_suffix(".diff")
    receipt = prefix.with_suffix(".approval.json")
    backup = scratch / (prefix.name + "-pristine.tar")
    restore = scratch / (prefix.name + "-restore")
    for target in (index, diff, receipt, backup, restore):
        if target.exists():
            raise SystemExit(f"Refusing existing artifact: {target}")

    raw_plan = args.plan.read_bytes()
    raw_proof = args.proof.read_bytes()
    proof = json.loads(raw_proof)
    plan_sha = sha256(raw_plan)
    proof_sha = sha256(raw_proof)
    if (
        proof["dataHead"] != head or proof["planSha256"] != plan_sha
        or not proof["outputs"] or not all(row["identical"] for row in proof["outputs"].values())
    ):
        raise SystemExit("Consumer proof does not pass for this plan and parent")

    approved = None
    if args.approval is not None:
        raw_approval = args.approval.read_bytes()
        if sha256(raw_approval) != args.approval_sha:
            raise SystemExit("Approval does not match the reviewed receipt SHA-256")
        approved = json.loads(raw_approval)
        if (approved["head"], approved["planSha256"], approved["proofSha256"]) != (
            head, plan_sha, proof_sha,
        ):
            raise SystemExit("Approval is for another parent, plan, or proof")
        original_backup = args.approval.with_name(
            args.approval.name.removesuffix(".approval.json") + "-pristine.tar"
        )
        if sha256(original_backup.read_bytes()) != approved["backupSha256"]:
            raise SystemExit("Approved pristine backup digest differs")
    elif args.approval_sha is not None:
        raise SystemExit("An approval SHA requires its receipt")

    with tempfile.TemporaryDirectory(prefix="staging-", dir=scratch) as temp:
        private = Path(temp) / "index"

        def git(*command, data=None):
            return subprocess.run(
                ["git", "-c", "core.autocrlf=false", f"--git-dir={scratch / 'editor.git'}", *command],
                input=data, check=True, stdout=subprocess.PIPE,
                env={**os.environ, "GIT_INDEX_FILE": str(private)},
            ).stdout

        def require_fresh_head():
            ref = git(
                "ls-remote", "--exit-code",
                "https://github.com/Database-Clarity/Live-Clarity-Database.git",
                "refs/heads/editor-data",
            ).decode().split()
            if ref != [head, "refs/heads/editor-data"]:
                raise SystemExit("Remote editor-data moved: discard and replan")

        require_fresh_head()
        tree = {}
        for line in filter(None, git("ls-tree", "-rz", head).split(b"\0")):
            spec, path = line.split(b"\t", 1)
            mode, kind, blob = spec.decode().split()
            if kind != "blob" or mode not in {"100644", "100755"}:
                raise SystemExit(f"Unexpected tree entry {line!r}")
            tree[path.decode()] = (mode, blob)

        git("read-tree", head)
        updates = []
        expected = set()
        for row in json.loads(raw_plan)["changes"]:
            path = row["path"]
            if not re.fullmatch(r"tooltips/(?:0|[1-9][0-9]*)\.json", path) or path in expected:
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
        if not changed or changed != expected:
            raise SystemExit("Staged path inventory mismatch")
        patch = git("diff", "--cached", "--binary", "--no-ext-diff", "--no-color", head)
        patch_sha = sha256(patch)
        tree_id = git("write-tree").decode().strip()

        if approved:
            if (patch_sha, tree_id) != (approved["diffSha256"], approved["tree"]):
                raise SystemExit("Staged patch or tree differs from reviewed rehearsal")
        else:
            git("archive", "--format=tar", f"--output={backup}", head)
            restore.mkdir()
            with tarfile.open(backup) as archive:
                archive.extractall(restore, filter="data")
            restored = {
                path.relative_to(restore).as_posix(): blob_id(path.read_bytes())
                for path in restore.rglob("*") if path.is_file()
            }
            if restored != {path: entry[1] for path, entry in tree.items()}:
                raise SystemExit("Restore did not reproduce the pristine Git tree")
            backup_sha = sha256(backup.read_bytes())
            print(f"Restore verified: {len(restored)} files; archive SHA-256 {backup_sha}")
        require_fresh_head()
        # Rejected attempts never expose a named index or a reviewable patch.
        write_new(diff, patch)
        os.link(private, index)
        if not approved:
            approval_bytes = (
                json.dumps({
                    "head": head, "planSha256": plan_sha, "proofSha256": proof_sha,
                    "diffSha256": patch_sha, "tree": tree_id, "backupSha256": backup_sha,
                }, sort_keys=True, indent=2) + "\n"
            ).encode()
            write_new(receipt, approval_bytes)
            print(f"Approval receipt SHA-256 {sha256(approval_bytes)}")
        print(f"Head {head}; staged diff SHA-256 {patch_sha}; {len(changed)} files; tree {tree_id}")


if __name__ == "__main__":
    main()
