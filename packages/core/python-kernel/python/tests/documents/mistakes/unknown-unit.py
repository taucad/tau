from dataclasses import dataclass
from taucad.params import mm, cm, inch, deg, count, grams, kg, one_of, solve
@dataclass(frozen=True)
class Params:
    width: float = millimeters(100)
