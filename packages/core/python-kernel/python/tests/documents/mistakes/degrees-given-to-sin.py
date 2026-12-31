import math
from dataclasses import dataclass
from taucad.params import mm, cm, inch, deg, count, grams, kg, one_of, solve
@dataclass(frozen=True)
class Params:
    lean: float = deg(30, (0, 45))
    arm: float = mm(100)
def facts(p, made):
    return {
        "rise": p.arm * math.sin(p.lean),
    }
