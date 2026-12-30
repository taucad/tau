//! What a propeller pulls and how hard it is to turn, by formula: each ring of the disc pushes back as much air as the pieces
//! of blade in it are pushed forward (Glauert). The one angle that satisfies both is found as Ning does (2014).

use super::Fluid;
use crate::{Mesh, Refusal};
use std::f64::consts::PI;

/// A cut through a blade, at one distance from the axis.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cut {
    /// From the axis, in metres.
    pub radius: f64,
    /// From the front edge to the back edge, in metres.
    pub chord: f64,
    /// Between the chord and the plane that the propeller turns in, in radians.
    pub angle: f64,
    /// How far the middle line of the cut bends away from the chord, as a share of it.
    pub camber: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Propeller {
    pub blades: u32,
    /// To the tip, in metres.
    pub radius: f64,
    /// From the hub outwards.
    pub cuts: Vec<Cut>,
}

/// What one turning in a stream along its axis does. All lowest, worked out, highest.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pull {
    pub newtons: [f64; 3],
    /// Newton metres that it takes to turn it.
    pub torque: [f64; 3],
    pub watts: [f64; 3],
}

const RINGS: usize = 40;
/// Lift of a thin section for each radian, less a tenth for the air that sticks to it.
const LIFT: f64 = 5.7;
/// The most a section lifts before the air leaves it, and what holds it back when it lifts little, at a Reynolds number of 100,000.
const MOST: f64 = 1.4;
const DRAG: f64 = 0.03;
/// How far off the pull and the torque may be, as a share of what they are at rest. Nine measured propellers were at most 12%
/// and 19% off, but the drag above and how much their blades are bent were chosen to suit them.
const RANGE: [f64; 2] = [0.15, 0.20];

/// Lift and drag of a section. `wide` is its chord over its distance from the axis: near the hub the turning keeps the air on
/// the blade for longer (Snel, 1993).
fn section(angle: f64, camber: f64, reynolds: f64, wide: f64) -> [f64; 2] {
    // The middle line taken as part of a circle.
    let straight = LIFT * (angle + 2.0 * camber);
    let left = if angle + 2.0 * camber < 0.0 { -straight - 0.5 * MOST } else { straight - MOST };
    let stays = 1.0 / (1.0 + (left / 0.08).exp());
    let (sin, cos) = angle.sin_cos();
    // Once the air has left, it is as good as a flat plate.
    let lift = stays * straight + (1.0 - stays) * 2.0 * sin * cos;
    let thin = DRAG * (1e5 / reynolds.max(1e4)).powf(0.4) + 0.012 * (straight - 0.4).powi(2);
    let drag = stays * thin + (1.0 - stays) * (DRAG + 2.0 * sin * sin);
    let holds = (3.0 * wide * wide).min(1.0) * (1.0 - (angle - 0.6) / 0.3).clamp(0.0, 1.0);
    [lift + holds * (straight - lift), drag]
}

impl Propeller {
    /// Reads the blades off a model. The propeller turns about a line through `middle`, and pulls along `pull`.
    pub fn read(part: &Mesh, middle: [f64; 3], pull: [f64; 3]) -> Result<Self, Refusal> {
        let long = pull.iter().map(|x| x * x).sum::<f64>().sqrt();
        if !(long.is_finite() && long > 0.0) {
            return Err(Refusal::Unusable("the way it pulls"));
        }
        let turn = super::stream::turned(pull.map(|x| x / long));
        // Each point by its distance from the axis, the angle round it, and how far along it.
        let round: Vec<[f64; 3]> = part
            .points
            .iter()
            .map(|p| {
                let [x, y, z] = super::stream::times(&turn, std::array::from_fn(|a| p[a] - middle[a]));
                [y.hypot(z), z.atan2(y), x]
            })
            .collect();
        let radius = round.iter().map(|p| p[0]).fold(0.0, f64::max);
        if !(radius.is_finite() && radius > 0.0) {
            return Err(Refusal::Empty);
        }
        let mut found: Vec<(u32, Cut)> = vec![];
        for n in 0..=34 {
            let r = radius * (0.12 + 0.025 * n as f64);
            let blades = cut(part, &round, r);
            if let Some(first) = blades.first().copied() {
                found.push((blades.len() as u32, first));
            }
        }
        // As many blades as most of the cuts have. The hub and what sticks out of it give other counts.
        let blades = (2..=12).max_by_key(|b| found.iter().filter(|f| f.0 == *b).count()).unwrap_or(2);
        let cuts: Vec<Cut> = found.into_iter().filter(|f| f.0 == blades).map(|f| f.1).collect();
        if cuts.len() < 12 {
            return Err(Refusal::Unusable("the part: no blades were found on it"));
        }
        Ok(Self { blades, radius, cuts })
    }

