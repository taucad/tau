from dataclasses import dataclass
from taucad.params import mm, cm, inch, deg, count, grams, kg, one_of, solve
@dataclass(frozen=True)
class Params:
    width: float = mm(100, (80, 160))
    wall: float = mm(3, (1, 8))
def facts(p, made):
    return {
        "inside": solve(p.width, p.width - 2 * p.wall, mm(90)),
        "ratio": solve(p.wall, p.width / p.wall, 30),
    }
