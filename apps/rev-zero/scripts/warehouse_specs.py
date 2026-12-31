#!/usr/bin/env python3
"""Takes the models of the parts warehouse over from the folder they are worked out in.

    scripts/warehouse_specs.py <folder>            writes specs/warehouse and specs/warehouse-lean
    scripts/warehouse_specs.py --check <folder>    says what would change, and writes nothing

The folder holds `lean/`, `tla/` and an `expected.json` with the order of the Lean modules (`lean.modules`), the axioms
they may rest on (`lean.axioms`), what TLC says of each configuration (`tlc`, and `tlc_long` for the long ones) and, where
there are any, the runs that nobody finished (`tlc_open`), which stay out. Every file is copied as it is, except that "the
charter" in a comment becomes "the app". So whatever the app's runner asks for is asked of the folder: the first module and
the namespace have one name, and a configuration is called `<Module>.<scenario>.cfg`.

A run that passes is `nightly` and one that fails `pr`, unless the app's own `expected.json` already says otherwise. That
tier, the memory a run may take and its reference are kept.

After that, bring the README.md of both folders up to date, which this checks, and run `scripts/specs.sh`.
"""
import json
import re
import sys
from pathlib import Path

SPECS = Path(__file__).resolve().parent.parent / "specs"


def taken(path):
    """A file as it stands in the app."""
    return re.sub(rb"\b([Tt]he|[Tt]his) charter\b", rb"\1 app", path.read_bytes())


def lean(source, expected):
    """The files of specs/warehouse-lean, by name."""
    modules = expected["lean"]["modules"]
    files = {f"{name}.lean": taken(source / "lean" / f"{name}.lean") for name in modules}
    for name in sorted({path.name for path in (source / "lean").glob("*.lean")} - set(files)):
        sys.exit(f"lean/{name} is in no list of expected.json.")
    for name, text in files.items():
        if re.findall(r"^namespace (\S+)", text.decode(), re.M) != [modules[0]]:
            sys.exit(f"lean/{name}: the runner looks for theorems in the namespace {modules[0]}, the name of the first module.")
    files["lean-toolchain"] = (source / "lean" / "lean-toolchain").read_bytes()
    entry = {"modules": modules, "axioms": expected["lean"]["axioms"], "oracle": ""}
    files["expected.json"] = written({"lean": entry})
    return files


def tla(source, expected, before):
    """The files of specs/warehouse, by name."""
    files = {path.name: taken(path) for path in sorted((source / "tla").glob("*.tla"))}
    configs = {}
    verdicts = {**expected.get("tlc", {}), **expected.get("tlc_long", {})}
    for path in sorted((source / "tla").glob("*.cfg")):
        name = path.name
        if {name, path.stem} & set(expected.get("tlc_open", {})):
            continue
        module, _, scenario = path.stem.partition(".")
        if f"{module}.tla" not in files or not scenario:
            sys.exit(f"tla/{name}: a configuration is called <Module>.<scenario>.cfg.")
        files[name] = taken(path)
        known = before.get(name, {})
        verdict = verdicts.get(name, verdicts.get(path.stem, ""))
        broken = re.search(r"(\S+) is violated", verdict)
        if broken:
            entry = {"tier": "pr", "expect": {"violated": broken[1]}, "kind": "witness"}
        elif verdict.startswith("No error"):
            entry = {"tier": "nightly", "expect": "pass"}
        else:
            sys.exit(f"tla/{name}: expected.json does not say how this run ends.")
        entry["tier"] = known.get("tier", entry["tier"])
        entry["ref"] = known.get("ref", "README.md")
        if "heapGigabytes" in known:
            entry["heapGigabytes"] = known["heapGigabytes"]
        configs[name] = entry
    files["expected.json"] = written({"configs": configs})
    return files


def written(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def main(arguments):
    check = "--check" in arguments
    folders = [argument for argument in arguments if argument != "--check"]
    if len(folders) != 1:
        sys.exit(__doc__)
    source = Path(folders[0])
    expected = json.loads((source / "expected.json").read_text(encoding="utf-8"))
    record = SPECS / "warehouse" / "expected.json"
    before = json.loads(record.read_text(encoding="utf-8"))["configs"] if record.exists() else {}
    changed = 0
    for folder, files in (("warehouse-lean", lean(source, expected)), ("warehouse", tla(source, expected, before))):
        target = SPECS / folder
        target.mkdir(exist_ok=True)
        there = {path.name for path in target.iterdir()} - {"README.md"}
        for name in sorted(there | set(files)):
            old = (target / name).read_bytes() if name in there else None
            if old == files.get(name) or name == "expected.json" and old and json.loads(old) == json.loads(files[name]):
                continue
            changed += 1
            print(f"{'gone   ' if name not in files else 'new    ' if old is None else 'changed'} specs/{folder}/{name}")
            if check:
                continue
            if name in files:
                (target / name).write_bytes(files[name])
            else:
                (target / name).unlink()
        readme = target / "README.md"
        text = readme.read_text(encoding="utf-8") if readme.exists() else ""
        named = {name.removesuffix(".cfg").removesuffix(".lean") for name in files if name.endswith((".cfg", ".lean"))}
        for name in sorted(name for name in named if f"`{name.split('.', 1)[-1]}`" not in text):
            changed += 1
            print(f"missing specs/{folder}/README.md does not name `{name.split('.', 1)[-1]}`")
    print(f"{changed} to settle." if changed else "Nothing differs.")
    sys.exit(1 if check and changed else 0)


if __name__ == "__main__":
    main(sys.argv[1:])
