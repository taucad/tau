//! What happens in a cube when air from nineteen sides meets.

use super::LANES;
use super::exchange::{Number, PAIR, PAIRS, Sums, arrives, leaves};
use std::ops::{Add, Div, Mul, Sub};

/// Sixteen cubes side by side.
#[derive(Clone, Copy)]
#[repr(transparent)]
pub(super) struct Lanes(pub [f32; LANES]);

macro_rules! lane_by_lane {
    ($what:ident, $way:ident, $sign:tt) => {
        impl $what for Lanes {
            type Output = Self;
            #[inline(always)]
            fn $way(self, other: Self) -> Self {
                Self(std::array::from_fn(|l| self.0[l] $sign other.0[l]))
            }
        }
    };
}
lane_by_lane!(Add, add, +);
lane_by_lane!(Sub, sub, -);
lane_by_lane!(Mul, mul, *);
lane_by_lane!(Div, div, /);

impl Lanes {
    #[inline(always)]
    pub fn all(x: f32) -> Self {
        Self([x; LANES])
    }

    #[inline(always)]
    fn root(mut self) -> Self {
        for x in &mut self.0 {
            *x = x.sqrt();
        }
        self
    }
}

impl Number for Lanes {
    #[inline(always)]
    fn times(self, over: i32, under: i32) -> Self {
        self * Self::all(over as f32 / under as f32)
    }
}

/// What arrived in sixteen cubes collides. Mass stays; momentum gains the push.
///
/// Only mass, momentum and stress are kept of what arrived, and what leaves is made from those three ("recursive
/// regularised", Malaspinas 2015). All else in the nineteen numbers is noise of the lattice, and in thin air it would
/// grow without end. `tau` says how slowly the stress settles, `whirls` is Smagorinsky's number.
#[inline(always)]
pub(super) fn collide<const WHIRLS: bool>(v: &[Lanes; 19], tau: f32, push: &[Lanes; 3], whirls: f32) -> [Lanes; 19] {
    let (one, half) = (Lanes::all(1.0), Lanes::all(0.5));
    let Sums { mass, momentum, stress } = arrives(v);
    let dense = one + mass;
    let m: [Lanes; 3] = std::array::from_fn(|a| momentum[a] + half * push[a]);
    let u = m.map(|x| x / dense);
    // What of the stress has not settled.
    let mut p: [Lanes; 6] = std::array::from_fn(|s| {
        let [a, b] = PAIRS[s];
        let left = stress[s] - m[a] * u[b];
        if a == b { left - mass.times(1, 3) } else { left }
    });
    // Squeezing settles at once: at these speeds air and water hardly squeeze, and it only carries sound to and fro.
    let even = (p[0] + p[1] + p[2]).times(1, 3);
    for p in &mut p[..3] {
        *p = *p - even;
    }
    let mut slow = Lanes::all(tau);
    if WHIRLS {
        let size = p[0] * p[0] + p[1] * p[1] + p[2] * p[2] + (p[3] * p[3] + p[4] * p[4] + p[5] * p[5]).times(2, 1);
        // 18 times the square root of 2.
        let more = Lanes::all(25.455_844 * whirls * whirls) * size.root() / dense;
        slow = half * (slow + (slow * slow + more).root());
    }
    let rate = one / slow;
    let (keep, gain) = (one - rate, one - half * rate);
    let flux: [[Lanes; 3]; 3] = std::array::from_fn(|a| {
        std::array::from_fn(|b| m[a] * u[a] * u[b] + keep * ((u[a] * p[PAIR[a][b]]).times(2, 1) + u[b] * p[PAIR[a][a]]))
    });
    let out = Sums {
        mass,
        momentum: std::array::from_fn(|a| momentum[a] + push[a]),
        stress: std::array::from_fn(|s| {
            let [a, b] = PAIRS[s];
            m[a] * u[b] + keep * p[s] + gain * (u[a] * push[b] + u[b] * push[a])
        }),
    };
    leaves(&out, &flux)
}
