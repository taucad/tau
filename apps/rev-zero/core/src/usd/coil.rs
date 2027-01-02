//! A spring's wire: a coil along the straight line between the two points that it pulls on.
//!
//! The wire stays as long as it is, so a spring that is pulled longer gets narrower, down to a straight wire.

use std::f64::consts::TAU;

/// Points in one turn. The cord turns by less than `TURN` between two of them.
const POINTS: usize = 24;

type V3 = [f64; 3];

/// How a spring is wound, in millimetres.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Coil {
    pub turns: f64,
    /// From the middle of the coil to the middle of the wire, when the spring is as long as `rest`.
    pub radius: f64,
    pub rest: f64,
    /// Half the thickness of the wire.
    pub wire: f64,
}

impl Coil {
    /// How much of each end runs straight before it winds.
    fn lead(&self, long: f64) -> f64 {
        (self.wire * 4.0).min(long * 0.1)
    }

    /// The radius at which the wire is as long as it is at rest.
    fn radius_at(&self, long: f64) -> f64 {
        let around = TAU * self.turns;
        let wound = |long: f64| long - 2.0 * self.lead(long);
        let squared = (around * self.radius).powi(2) + wound(self.rest).powi(2) - wound(long).powi(2);
        squared.max(0.0).sqrt() / around
    }

    /// The line of the wire from one point to another.
    pub fn between(&self, from: V3, to: V3) -> Vec<V3> {
        let ahead: V3 = std::array::from_fn(|i| to[i] - from[i]);
        let long = ahead.iter().map(|c| c * c).sum::<f64>().sqrt();
        let ahead = ahead.map(|c| c / long);
        // The world's axis that lies most across it, so that the coil does not turn when the spring moves a little.
        let least = (0..3).min_by(|a, b| ahead[*a].abs().total_cmp(&ahead[*b].abs())).unwrap_or(0);
        let flat: V3 = std::array::from_fn(|i| f64::from(i == least) - ahead[least] * ahead[i]);
        let size = flat.iter().map(|c| c * c).sum::<f64>().sqrt();
        let u = flat.map(|c| c / size);
        let v = [ahead[1] * u[2] - ahead[2] * u[1], ahead[2] * u[0] - ahead[0] * u[2], ahead[0] * u[1] - ahead[1] * u[0]];

        let (lead, radius) = (self.lead(long), self.radius_at(long));
        let steps = (self.turns * POINTS as f64).ceil().max(1.0) as usize;
        let wound = (0..=steps).map(|step| {
            let share = step as f64 / steps as f64;
            let turned = share * self.turns;
            // It opens out within the first half turn and closes in the last.
            let open = (turned.min(self.turns - turned) * 2.0).clamp(0.0, 1.0);
            let out = radius * open * open * (3.0 - 2.0 * open);
            let (sin, cos) = (TAU * turned).sin_cos();
            let up = lead + (long - 2.0 * lead) * share;
            std::array::from_fn(|i| from[i] + ahead[i] * up + out * (cos * u[i] + sin * v[i]))
        });
        std::iter::once(from).chain(wound).chain(std::iter::once(to)).collect()
    }
}
