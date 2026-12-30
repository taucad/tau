//! What a part does when something shakes or knocks it, added up from the tones it rings at.
//!
//! Each tone answers by itself, like one mass on one spring, and that is worked out exactly. What is left out is what the
//! tones that were not looked for would add: [`Modes::carried`] says how much of the mass they have.
//!
//! `damping` is the share of the damping at which a part would just not swing any more: about 0.01 for metal that is
//! screwed together, 0.05 for plastic.

use crate::{Modes, Refusal};

impl Modes {
    /// How hard a load on each value pushes each mode.
    pub fn pushed(&self, load: &[f64]) -> Result<Vec<f64>, Refusal> {
        if load.len() != self.nodes.len() * self.values() {
            return Err(Refusal::Unusable("a load"));
        }
        Ok(self.found.iter().map(|mode| mode.shape.iter().zip(load).map(|(s, l)| s * l).sum()).collect())
    }

    /// How hard each mode is pushed when all that holds the part moves with 1 m/s² along `way`, and which share of the
    /// mass that is free to move goes with these modes. The share is between 0 and 1. When it is far from 1, look for more
    /// modes. What they do then is seen from where the part is held.
    pub fn carried(&self, way: [f64; 3]) -> Result<(Vec<f64>, f64), Refusal> {
        if self.mass.is_empty() || self.values() != 3 {
            return Err(Refusal::Unusable("modes that are not tones of a solid"));
        }
        // It is left behind.
        let load: Vec<f64> = self.mass.iter().enumerate().map(|(i, m)| -m * way[i % 3]).collect();
        let all: f64 = self.mass.iter().enumerate().map(|(i, m)| m * way[i % 3] * way[i % 3]).sum();
        let pushed = self.pushed(&load)?;
        let share = if all > 0.0 { pushed.iter().map(|p| p * p).sum::<f64>() / all } else { 0.0 };
        Ok((pushed, share))
    }

    /// How far each mode swings when it is pushed `hertz` times a second, for each: in time with the push, and a quarter
    /// turn behind it.
    pub fn shaken(&self, pushed: &[f64], hertz: f64, damping: f64) -> Result<Vec<[f64; 2]>, Refusal> {
        self.fits(pushed, damping)?;
        if !(hertz >= 0.0 && hertz.is_finite()) {
            return Err(Refusal::Unusable("how often it shakes"));
        }
        let turn = std::f64::consts::TAU * hertz;
        let swing = |(mode, push): (&crate::Mode, &f64)| {
            let (stiff, slow) = (mode.size - turn * turn, 2.0 * damping * mode.size.sqrt() * turn);
            let both = stiff * stiff + slow * slow;
            // Without damping, and pushed just at its tone, it would swing without end.
            if both > 0.0 { Ok([push * stiff / both, push * slow / both]) } else { Err(Refusal::Unusable("shaking at a tone without damping")) }
        };
        self.found.iter().zip(pushed).map(swing).collect()
    }

    /// How far each mode is from rest at each moment, `step` seconds apart, when the push goes through `times`: how many
    /// times `pushed` at each of these moments, and evenly in between. It begins at rest.
    pub fn knocked(&self, pushed: &[f64], times: &[f64], step: f64, damping: f64) -> Result<Vec<Vec<f64>>, Refusal> {
        self.fits(pushed, damping)?;
        if !(step > 0.0 && step.is_finite() && times.iter().all(|t| t.is_finite())) {
            return Err(Refusal::Unusable("a knock"));
        }
        Ok(self.found.iter().zip(pushed).map(|(mode, push)| follow(mode.size, damping, times, step).iter().map(|v| v * push).collect()).collect())
    }

    /// The shapes, each times its number, all added: how far each value is from rest.
    pub fn added(&self, by: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; self.nodes.len() * self.values()];
        for (mode, by) in self.found.iter().zip(by) {
            out.iter_mut().zip(&mode.shape).for_each(|(o, s)| *o += by * s);
        }
        out
    }

    fn values(&self) -> usize {
        self.found.first().map_or(self.mass.len(), |mode| mode.shape.len()) / self.nodes.len().max(1)
    }

    fn fits(&self, pushed: &[f64], damping: f64) -> Result<(), Refusal> {
        if pushed.len() != self.found.len() || self.mass.is_empty() || !self.found.iter().all(|m| m.size > 0.0) {
            return Err(Refusal::Unusable("a push for other modes"));
        }
        if (0.0..1.0).contains(&damping) { Ok(()) } else { Err(Refusal::Unusable("the damping")) }
    }
}

/// One mass on one spring, `size` being the square of its angular speed. Between two moments the push goes in a straight
/// line, and for that the movement is known exactly, however long the step.
fn follow(size: f64, damping: f64, push: &[f64], step: f64) -> Vec<f64> {
    let own = size.sqrt();
    let (fall, turn) = (damping * own, own * (1.0 - damping * damping).sqrt());
    let (sin, cos) = (turn * step).sin_cos();
    let fades = (-fall * step).exp();
    let (mut at, mut speed) = (0.0, 0.0);
    let mut all = vec![at; push.len().min(1)];
    for pair in push.windows(2) {
        // Where it would hang if it followed the push without swinging: a line, `rest + slope * t`.
        let slope = (pair[1] - pair[0]) / step / size;
        let rest = pair[0] / size - 2.0 * damping * slope / own;
        let (a, v) = (at - rest, speed - slope);
        let b = (v + fall * a) / turn;
        at = rest + slope * step + fades * (a * cos + b * sin);
        speed = slope + fades * ((b * turn - fall * a) * cos - (a * turn + fall * b) * sin);
        all.push(at);
    }
    all
}
