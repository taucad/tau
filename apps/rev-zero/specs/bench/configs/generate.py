#!/usr/bin/env python3
"""Writes every configuration of DeviceLink.tla and expected.json, and holds the model to the code that it is about.

Usage: python3 specs/bench/configs/generate.py            (from apps/rev-zero; needs nothing but Python 3)
        python3 specs/bench/configs/generate.py --check    writes nothing and fails when a file differs

`scripts/specs.sh` runs the check first. It also fails, in both ways of running,
- when DeviceLink/traces.rs is not of this model and these configurations: DeviceLink/traces.py makes it with TLC
- when a file of core/link that the model describes has changed and no page in DeviceLink/reviews/ says why the model still
  holds. A page is a note and a block of `<sha256>  <path>` lines, as in Tau's other specifications.
"""
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)
APP = os.path.dirname(os.path.dirname(OUT))
DATA = os.path.join(OUT, "DeviceLink")

NUMBERS = ["MaxLease", "MaxSession", "MaxBeat", "MaxN", "MaxAllow"]
KNOBS = {"Echo": True, "Once": True, "Wrapping": False, "Named": True, "WriteWhileArmed": False, "Heard": True}
HOLDS = ["TypeOK", "MovesOnlyArmed", "ArmsAreTaps", "StopsSoon", "StopsInOneLease", "ArmedForItsProgram"]

SHORT = (1, 3, 2, 3, 2)
RUNS = {
    "target": {"size": SHORT, "ref": "three sessions"},
    "target-long": {"size": (1, 2, 4, 5, 2), "tier": "nightly", "ref": "more ticks and frames in one session, and a second tap"},
    "target-lease": {"size": (3, 2, 5, 4, 1), "ref": "the lease as it ships, three ticks"},
    "mistake-no-echo": {"size": (1, 2, 5, 4, 1), "knob": ("Echo", False), "breaks": "StopsSoon"},
    "mistake-no-once": {"size": SHORT, "knob": ("Once", False), "breaks": "ArmsAreTaps"},
    "mistake-wrapping": {"size": SHORT, "knob": ("Wrapping", True), "breaks": "ArmsAreTaps"},
    "mistake-no-name": {"size": SHORT, "knob": ("Named", False), "breaks": "ArmedForItsProgram"},
    "mistake-write-armed": {"size": SHORT, "knob": ("WriteWhileArmed", True), "breaks": "ArmedForItsProgram"},
    "mistake-not-told": {"size": (1, 2, 3, 4, 2), "knob": ("Heard", False), "breaks": "StopsInOneLease"},
    # Not mistakes: a run to each place, which shows that it can be reached and is replayed through the code.
    "trace-stops-by-itself": {"size": (3, 2, 6, 5, 1), "breaks": "NoStopByItself"},
    "trace-second-arm": {"size": (3, 2, 3, 6, 2), "breaks": "NoSecondArm"},
    "trace-new-link": {"size": (3, 3, 3, 4, 2), "breaks": "NoArmOnANewLink"},
    "trace-another-program": {"size": (3, 2, 3, 6, 2), "breaks": "NoArmForAnotherProgram"},
}
# What the model describes in the code: the two steps.
REVIEWED = ["core/link/src/app.rs", "core/link/src/board.rs"]
# What each event of the code is in the model: some of these actions, one after the other, or none of them.
ACTIONS = {
    "app.rs": {"Linked": ["Connect"], "Gone": ["Drop"], "Open": ["Edit", "TakeBack"], "Allow": ["Allow"],
               "TakeBack": ["TakeBack"], "Heard": ["Hear", "AskToMove", "Heart", "StopAgain", "TakeBack"], "Send": []},
    "board.rs": {"Number": ["PowerLoss"], "Connected": ["Connect"], "Linked": ["Connect"], "Gone": ["Quiet"],
                 "Heard": ["TakeArm", "TakeBeat", "TakeStop"], "Forget": ["TakeProgram"], "Program": ["TakeProgram"],
                 "Tick": ["Tick"]},
}


def configuration(name, run):
    sizes = dict(zip(NUMBERS, run["size"]))
    knobs = dict(KNOBS, **dict([run["knob"]] if "knob" in run else []))
    lines = ["SPECIFICATION Spec", "CONSTANTS"] + [f"  {k} = {v}" for k, v in sizes.items()]
    lines += [f"  {k} = {str(v).upper()}" for k, v in knobs.items()]
    lines += [f"INVARIANT {x}" for x in ([run["breaks"]] if "breaks" in run else HOLDS)]
    if name.startswith("trace-"):
        lines += ["ACTION_CONSTRAINT LinkStays", "ALIAS Shown"]
    return "\n".join(lines + ["CHECK_DEADLOCK FALSE", ""])