    fn at(&self, r: f64) -> Cut {
        let after = self.cuts.partition_point(|c| c.radius < r);
        match (after.checked_sub(1).map(|b| self.cuts[b]), self.cuts.get(after)) {
            (Some(a), Some(b)) => {
                let t = (r - a.radius) / (b.radius - a.radius);
                let mix = |x: f64, y: f64| x + t * (y - x);
                Cut { radius: r, chord: mix(a.chord, b.chord), angle: mix(a.angle, b.angle), camber: mix(a.camber, b.camber) }
            }
            (Some(a), None) => a,
            (None, b) => *b.unwrap_or(&self.cuts[0]),
        }
    }

    /// `turns` a second, in a stream of `speed` metres a second against the pull, such as when it flies.
    pub fn run(&self, fluid: Fluid, turns: f64, speed: f64) -> Result<Pull, Refusal> {
        if self.cuts.is_empty() || self.blades == 0 {
            return Err(Refusal::Empty);
        }
        if !(turns.is_finite() && turns > 0.0 && speed.is_finite() && speed >= 0.0) {
            return Err(Refusal::Unusable("the speed"));
        }
        if (2.0 * PI * turns * self.radius).hypot(speed) > 0.6 * fluid.sound {
            return Err(Refusal::TooFast);
        }
        let [pull, torque] = self.sum(fluid, turns, speed)?;
        if pull <= 0.0 {
            // The stream turns the propeller then, and that has not been compared with anything.
            return Err(Refusal::TooFast);
        }
        let still = if speed > 0.0 { self.sum(fluid, turns, 0.0)? } else { [pull, torque] };
        let range = |x: f64, share: f64, most: f64| [(x - share * most).max(0.0), x, x + share * most];
        let torque = range(torque, RANGE[1], still[1].max(torque));
        Ok(Pull { newtons: range(pull, RANGE[0], still[0].max(pull)), torque, watts: torque.map(|t| t * 2.0 * PI * turns) })
    }

    fn sum(&self, fluid: Fluid, turns: f64, speed: f64) -> Result<[f64; 2], Refusal> {
        let hub = self.cuts[0].radius;
        let wide = (self.radius - hub) / RINGS as f64;
        let mut all = [0.0; 2];
        for ring in 0..RINGS {
            let r = hub + (ring as f64 + 0.5) * wide;
            let c = self.at(r);
            let round = 2.0 * PI * turns * r;
            let solid = f64::from(self.blades) * c.chord / (2.0 * PI * r);
            let half = 0.5 * f64::from(self.blades);
            // For the angle at which the air meets the blade: how much more the ring takes than the blades give, and what they
            // give along the axis and round it.
            let both = |angle: f64| {
                let (sin, cos) = angle.sin_cos();
                // Less is pushed near the tip and the hub, where air slips round the ends (Prandtl).
                let end = |far: f64, near: f64| 2.0 / PI * (-half * far / (near * sin)).exp().min(1.0).acos();
                let ends = (end(self.radius - r, r) * end(r - 0.8 * hub, 0.8 * hub)).max(1e-4);
                let near = round / cos;
                let [lift, drag] = section(c.angle - angle, c.camber, near * c.chord / fluid.viscosity, c.chord / r);
                let (along, across) = (lift * cos - drag * sin, lift * sin + drag * cos);
                let meets = round / (cos + solid * across / (4.0 * ends * sin));
                let through = meets * sin;
                let more = 4.0 * ends * through * (through - speed) - solid * along * meets * meets;
                let push = 0.5 * fluid.density * meets * meets * c.chord * f64::from(self.blades) * wide;
                (more / (meets * meets), [push * along, push * across * r])
            };
            let mut low = 0.004;
            let step = 0.01;
            // The first place where the ring takes more than the blades give. Before it they give more.
            while low < 1.3 && !(both(low).0 < 0.0 && both(low + step).0 >= 0.0) {
                low += step;
            }
            if low >= 1.3 {
                // Air that comes too fast for this ring to push at all.
                continue;
            }
            let mut high = low + step;
            for _ in 0..40 {
                let middle = 0.5 * (low + high);
                if both(middle).0 < 0.0 { low = middle } else { high = middle }
            }
            let (left, gives) = both(high);
            if left.is_nan() || left.abs() > 1e-6 {
                return Err(Refusal::NotSettled(left));
            }
            all = [all[0] + gives[0], all[1] + gives[1]];
        }
        Ok(all)
    }
}

