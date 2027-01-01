#!/usr/bin/env python3
"""Writes every configuration of KernelLane, and expected.json, from the table beside this file.

Usage: python3 specs/lane/configs/generate.py            (from apps/rev-zero; needs nothing but Python 3)
       python3 specs/lane/configs/generate.py --check    writes nothing and fails when a file differs

The table holds `check` (what a passing run checks), `base` (the constants) and `configs`: for each configuration,
what differs from `base`. `ref` says what a passing run covers. A `mistake-*` entry flips one switch and names in
`check` the one property it must violate. A `today-*` entry has the switches of the app as it was on 31 December
2026, is recorded as a defect, and names what fixes it. Edit the table, run this, then `scripts/specs.sh`.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)
NUMBERS = ["Takes", "Within", "Grace", "MaxLeft", "MaxPerson", "MaxDrops", "MaxRestarts"]
SWITCHES = ["Due", "Budget", "Leave", "Pick", "Memory", "Flight", "Tell", "Drop", "Start", "Wait", "Way"]


def named(values):
    return "{" + ", ".join(f'"{v}"' if isinstance(v, str) else str(v) for v in values) + "}"


CHECK = sys.argv[1:] == ["--check"]
if sys.argv[1:] and not CHECK:
    sys.exit("usage: generate.py [--check]")

with open(os.path.join(HERE, "lane.json")) as f:
    doc = json.load(f)
files = {}
expected = {}
for name, entry in sorted(doc["configs"].items()):
    c = dict(doc["base"])
    c.update(entry)
    check = c.get("check", doc["check"])
    text = [f"SPECIFICATION {c.get('spec', 'Spec')}", "CONSTANTS", f"  Holders = {named(c['holders'])}", '  Person = "p"',
            f"  Keys = {named(c['keys'])}", f"  Endless = {named(c['endless'])}", f"  Deaf = {named(c['deaf'])}",
            f"  Budgets = {named(c['budgets'])}"]
    text += [f"  {k} = {c[k]}" for k in NUMBERS] + [f'  {k} = "{c[k]}"' for k in SWITCHES] + [check, "CHECK_DEADLOCK FALSE"]
    files[f"KernelLane.{name}.cfg"] = "\n".join(text) + "\n"
    verdict = {"tier": c.get("tier", "pr")}
    if name.startswith(("mistake-", "today-")):
        # One property, so the run can only end by violating it or by passing.
        kind, _, properties = check.partition(" ")
        assert kind in ("INVARIANT", "PROPERTY") and " " not in properties, f"{name}: {check}"
        verdict["expect"] = {"violated": properties}
        if name.startswith("today-"):
            verdict.update(kind="defect", fixedBy=c["fixedBy"], ref=c["ref"])
        else:
            verdict.update(kind="witness", ref="README.md, Mistakes it catches")
    else:
        verdict.update(expect="pass", ref=c["ref"])
    expected[f"KernelLane.{name}.cfg"] = verdict

files["expected.json"] = json.dumps({"configs": expected}, indent=2) + "\n"
stale = sorted(f for f in os.listdir(OUT) if f.endswith(".cfg") and f not in files)


def held(name):
    try:
        with open(os.path.join(OUT, name)) as f:
            return f.read()
    except FileNotFoundError:
        return None


if CHECK:
    wrong = [f"{name}: {'is missing' if held(name) is None else 'is not what the table gives'}"
             for name, text in sorted(files.items()) if held(name) != text]
    wrong += [f"{name}: no table gives it" for name in stale]
    for line in wrong:
        print(f"specs/lane/{line}", file=sys.stderr)
    if wrong:
        sys.exit("Run python3 specs/lane/configs/generate.py and check again; change the table, never these files.")
    print(f"{len(expected)} configurations; every file is what the table gives")
else:
    for name, text in files.items():
        with open(os.path.join(OUT, name), "w") as f:
            f.write(text)
    for name in stale:
        os.remove(os.path.join(OUT, name))
    print(f"{len(expected)} configurations; removed {len(stale)} stale")