def expectation(name, run):
    entry = {"tier": run.get("tier", "pr"), "expect": "pass"}
    if "breaks" in run:
        entry = {"tier": "pr", "expect": {"violated": run["breaks"]}, "kind": "witness",
                 "ref": "README.md, " + ("What the code replays" if name.startswith("trace-") else "What must fail")}
    return entry


def files():
    out = {f"DeviceLink.{name}.cfg": configuration(name, run) for name, run in RUNS.items()}
    configs = {f"DeviceLink.{name}.cfg": expectation(name, run) for name, run in RUNS.items()}
    out["DeviceLink/drift.json"] = manifest()
    out["expected.json"] = json.dumps({"configs": configs}, indent=2) + "\n"
    return out


def manifest():
    """DeviceLink/drift.json: the events of the code, the actions of the model that they are, and the model that both are of."""
    return json.dumps({"alphabet": sorted({e for events in ACTIONS.values() for e in events}), "actions": ACTIONS,
                       "specs": {"DeviceLink.tla": digest(os.path.join(OUT, "DeviceLink.tla"))}}, indent=2) + "\n"


def digest(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


def model_sum():
    """Of the model and of the runs whose traces the code replays."""
    text = open(os.path.join(OUT, "DeviceLink.tla"), encoding="utf8").read()
    text += "".join(configuration(name, run) for name, run in RUNS.items() if name.startswith("trace-"))
    return hashlib.sha256(text.encode()).hexdigest()


def drift():
    problems = []
    actions = set(re.findall(r"^(\w+) ==", open(os.path.join(OUT, "DeviceLink.tla"), encoding="utf8").read(), re.M))
    for name, events in ACTIONS.items():
        code = open(os.path.join(APP, "core/link/src", name), encoding="utf8").read()
        body = re.search(r"^pub enum Event \{\n(.*?)^\}", code, re.M | re.S).group(1)
        there = set(re.findall(r"^    ([A-Z]\w*)", body, re.M))
        if there != set(events):
            problems.append(f"the events of core/link/src/{name} are not those of ACTIONS in configs/generate.py: "
                            + ", ".join(sorted(there ^ set(events))))
        problems += [f"{action} is no action of DeviceLink.tla" for e in events.values() for action in e if action not in actions]
    traces = os.path.join(DATA, "traces.rs")
    if not os.path.exists(traces) or f"// Of the model {model_sum()}." not in open(traces, encoding="utf8").read():
        problems.append("DeviceLink/traces.rs is of another model: run python3 specs/bench/DeviceLink/traces.py")
    reviews = os.path.join(DATA, "reviews")
    seen = set()
    for name in sorted(os.listdir(reviews)) if os.path.isdir(reviews) else []:
        text = open(os.path.join(reviews, name), encoding="utf8").read()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}(-[\da-z]+)+\.md", name) or not text.split("```sha256")[0].strip():
            problems.append(f"DeviceLink/reviews/{name}: name it <yyyy-mm-dd>-<slug>.md and begin with a note")
        seen |= set(re.findall(r"^([\da-f]{64})  (\S+)$", text, re.M))
    for path in REVIEWED:
        now = digest(os.path.join(APP, path))
        if (now, path) not in seen:
            problems.append(f"{path} has changed. Say in a new page of DeviceLink/reviews/ why the model still holds, with\n"
                            f"  {now}  {path}")
    return problems


def main():
    wanted = files()
    there = {name for name in os.listdir(OUT) if name.endswith(".cfg")}
    if "--check" not in sys.argv:
        for name, text in wanted.items():
            open(os.path.join(OUT, name), "w", encoding="utf8").write(text)
        for name in there - set(wanted):
            os.remove(os.path.join(OUT, name))
        there = set()
    problems = [f"{name} is in no table" for name in sorted(there - set(wanted))]
    for name, text in wanted.items():
        path = os.path.join(OUT, name)
        now = open(path, encoding="utf8").read() if os.path.exists(path) else ""
        if (json.loads(now or "null") != json.loads(text)) if name.endswith(".json") else (now != text):
            problems.append(f"{name} is not what the table gives: run python3 specs/bench/configs/generate.py")
    problems += drift()
    if problems:
        sys.exit("specs/bench: " + "\nspecs/bench: ".join(problems))


if __name__ == "__main__":
    main()
