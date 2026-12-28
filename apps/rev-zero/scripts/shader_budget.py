#!/usr/bin/env python3
"""Hold the shaders that run for every pixel and every point to a fixed amount of work.

`scripts/shader_budget.py <file.ll>...` reads what the Metal compiler made of them, as text. A function passes when no path
through it comes back to where it was, so that its length is the most it can ever cost, and when it has no more reads and
steps than are allowed here. What a picture costs is then bounded by its size, whatever the model.
"""

import re
import sys

# Texture reads and steps, at most. Raise one only with a time from a device.
BUDGET = {
    "room_surface": (8, 320),
    "room_geometry": (8, 170),
    "room_group_surface": (8, 320),
    "room_group_geometry": (3, 35),
    "room_floor": (1, 30),
}

DEFINE = re.compile(r"^define .*?@\"?([\w.$]+)\"?\(")
LABEL = re.compile(r"^([\w.$-]+):")
CALL = re.compile(r"\bcall\b.*?@\"?([\w.$]+)\"?\(")
READ = re.compile(r"^air\.(sample|read|gather)_")
FREE = re.compile(r"^llvm\.(dbg|lifetime|assume|experimental)")


def functions(text):
    """Each function's name and its blocks: label, lines."""
    found, name, blocks = {}, None, []
    for line in text.splitlines():
        if start := DEFINE.match(line):
            name, blocks = start[1], [("entry", [])]
        elif name and line.startswith("}"):
            found[name], name = blocks, None
        elif name and (label := LABEL.match(line)):
            blocks.append((label[1], []))
        elif name and line.strip() and not line.strip().startswith(";"):
            blocks[-1][1].append(line.strip())
    return found


def comes_back(blocks):
    """Whether some path through the blocks meets one of them twice."""
    places = {label: at for at, (label, _) in enumerate(blocks)}
    # The first block has a number and no line that says so.
    ways = [{places.get(to, 0) for line in lines for to in re.findall(r"label %\"?([\w.$-]+)", line)} for _, lines in blocks]
    state = [0] * len(blocks)
    walk = [(0, iter(ways[0]))]
    state[0] = 1
    while walk:
        at, rest = walk[-1]
        to = next(rest, None)
        if to is None:
            state[at] = 2
            walk.pop()
        elif state[to] == 1:
            return True
        elif state[to] == 0:
            state[to] = 1
            walk.append((to, iter(ways[to])))
    return False


def cost(name, known, above=()):
    """Reads, steps and what is wrong, with everything it calls."""
    if name in above:
        return 0, 0, [f"{name} calls itself"]
    reads, steps, wrong = 0, 0, []
    if comes_back(known[name]):
        wrong.append(f"{name} has a loop")
    for _, lines in known[name]:
        for line in lines:
            call = CALL.search(line)
            if call and call[1] in known:
                inner = cost(call[1], known, (*above, name))
                reads, steps, wrong = reads + inner[0], steps + inner[1], wrong + inner[2]
            elif call and READ.match(call[1]):
                reads += 1
            elif not (call and FREE.match(call[1])):
                steps += 1
    return reads, steps, wrong


def main(files):
    known = {}
    for file in files:
        with open(file, encoding="utf-8") as text:
            known |= functions(text.read())
    failed = False
    for name, (most_reads, most_steps) in BUDGET.items():
        if name not in known:
            print(f"{name}: not found")
            failed = True
            continue
        reads, steps, wrong = cost(name, known)
        if reads > most_reads:
            wrong.append(f"more than {most_reads} reads")
        if steps > most_steps:
            wrong.append(f"more than {most_steps} steps")
        print(f"{name}: {reads} reads and {steps} steps{': ' + ', '.join(wrong) if wrong else ''}")
        failed |= bool(wrong)
    return 1 if failed or not files else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
