from dataclasses import dataclass
from taucad.params import one_of
@dataclass(frozen=True)
class Params:
    bolt: int = one_of(6, [4, 6], "bananas")
