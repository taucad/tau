#!/usr/bin/env python3
"""How much a round hole raises the stress in a plate that is pulled at both ends (docs/analyses.md).

The plate is flat, and as long and as wide as asked. Two functions of a complex number say all of its stress (Kolosov and
Muskhelishvili). Each is a sum of powers, and the sums are fitted until nothing pulls at the hole or the long sides, and
the pull at the ends is even. What is left of the edges is printed beside the answer: it says how good that is.

    scripts/hole_known.py [hole / width] [length / width]      needs numpy
"""

import sys

import numpy as np


def highest(hole, long, powers=30, points=900):
    """In half widths of the plate: the hole's radius and half the length."""
    power = np.arange(1 - 2 * powers, 2 * powers, 2)
    scale = np.where(power > 0, np.hypot(long, 1), hole)

    def stress(z):
        z = z[:, None]
        first = power * (z / scale) ** (power - 1) / scale
        second = power * (power - 1) * (z / scale) ** (power - 2) / scale**2
        both = np.hstack([4 * first.real, np.zeros_like(first.real)])
        apart = np.hstack([2 * z.conj() * second, 2 * first])
        return (both - apart.real) / 2, (both + apart.real) / 2, apart.imag / 2

    along = (np.arange(points) + 0.5) / points
    ring = np.exp(1j * np.pi / 2 * along)
    x, y, shear = stress(hole * ring)
    cos, sin = ring.real[:, None], ring.imag[:, None]
    rows = [x * cos + shear * sin, shear * cos + y * sin]
    x, y, shear = stress(long * along + 1j)
    rows += [y, shear]
    x, y, shear = stress(long + 1j * along)
    rows += [x, shear]
    rows, wanted = np.vstack(rows), np.repeat([0, 0, 0, 0, 1, 0], points)
    size = np.linalg.norm(rows, axis=0)
    found = np.linalg.lstsq(rows / size, wanted, rcond=1e-14)[0]
    left = np.abs(rows / size @ found - wanted).max()
    return (stress(np.array([1j * hole]))[0] @ (found / size))[0], left


wide, length = (float(sys.argv[i]) if len(sys.argv) > i else usual for i, usual in ((1, 0.2), (2, 2.0)))
print("%.4f times the pull; the edges are met within %.0e" % highest(wide, length))
