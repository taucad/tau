"""What a model imports to say what its numbers are: units, ranges, choices and targets.

`mm(100, (80, 160))` is `100` when the model runs. Tau reads the unit and the range from the source. Inside a model
lengths are millimetres, angles degrees, masses grams and volumes mm³, so `inch(2)` is `50.8`.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Literal, Protocol, TypeVar

Choice = TypeVar("Choice", str, int, float)
Range = tuple[float, float]
Changes = Literal["count", "shape", "position", "look"]

SIZES = {
    "mm": 1,
    "cm": 10,
    "inch": 25.4,
    "deg": 1,
    "count": 1,
    "share": 1,
    "grams": 1,
    "kg": 1000,
    "ml": 1000,
    "litres": 1_000_000,
    "seconds": 1,
    "newtons": 1,
    "MPa": 1,
    "celsius": 1,
}


class Quantity(Protocol):
    """A number with its unit. It gives back a plain number in the model's own unit."""

    def __call__(
        self, value: float, limits: Range | None = None, *, step: float | None = None, changes: Changes | None = None
    ) -> float: ...


def _quantity(size: float) -> Quantity:
    def given(
        value: float, limits: Range | None = None, *, step: float | None = None, changes: Changes | None = None
    ) -> float:
        return value * size

    return given


mm, cm, inch, deg, count, share, grams, kg, ml, litres, seconds, newtons, MPa, celsius = map(_quantity, SIZES.values())


def one_of(value: Choice, choices: Sequence[Choice] | Mapping[Choice, str], unit: str | None = None) -> Choice:
    """One of a few: `one_of("matte", ["matte", "gloss"])`, or with the names a person sees, `{"matte": "Dull"}`."""
    return value


def solve(free: float, measured: float, wanted: float) -> float:
    """A target: `solve(p.wall, made.mass, grams(60, (30, 120)))` asks for the wall that makes the model weigh 60 g."""
    return measured
