#!/usr/bin/env python3
"""Writes traces.rs: the shortest run of the model to each place that DeviceLink.tla names (`NoStopByItself` and those after it).

Usage: python3 specs/bench/DeviceLink/traces.py            (from apps/rev-zero, after scripts/specs.sh has fetched TLC)

The proofs of core/link replay each run through the code (core/proofs/src/bench_link.rs). At every moment TLC also says which
of all frames ever sent the board can take, so the code has to refuse the others. One worker, so that TLC gives the same runs
each time.
"""
import glob
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(OUT, "configs"))
import generate  # noqa: E402

# What the board does at each step of the model. The others are the app's own and change nothing on the board.
BOARD = {"Connect": "Connect", "PowerLoss": "Start", "Quiet": "Quiet", "Tick": "Tick", "TakeProgram": "Program"}


def run(name):
    jars = glob.glob(os.path.join(generate.APP, "../../node_modules/.cache/formal/tlc-*/tla2tools.jar"))
    if len(jars) != 1:
        sys.exit("TLC is not there: run scripts/specs.sh first")
    with tempfile.TemporaryDirectory() as folder:
        trace = os.path.join(folder, "trace.json")
        subprocess.run(["java", "-Xmx2g", "-cp", jars[0], "tlc2.TLC", "-workers", "1", "-config", f"DeviceLink.{name}.cfg",
                        "-metadir", folder, "-noGenerateSpecTE", "-dumpTrace", "json", trace, "DeviceLink.tla"],
                       cwd=OUT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return json.load(open(trace, encoding="utf8"))["counterexample"]["action"]


def frame(m):
    what = {"arm": f"Arm(SUM_{m['p'].upper()})", "beat": "Beat", "stop": "Stop"}[m["kind"]]
    return f"Frame {{ session: {m['of']}, counter: {m['n']}, answers: {m['e']}, what: What::{what} }}"


def held(prog):
    return "None" if prog == "none" else f"Some(SUM_{prog.upper()})"


def key(m):
    return m["of"], m["n"], m["kind"]


def did(action, before, after):
    if not action.startswith("Take") or action in ("TakeProgram", "TakeBack"):
        return f"Did::{BOARD[action]}" if action in BOARD else "Did::Nothing"
    kind = action[4:].lower()
    can = sorted((m for m in before["can"] if m["kind"] == kind), key=key)
    # A "stop" that is older than the newest counter leaves it as it is, and then any old one is the same.
    taken = [m for m in can if m["n"] == after["last"]] or [m for m in can if m["n"] < before["last"]]
    return f"Did::Take({frame(taken[0])})"


def moment(step):
    (_, before), action, (_, after) = step
    air = ", ".join(f"({frame(m)}, {str(m in after['can']).lower()})" for m in sorted(after["air"], key=key))
    return (f"        // {action['name']}\n"
            f"        Moment {{ did: {did(action['name'], before, after)}, mode: Mode::{after['mode'].title()}, "
            f"session: {after['session']}, tick: {after['beat']}, lease: {after['lease']}, last: {after['last']}, "
            f"holds: {held(after['prog'])}, armed_for: SUM_{after['armedFor'].upper()}, air: &[{air}] }},\n")


def main():
    text = (f"// Written by traces.py, with TLC. Never by hand.\n// Of the model {generate.model_sum()}.\n\n"
            "use super::*;\n\nconst SUM_P: Sum = [1; 16];\nconst SUM_Q: Sum = [2; 16];\n")
    for name, table in generate.RUNS.items():
        if name.startswith("trace-"):
            steps = "".join(moment(step) for step in run(name))
            text += f"\npub const {name[6:].replace('-', '_').upper()}: &[Moment] = &[\n{steps}];\n"
    open(os.path.join(HERE, "traces.rs"), "w", encoding="utf8").write(text)


if __name__ == "__main__":
    main()
