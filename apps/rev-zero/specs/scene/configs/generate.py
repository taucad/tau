#!/usr/bin/env python3
"""Writes every configuration of the six scene models, and expected.json, from the tables beside this file.

Usage: python3 specs/scene/configs/generate.py            (from apps/rev-zero; needs nothing but Python 3)
       python3 specs/scene/configs/generate.py --check    writes nothing and fails when a file differs

A table holds `check` (what a passing run checks), `base` (the constants) and `configs`: for each configuration,
what differs from `base`. There, `ref` says what a passing run covers, `tier` is `nightly` for a long run, `heap`
is the gigabytes TLC gets where a run of millions of states outgrows the one it has, and a `mistake-*` entry names
in `check` the one property it must violate. Edit a table, run this, then
`scripts/specs.sh`. Nothing else writes the .cfg files or expected.json, and `scripts/specs.sh` runs the check
first, so a file changed by hand, a table changed without running this and a configuration no table gives all fail.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)


def named(values):
    return "{" + ", ".join(str(v) for v in values) + "}"


def history(c):
    lines = [f"  {x} = {x}" for x in c["devices"] + c["regs"]]
    lines += [f"  Devices = {named(c['devices'])}", f"  Regs = {named(c['regs'])}"]
    numbers = ["MaxReqs", "MaxEvents", "MaxUndo", "MaxRedo", "MaxRewind", "MaxCrashes", "MaxRestores"]
    switches = ["Admission", "Winner", "Marks", "Restart", "Steps", "Parents", "Early", "Fresh", "Back", "Scope",
                "HashOrder"]
    return lines, numbers, switches


def commit(c):
    lines = ["  person = person"]
    lines += [f"  {x} = {x}" for x in c["admins"] + c["builders"] + c["viewers"] + c["regs"] + c["views"]]
    lines += ["  Person = person", f"  Admins = {named(c['admins'])}", f"  Builders = {named(c['builders'])}",
              f"  Viewers = {named(c['viewers'])}", f"  Regs = {named(c['regs'])}", f"  Views = {named(c['views'])}",
              "  Main = main"]
    numbers = ["MaxEvents", "MaxProposals", "MaxGrants", "MaxBacks", "MaxDrafts"]
    switches = ["Check", "Target", "Stale", "Grants", "Adoption", "Closing", "Insist", "Back", "Drafts", "Screen"]
    return lines, numbers, switches


def display(c):
    lines = [f"  {x} = {x}" for x in c["views"] + c["keys"] + c["places"]]
    lines += [f"  Surfaces = {named(c['views'])}", "  Front = screen", f"  Cameras = {named(c['cameras'])}",
              f"  Items = {named(c['items'])}", f"  Keys = {named(c['keys'])}", f"  Places = {named(c['places'])}",
              f"  Fails = {named(c['fails'])}"]
    numbers = ["Workers", "MaxTurns", "MaxShots", "MaxEvictions", "MaxMisfits"]
    switches = ["Match", "Place", "Deliver", "Jobs", "Free", "Shoot", "Pin", "Serve", "Morph", "Reuse", "Lanes",
                "Queue", "Fail", "Tell", "Lens", "Failure", "Fade"]
    return lines, numbers, switches


def jobs(c):
    lines = [f"  Lanes = {named(c['lanes'])}"]
    return lines, ["MaxMoves"], ["Hand", "Follow", "Pick", "Failed"]


def parts(c):
    lines = [f"  Lanes = {named(c['lanes'])}", f"  Second = {named(c['second'])}",
             f"  Shapes = {named(named(s) for s in c['shapes'])}",
             f"  Broken = {named(c['broken'])}"]
    return lines, ["MaxTurns", "MaxEvictions", "MaxPassing", "MaxArrivals"], [
        "Cards", "Frees", "Told", "GiveUp", "Handout", "AfterFailure", "Blame", "Makes", "AtFailure", "Keeps", "Arrived", "Need"]


def start(c):
    lines = [f"  {x} = {x}" for x in c["regs"]] + [f"  Regs = {named(c['regs'])}"]
    numbers = ["MaxEdits", "MaxOutside", "MaxDrags", "MaxStops", "MaxDamages", "MaxLosses"]
    return lines, numbers, ["Order", "Compare", "Renew", "Unlisted", "Note", "Begin", "Dropped"]


MODULES = {"SceneHistory": ("history.json", history), "SceneCommit": ("commit.json", commit),
           "SceneDisplay": ("display.json", display), "SceneJobs": ("jobs.json", jobs),
           "SceneParts": ("parts.json", parts),
           "SceneStart": ("start.json", start)}

CHECK = sys.argv[1:] == ["--check"]
if sys.argv[1:] and not CHECK:
    sys.exit("usage: generate.py [--check]")

files = {}
expected = {}
for module, (table, constants) in MODULES.items():
    with open(os.path.join(HERE, table)) as f:
        doc = json.load(f)
    for name, entry in sorted(doc["configs"].items()):
        c = dict(doc["base"])
        c.update(entry)
        check = c.get("check", doc["check"])
        lines, numbers, switches = constants(c)
        text = [f"SPECIFICATION {c.get('spec', 'Spec')}", "CONSTANTS"] + lines
        text += [f"  {k} = {c[k]}" for k in numbers] + [f'  {k} = "{c[k]}"' for k in switches] + [check]
        if "constraint" in c:
            text.append(f"CONSTRAINT {c['constraint']}")
        if c.get("symmetry", True):
            text.append("SYMMETRY Alike")
        text.append("CHECK_DEADLOCK FALSE")
        files[f"{module}.{name}.cfg"] = "\n".join(text) + "\n"
        verdict = {"tier": c.get("tier", "pr")}
        if "heap" in c:
            verdict["heapGigabytes"] = c["heap"]
        if name.startswith("mistake-"):
            # A mistake checks one property, so the run can only end by violating it or by passing.
            kind, _, properties = check.partition(" ")
            assert kind in ("INVARIANT", "PROPERTY") and " " not in properties, f"{module}.{name}: {check}"
            verdict.update(expect={"violated": properties}, kind="witness", ref="README.md, Mistakes it catches")
        else:
            verdict.update(expect="pass", ref=c["ref"])
        expected[f"{module}.{name}.cfg"] = verdict

files["expected.json"] = json.dumps({"configs": expected}, indent=2) + "\n"
stale = sorted(f for f in os.listdir(OUT) if f.endswith(".cfg") and f not in expected)
long_runs = sum(1 for v in expected.values() if v["tier"] == "nightly")
mistakes = sum(1 for v in expected.values() if v["expect"] != "pass")
count = f"{len(expected)} configurations: {long_runs} long, {mistakes} mistakes"


def held(name):
    try:
        with open(os.path.join(OUT, name)) as f:
            return f.read()
    except FileNotFoundError:
        return None


if CHECK:
    wrong = [f"{name}: {'is missing' if held(name) is None else 'is not what the tables give'}"
             for name, text in sorted(files.items()) if held(name) != text]
    wrong += [f"{name}: no table gives it" for name in stale]
    for line in wrong:
        print(f"specs/scene/{line}", file=sys.stderr)
    if wrong:
        sys.exit("Run python3 specs/scene/configs/generate.py and check again; change a table, never these files.")
    print(f"{count}; every file is what the tables give")
else:
    for name, text in files.items():
        with open(os.path.join(OUT, name), "w") as f:
            f.write(text)
    for name in stale:
        os.remove(os.path.join(OUT, name))
    print(f"{count}; removed {len(stale)} stale")