/// The blades that a cylinder of this radius cuts, laid out flat.
fn cut(part: &Mesh, round: &[[f64; 3]], r: f64) -> Vec<Cut> {
    // Pieces of the outline: angle and height at both ends.
    let mut lines: Vec<[[f64; 2]; 2]> = vec![];
    for t in &part.triangles {
        let p = t.map(|i| round[i as usize]);
        let mut ends = vec![];
        for (a, b) in [(p[0], p[1]), (p[1], p[2]), (p[2], p[0])] {
            if (a[0] < r) != (b[0] < r) {
                let s = (r - a[0]) / (b[0] - a[0]);
                let mut over = b[1] - a[1];
                over -= 2.0 * PI * (over / (2.0 * PI)).round();
                ends.push([a[1] + s * over, a[2] + s * (b[2] - a[2])]);
            }
        }
        if let [a, mut b] = ends[..] {
            b[0] -= 2.0 * PI * ((b[0] - a[0]) / (2.0 * PI)).round();
            lines.push([a, b]);
        }
    }
    // Blades are what lies between gaps, going round.
    lines.sort_by(|a, b| a[0][0].min(a[1][0]).total_cmp(&b[0][0].min(b[1][0])));
    let mut groups: Vec<(f64, Vec<[[f64; 2]; 2]>)> = vec![];
    for l in lines {
        let (from, to) = (l[0][0].min(l[1][0]), l[0][0].max(l[1][0]));
        match groups.last_mut() {
            Some((end, group)) if from <= *end + 0.02 => {
                *end = end.max(to);
                group.push(l);
            }
            _ => groups.push((to, vec![l])),
        }
    }
    // One that lies across the place where the angle starts again comes in two.
    if groups.len() > 1 {
        let first = groups[0].1.iter().flatten().map(|p| p[0]).fold(f64::INFINITY, f64::min);
        if groups[groups.len() - 1].0 - 2.0 * PI >= first - 0.02 {
            let (_, last) = groups.remove(groups.len() - 1);
            groups[0].1.extend(last.into_iter().map(|l| l.map(|p| [p[0] - 2.0 * PI, p[1]])));
        }
    }
    groups.iter().filter_map(|(_, lines)| blade(lines, r)).collect()
}

fn blade(lines: &[[[f64; 2]; 2]], r: f64) -> Option<Cut> {
    let points: Vec<[f64; 2]> = lines.iter().flatten().map(|p| [p[0] * r, p[1]]).collect();
    let far = |from: [f64; 2]| {
        points.iter().copied().max_by(|a, b| (a[0] - from[0]).hypot(a[1] - from[1]).total_cmp(&(b[0] - from[0]).hypot(b[1] - from[1])))
    };
    // The two points farthest apart are the edges.
    let mut edges = [*points.first()?; 2];
    for _ in 0..4 {
        edges = [edges[1], far(edges[1])?];
    }
    let [mut a, mut b] = edges;
    if a[1] < b[1] {
        std::mem::swap(&mut a, &mut b);
    }
    // From the back edge up to the front one, which is the higher.
    let along = [a[0] - b[0], a[1] - b[1]];
    let chord = along[0].hypot(along[1]);
    if chord.is_nan() || chord <= 0.0 {
        return None;
    }
    let along = along.map(|x| x / chord);
    // Off the chord, to the side that it pulls to.
    let up = if along[0] > 0.0 { [-along[1], along[0]] } else { [along[1], -along[0]] };
    let mut camber: f64 = 0.0;
    for s in 1..20 {
        let at = f64::from(s) / 20.0 * chord;
        let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
        for l in lines {
            let [p, q] = l.map(|p| {
                let d = [p[0] * r - b[0], p[1] - b[1]];
                [d[0] * along[0] + d[1] * along[1], d[0] * up[0] + d[1] * up[1]]
            });
            if (p[0] <= at) != (q[0] <= at) {
                let y = p[1] + (at - p[0]) / (q[0] - p[0]) * (q[1] - p[1]);
                (low, high) = (low.min(y), high.max(y));
            }
        }
        let middle = 0.5 * (low + high) / chord;
        if middle.is_finite() && middle.abs() > camber.abs() {
            camber = middle;
        }
    }
    Some(Cut { radius: r, chord, angle: along[1].atan2(along[0].abs()), camber })
}
