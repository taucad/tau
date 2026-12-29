//! What a body weighs and how it resists being turned.

use super::pose::{Pose, Vector, add, cross, dot, less, times};
use super::Surface;

/// Of one body, in its own coordinates.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Mass {
    pub kilograms: f64,
    pub center: Vector,
    /// About the centre, in kg·m²: xx, yy, zz, xy, xz, yz.
    pub inertia: [f64; 6],
}

/// kg/m³ of a body that says what it weighs and has no shape. It is then a ball of water.
const WATER: f64 = 1_000.0;

/// The inertia of a point of mass one at `r`.
fn point(r: Vector) -> [f64; 6] {
    let [x, y, z] = r;
    [y * y + z * z, x * x + z * z, x * x + y * y, -x * y, -x * z, -y * z]
}

fn sum(a: [f64; 6], b: [f64; 6], by: f64) -> [f64; 6] {
    std::array::from_fn(|i| a[i] + b[i] * by)
}

impl Mass {
    /// A solid of density one, for a surface that is closed. `None` when it holds nothing.
    pub fn solid(surface: &Surface) -> Option<Self> {
        // Measured from one of its own points, so that a small thing far from the origin loses no digits.
        let origin = *surface.points.first()?;
        let (mut volume, mut first, mut second) = (0.0, [0.0; 3], [0.0; 6]);
        for triangle in &surface.triangles {
            let [a, b, c] = triangle.map(|i| less(surface.points[i as usize], origin));
            let own = dot(a, cross(b, c)) / 6.0;
            volume += own;
            first = add(first, times(add(add(a, b), c), own / 4.0));
            // The integral of x·y over a tetrahedron with a corner at the origin.
            for (at, (i, j)) in [(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)].into_iter().enumerate() {
                let all = (a[i] + b[i] + c[i]) * (a[j] + b[j] + c[j]);
                second[at] += own / 20.0 * (all + a[i] * a[j] + b[i] * b[j] + c[i] * c[j]);
            }
        }
        // Inside out, all three are negative alike.
        let way = volume.signum();
        let volume = volume * way;
        if !volume.is_normal() {
            return None;
        }
        let center = times(first, way / volume);
        let [xx, yy, zz, xy, xz, yz] = second.map(|value| value * way);
        let about = [yy + zz, xx + zz, xx + yy, -xy, -xz, -yz];
        Some(Self { kilograms: volume, center: add(center, origin), inertia: sum(about, point(center), -volume) })
    }

    /// A box, an ellipsoid or a round bar of density one, by its volume and its mean squares along the three axes.
    pub fn round(volume: f64, [x, y, z]: Vector) -> Self {
        let inertia = [y + z, x + z, x + y, 0.0, 0.0, 0.0].map(|square| square * volume);
        Self { kilograms: volume, center: [0.0; 3], inertia }
    }

    /// Only how much it is.
    pub fn ball(kilograms: f64) -> Self {
        let radius = (0.75 * kilograms / (WATER * std::f64::consts::PI)).cbrt();
        Self::round(1.0, [radius * radius / 5.0; 3]).scaled(kilograms)
    }

    /// The same shape, `by` times as dense.
    pub fn scaled(&self, by: f64) -> Self {
        Self { kilograms: self.kilograms * by, center: self.center, inertia: self.inertia.map(|value| value * by) }
    }

    /// With axes of its own, in the order the inertia is given in.
    pub fn along(kilograms: f64, center: Vector, diagonal: Vector, axes: &Pose) -> Self {
        let own = [diagonal[0], diagonal[1], diagonal[2], 0.0, 0.0, 0.0];
        Self { kilograms, center, inertia: turned(own, axes) }
    }

    /// Seen from where `place` leads.
    pub fn placed(&self, place: &Pose) -> Self {
        Self { kilograms: self.kilograms, center: place.apply(self.center), inertia: turned(self.inertia, place) }
    }

    pub fn with(&self, other: &Self) -> Self {
        let kilograms = self.kilograms + other.kilograms;
        if kilograms <= 0.0 {
            return *self;
        }
        let both = add(times(self.center, self.kilograms), times(other.center, other.kilograms));
        let center = times(both, 1.0 / kilograms);
        let mut inertia = sum(self.inertia, other.inertia, 1.0);
        for part in [self, other] {
            inertia = sum(inertia, point(less(part.center, center)), part.kilograms);
        }
        Self { kilograms, center, inertia }
    }
}

fn turned([xx, yy, zz, xy, xz, yz]: [f64; 6], by: &Pose) -> [f64; 6] {
    let rows = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
    let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(|axis| by.turned(axis));
    let cell = |i: usize, j: usize| -> f64 {
        (0..3).map(|a| (0..3).map(|b| axes[a][i] * rows[a][b] * axes[b][j]).sum::<f64>()).sum()
    };
    [cell(0, 0), cell(1, 1), cell(2, 2), cell(0, 1), cell(0, 2), cell(1, 2)]
}
