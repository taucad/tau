#!/usr/bin/env python3
"""Writes every configuration of the three scene models, and expected.json, from the tables beside this file.

Usage: python3 specs/scene/configs/generate.py        (from apps/rev-zero; needs nothing but Python 3)

A table holds `check` (what a passing run checks), `base` (the constants) and `configs`: for each configuration,
what differs from `base`. There, `ref` says what a passing run covers, `tier` is `nightly` for a long run, and a
`mistake-*` entry names in `check` the one property it must violate. Edit a table, run this, then
`scripts/specs.sh`. Nothing else writes the .cfg files or expected.json.
"""
import json
import os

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
    switches = ["Check", "Target", "Stale", "Grants", "Adoption", "Closing", "Insist", "Back", "Drafts"]
    return lines, numbers, switches


def display(c):
    lines = [f"  {x} = {x}" for x in c["views"] + c["keys"] + c["places"]]
    lines += [f"  Surfaces = {named(c['views'])}", "  Front = screen", f"  Cameras = {named(c['cameras'])}",
              f"  Items = {named(c['items'])}", f"  Keys = {named(c['keys'])}", f"  Places = {named(c['places'])}"]
    numbers = ["Workers", "MaxTurns", "MaxShots", "MaxEvictions"]
    switches = ["Match", "Place", "Deliver", "Jobs", "Free", "Shoot", "Pin", "Serve", "Morph"]
    return lines, numbers, switches


MODULES = {"SceneHistory": ("history.json", history), "SceneCommit": ("commit.json", commit),
           "SceneDisplay": ("display.json", display)}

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
        with open(os.path.join(OUT, f"{module}.{name}.cfg"), "w") as f:
            f.write("\n".join(text) + "\n")
        verdict = {"tier": c.get("tier", "pr")}
        if name.startswith("mistake-"):
            # A mistake checks one property, so the run can only end by violating it or by passing.
            kind, _, properties = check.partition(" ")
            assert kind in ("INVARIANT", "PROPERTY") and " " not in properties, f"{module}.{name}: {check}"
            verdict.update(expect={"violated": properties}, kind="witness", ref="README.md, Mistakes it catches")
        else:
            verdict.update(expect="pass", ref=c["ref"])
        expected[f"{module}.{name}.cfg"] = verdict

stale = sorted(f for f in os.listdir(OUT) if f.endswith(".cfg") and f not in expected)
for f in stale:
    os.remove(os.path.join(OUT, f))
with open(os.path.join(OUT, "expected.json"), "w") as f:
    json.dump({"configs": expected}, f, indent=2)
    f.write("\n")
long_runs = sum(1 for v in expected.values() if v["tier"] == "nightly")
mistakes = sum(1 for v in expected.values() if v["expect"] != "pass")
print(f"{len(expected)} configurations: {long_runs} long, {mistakes} mistakes; removed {len(stale)} stale")
