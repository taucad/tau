#!/usr/bin/env python3
"""Two known answers that core/examples/electric.rs compares with, worked out in a second way. Needs numpy and scipy."""

import numpy as np
from scipy.integrate import quad
from scipy.special import j1

MU = 1.25663706127e-6


def coil(inner, outer, height):
    """What a round coil of one turn, with its current spread evenly over its section, stores: in henries."""
    x, w = np.polynomial.legendre.leggauss(60)
    r = (inner + outer) / 2 + (outer - inner) / 2 * x

    def under(k):
        wound = (outer - inner) / 2 * np.sum(w * r * j1(k * r))
        return wound**2 * (height / k - (1 - np.exp(-k * height)) / k**2)

    whole = sum(quad(under, i * 100 + 1e-9, (i + 1) * 100)[0] for i in range(400))
    return 2 * np.pi * MU / (height * (outer - inner)) ** 2 * whole


def step(share, waves=800):
    """What it costs a current to go from a strip into one `share` as wide, in squares, by matching waves at the step."""
    n = np.arange(1, waves) * np.pi
    m = np.arange(0, int(waves * share)) * np.pi / share

    def overlap(p, q):
        same = np.abs(p - q) < 1e-9
        apart = np.where(same, 1, p - q)
        both = np.sin(apart * share) / (2 * apart) + np.sin((p + q) * share) / (2 * (p + q))
        return np.where(same, share / 2 + np.sin(2 * p * share) / (4 * p), both)

    q = overlap(n[None, :], m[:, None])
    k = -(q * (2 / n)) @ q.T
    flows = np.linalg.solve(k[1:, 1:] - np.diag(share / 2 / m[1:]), -k[1:, 0] / share)
    return -(k[0, 0] / share + k[0, 1:] @ flows) / share


if __name__ == "__main__":
    print(f"a coil of 12 to 20 mm across and 10 mm high, 100 turns: {coil(0.006, 0.010, 0.010) * 1e10:.3f} uH")
    a = 0.5
    by_map = ((a * a + 1) / a * np.log((1 + a) / (1 - a)) - 2 * np.log(4 * a / (1 - a * a))) / np.pi
    print(f"a step to half the width: {step(a):.5f} squares, and {by_map:.5f} by the map of the plane")
