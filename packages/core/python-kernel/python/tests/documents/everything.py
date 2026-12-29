"""Every form a model may use, and the ones that are only kept as text."""

import math
from dataclasses import dataclass
from typing import Literal

from taucad.params import count, cm, deg, grams, inch as inches, mm, one_of, solve

a, b = 1, 2
BASE = 2 * 10
SLOPE = BASE / 4 + 1 - 0.5
NEVER = BASE / 0


@dataclass(frozen=True)
class Params:
    """A box."""

    # Outer width
    # of the box
    width: float = inches(2, (1, math.inf), step=0.5, changes="shape")
    depth: float = mm(BASE, (-10, SLOPE * 100))

    # [ Lid ]
    lid: bool = True
    # What is on it
    text: str = "Tau"
    finish: Literal["matte", "gloss"] = "gloss"
    bolts: int = one_of(6, [4, 6, 8], "mm")
    view: str = one_of("all", {"all": "Everything", "lid": "The lid"})
    lean: float = deg(30)
    plain: float = 1.5
    empty: str = one_of("x")
    # [Wrong]
    odd: float = mm(1, (1, "2"))
    more: float = mm(1, colour="red")


def half(size):
    """Half of it."""
    result = size / 2
    return result


def nothing(size):
    pass


def unfinished(size):
    """Not written yet."""


def loop(size):
    return loop(size)


def text_of(size):
    return size.name


def facts(p: Params, made):
    inside = p.width - 2 * BASE
    return {
        "inside": inside,
        "half": half(p.width),
        "nothing": nothing(p.width),
        "unfinished": unfinished(p.width),
        "loop": loop(p.width),
        "text": text_of(p.width),
        "too many": half(p.width, p.depth),
        "unknown": other(p.width),
        "named": half(size=p.width),
        "letters": len(p.text),
        "rise": p.depth * math.sin(math.radians(p.lean)),
        "round": math.pi * max(p.width, p.depth) ** 2,
        "minus": -p.width + -3 + mm(4) + -mm(5),
        "plus": +p.width,
        "whole": p.width // 2,
        "either": p.width if not p.lid else p.depth,
        "between": 1 < p.width <= 90 and p.depth > 2 or p.lid == True,
        "in": p.width in (1, 2),
        "lid mass": made.part("lid").mass,
        "size": made.size.x,
        "made of": made.colour,
        "other": p.text.upper().mass,
        "words": "a" + p.text,
        "list": [p.width],
        "endless": 1e999 + mm(NEVER),
        "no unit": grams(p.width),
        3: p.width,
        "wish": solve(p.width * 2, made.mass, grams(20)),
        # As wide as this
        "width": solve(p.width, half(p.width), mm(30, (1, 60))),
        "half a wish": solve(p.width),
    }
