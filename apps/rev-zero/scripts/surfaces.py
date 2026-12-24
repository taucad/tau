#!/usr/bin/env python3
"""Makes the pictures in core/surfaces, which any assembly may use on its parts.

They are worked out here and come from nowhere else, so they need no licence. Each repeats without a seam
and covers 100 mm. Usage: scripts/surfaces.py (needs numpy and Pillow).
"""
from pathlib import Path

import numpy as np
from PIL import Image

SIZE = 512
random = np.random.default_rng(7)
y, x = np.mgrid[0:SIZE, 0:SIZE] / SIZE


def noise(across: float, up: float) -> np.ndarray:
    """Repeating noise with features about 1/across by 1/up of the picture, from -1 to 1 or so."""
    u, v = np.meshgrid(np.fft.fftfreq(SIZE, 1 / SIZE), np.fft.fftfreq(SIZE, 1 / SIZE))
    keep = np.exp(-((u / across) ** 2 + (v / up) ** 2) / 2)
    field = np.fft.ifft2(np.fft.fft2(random.standard_normal((SIZE, SIZE))) * keep).real
    return (field - field.mean()) / (2 * field.std())


def smooth(low: float, high: float, value: np.ndarray) -> np.ndarray:
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def between(dark: tuple, light: tuple, share: np.ndarray) -> np.ndarray:
    return np.array(dark) + (np.array(light) - np.array(dark)) * np.clip(share, 0, 1)[..., None]


def save(name: str, color: np.ndarray) -> None:
    pixels = (np.clip(color, 0, 1) * 255).round().astype(np.uint8)
    Image.fromarray(pixels).save(Path(__file__).parent.parent / "core/surfaces" / f"{name}.jpg", quality=86)


# Oak: the grain runs from left to right. Rings, fine fibres and short dark pores.
rings = 0.5 + 0.5 * np.sin(2 * np.pi * (9 * y + 0.45 * noise(1.2, 2)))
wood = 0.45 + 0.35 * rings + 0.16 * noise(6, 120) + 0.10 * noise(1.5, 4)
pores = smooth(0.75, 1.1, noise(14, 170)) * (0.4 + 0.6 * (1 - rings))
save("oak", between((0.56, 0.38, 0.22), (0.83, 0.66, 0.45), wood) * (1 - 0.35 * pores[..., None]))

# Carbon fibre: a two by two twill, light where a thread crosses over.
threads = 32
column, row = np.floor(x * threads), np.floor(y * threads)
over = (column + row) % 4 < 2
along = np.where(over, y * threads / 2 + column / 2, x * threads / 2 + row / 2) % 1
across = np.where(over, x * threads, y * threads) % 1
round_ = np.sin(np.pi * across) ** 0.5
sheen = np.where(over, 0.62, 0.30) * (0.75 + 0.25 * np.sin(np.pi * along)) * (0.45 + 0.55 * round_)
fibres = 1 + 0.12 * np.where(over, noise(200, 6), noise(6, 200))
save("carbon", between((0.03, 0.03, 0.035), (0.42, 0.43, 0.45), sheen * fibres))

# Terrazzo: chips of stone in a pale ground. Distances wrap round, so the chips do as well.
centres = random.random((260, 2))
nearest = np.full((2, SIZE, SIZE), 9.0)
owner = np.zeros((SIZE, SIZE), int)
warp = 0.006 * noise(24, 24)
for index, (cx, cy) in enumerate(centres):
    dx, dy = np.abs(x + warp - cx), np.abs(y - warp - cy)
    distance = np.hypot(np.minimum(dx, 1 - dx), np.minimum(dy, 1 - dy))
    closer = distance < nearest[0]
    nearest[1] = np.where(closer, nearest[0], np.minimum(nearest[1], distance))
    owner = np.where(closer, index, owner)
    nearest[0] = np.where(closer, distance, nearest[0])
stones = np.array([(0.55, 0.52, 0.49), (0.30, 0.31, 0.33), (0.72, 0.55, 0.42), (0.84, 0.80, 0.74), (0.45, 0.52, 0.50)])
chips = stones[random.integers(0, len(stones), len(centres))][owner] * (1 + 0.05 * noise(60, 60))[..., None]
sizes = random.uniform(0.004, 0.02, len(centres))[owner]
inside = smooth(0, 0.004, nearest[1] - nearest[0] - sizes)[..., None]
ground = between((0.84, 0.82, 0.78), (0.91, 0.90, 0.87), 0.5 + 0.4 * noise(90, 90))
save("terrazzo", ground * (1 - inside) + chips * inside)
