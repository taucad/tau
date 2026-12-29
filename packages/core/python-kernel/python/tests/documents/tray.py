from dataclasses import dataclass
from typing import Literal

import cadquery as cq
from taucad.params import count, deg, grams, mm, solve


@dataclass(frozen=True)
class Params:
    # Outer width
    width: float = mm(120, (60, 200))
    # Wall thickness
    wall: float = mm(2.4, (1.2, 6), step=0.1)
    # Number of holes in the floor
    holes: int = count(6, (0, 12))
    # How far the tray leans back
    lean: float = deg(15, (0, 45))
    # [Look]
    # Finish
    finish: Literal["matte", "gloss"] = "matte"


def facts(p: Params, made):
    return {
        "room inside": p.width - 2 * p.wall,
        "holes leave a floor": p.holes * 12 <= p.width - 2 * p.wall,
        # Weight
        "mass": solve(p.wall, made.mass, grams(60, (30, 120))),
    }


def main(p: Params):
    inside = p.width - 2 * p.wall
    tray = cq.Workplane().rect(p.width, 80).extrude(30).edges("|Z").fillet(8)
    tray = tray.cut(cq.Workplane(origin=(0, 0, p.wall)).rect(inside, 80 - 2 * p.wall).extrude(30).edges("|Z").fillet(6))
    if p.holes:
        middles = [((i - (p.holes - 1) / 2) * 12, 0) for i in range(p.holes)]
        tray = tray.cut(cq.Workplane(origin=(0, 0, -5)).pushPoints(middles).circle(4).extrude(20))
    return tray.rotate((0, 0, 0), (1, 0, 0), p.lean)
