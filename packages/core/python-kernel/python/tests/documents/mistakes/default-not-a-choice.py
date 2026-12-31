from typing import Literal
from dataclasses import dataclass
from taucad.params import mm, cm, inch, deg, count, grams, kg, one_of, solve
@dataclass(frozen=True)
class Params:
    finish: Literal["matte", "gloss"] = "satin"
