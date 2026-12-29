//! What a cube makes of the air that arrives, and what it sends on, for any kind of number: the solver uses sixteen single
//! precision numbers side by side, and the proof whole ones.

use super::rules::WAYS;
use std::ops::{Add, Sub};

pub trait Number: Copy + Add<Output = Self> + Sub<Output = Self> {
    /// Times `over / under`.
    fn times(self, over: i32, under: i32) -> Self;
}

/// The pairs of axes a stress has: xx, yy, zz, xy, yz, xz.
pub const PAIRS: [[usize; 2]; 6] = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [0, 2]];
/// Where the pair of two axes stands in `PAIRS`.
pub const PAIR: [[usize; 3]; 3] = [[0, 3, 5], [3, 1, 4], [5, 4, 2]];

/// All that counts of the air in a cube.
#[derive(Clone, Copy)]
pub struct Sums<T> {
    pub mass: T,
    pub momentum: [T; 3],
    /// How much momentum along one axis goes along another, by `PAIRS`.
    pub stress: [T; 6],
}

/// Adds up what arrived.
#[inline(always)]
pub fn arrives<T: Number>(v: &[T; 19]) -> Sums<T> {
    let both = |q: usize| v[q] + v[q + 1];
    let apart = |q: usize| v[q] - v[q + 1];
    let (x, y, z) = (both(1), both(3), both(5));
    let (xy, yx, xz, zx, yz, zy) = (both(7), both(9), both(11), both(13), both(15), both(17));
    let (sxy, sxz, syz) = (xy + yx, xz + zx, yz + zy);
    Sums {
        mass: v[0] + x + y + z + sxy + sxz + syz,
        momentum: [
            apart(1) + apart(7) + apart(9) + apart(11) + apart(13),
            apart(3) + apart(7) - apart(9) + apart(15) + apart(17),
            apart(5) + apart(11) - apart(13) + apart(15) - apart(17),
        ],
        stress: [x + sxy + sxz, y + sxy + syz, z + sxz + syz, xy - yx, yz - zy, xz - zx],
    }
}

/// What a cube sends on so that it adds up to `sums` again. `flux[a][b]` is how much of the momentum along `a` that goes
/// along `a` is carried along `b`; it changes who gets what, and no sum.
#[inline(always)]
pub fn leaves<T: Number>(sums: &Sums<T>, flux: &[[T; 3]; 3]) -> [T; 19] {
    let (m, p) = (&sums.momentum, &sums.stress);
    let rest = sums.mass - (p[0] + p[1] + p[2]).times(3, 2);
    let mut v = [rest.times(1, 3); 19];
    let mut a = 0;
    while a < 3 {
        let (b, c) = ((a + 1) % 3, (a + 2) % 3);
        let both = rest.times(1, 18) + p[a].times(1, 4);
        let apart = m[a].times(1, 6) - (flux[b][a] + flux[c][a]).times(1, 2);
        v[1 + 2 * a] = both + apart;
        v[2 + 2 * a] = both - apart;
        a += 1;
    }
    let mut q = 7;
    while q < 19 {
        // A way over an edge has two axes, and goes up along the first.
        let (a, b) = if WAYS[q][0] == 0 {
            (1, 2)
        } else if WAYS[q][1] == 0 {
            (0, 2)
        } else {
            (0, 1)
        };
        let straight = rest.times(1, 36) + (p[a] + p[b]).times(1, 8);
        let across = p[PAIR[a][b]].times(1, 4);
        let first = m[a].times(1, 12) + flux[b][a].times(1, 4);
        let second = m[b].times(1, 12) + flux[a][b].times(1, 4);
        let (both, apart) = if WAYS[q][b] > 0 { (straight + across, first + second) } else { (straight - across, first - second) };
        v[q] = both + apart;
        v[q + 1] = both - apart;
        q += 2;
    }
    v
}

/// Water that a cube gains from one beside it. `full` says how full the two are, `came` and `went` what they sent each other.
#[inline(always)]
pub fn trade(full: [f32; 2], came: f32, went: f32) -> f32 {
    0.5 * (full[0] + full[1]) * (came - went)
}
