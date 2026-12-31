//! What may be said of a region from the triangles of a model, step by step as `specs/geometry/Reach.lean` and `Wall.lean`
//! prove it. Everything is in whole ticks, and every sum fits in 128 bits: `Geo.det_fits`, `Geo.beyond_fits`, `Geo.ring_fits`.
//!
//! What it says of the exact shape is proved in `Walled.lean`.
//!
//! Proved in `specs/geometry/Reach.lean`, and compared by the example `triangles`.

use std::collections::HashMap;

/// Ticks in a millimetre.
pub const TICKS: f64 = 262_144.0;
/// Nothing further from the middle than this, about eight metres, is looked at.
pub const FAR: i64 = 1 << 31;

pub type P = [i64; 3];

pub struct Mesh {
    pub corners: Vec<P>,
    pub faces: Vec<[u32; 3]>,
}

pub fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn times(a: i64, b: i64) -> i128 {
    i128::from(a) * i128::from(b)
}

pub fn dot(a: P, b: P) -> i128 {
    times(a[0], b[0]) + times(a[1], b[1]) + times(a[2], b[2])
}

/// Six times the volume of the corner that the three make.
pub fn det(a: P, b: P, c: P) -> i128 {
    let across = |i: usize, j: usize| times(b[i], c[j]) - times(b[j], c[i]);
    i128::from(a[0]) * across(1, 2) - i128::from(a[1]) * across(0, 2) + i128::from(a[2]) * across(0, 1)
}

/// How a ray from the middle along `d` meets a triangle. `None` when it cannot be counted fairly.
pub fn meets(d: P, a: P, b: P, c: P) -> Option<i64> {
    let sides = [det(d, a, b), det(d, b, c), det(d, c, a)];
    if sides.contains(&0) {
        return None;
    }
    let (left, right) = (sides.iter().all(|side| *side > 0), sides.iter().all(|side| *side < 0));
    if !left && !right {
        return Some(0);
    }
    match det(a, b, c) {
        0 => None,
        flat => Some(if left && flat > 0 {
            1
        } else if right && flat < 0 {
            -1
        } else {
            0
        }),
    }
}

impl Mesh {
    pub fn corners_of(&self, face: [u32; 3]) -> [P; 3] {
        face.map(|corner| self.corners[corner as usize])
    }

    /// Every side of a triangle is met by as many that run the other way.
    pub fn is_closed(&self) -> bool {
        let mut open: HashMap<(u32, u32), i64> = HashMap::with_capacity(self.faces.len() * 2);
        for [a, b, c] in &self.faces {
            for (from, to) in [(*a, *b), (*b, *c), (*c, *a)] {
                if from.max(to) as usize >= self.corners.len() {
                    return false;
                }
                if from != to {
                    *open.entry((from.min(to), from.max(to))).or_default() += if from < to { 1 } else { -1 };
                }
            }
        }
        open.values().all(|count| *count == 0)
    }

    /// Six times the volume. That of an open mesh depends on where the middle is. Below 2¹²⁰: `Geo.det_fits`, for as many
    /// triangles as a model may have.
    pub fn volume6(&self) -> i128 {
        self.faces.iter().map(|face| self.corners_of(*face)).map(|[a, b, c]| det(a, b, c)).sum()
    }

    /// Whether that lies between the two. The mesh has to be closed.
    pub fn weighs(&self, least: i128, most: i128) -> bool {
        (least..=most).contains(&self.volume6())
    }

    /// How often a ray from `p` along `d` leaves the model, less how often it enters. `None` when it cannot be counted fairly.
    pub fn winds(&self, d: P, p: P) -> Option<i64> {
        self.faces.iter().try_fold(0, |sum, face| {
            let [a, b, c] = self.corners_of(*face).map(|corner| sub(corner, p));
            Some(sum + meets(d, a, b, c)?)
        })
    }
}

/// Each axis is straight, from `lo` to `hi`, or round about `lo`. No round axis is a box, two a rod, three a ball.
#[derive(Clone, Copy, Debug, PartialEq, Hash)]
pub struct Zone {
    pub round: [bool; 3],
    pub lo: P,
    pub hi: P,
    pub r: i64,
}

impl Zone {
    fn is_round(&self) -> bool {
        self.round.contains(&true)
    }

    /// Squares of the sides across which it is round.
    fn off(&self, v: P) -> i128 {
        (0..3).filter(|axis| self.round[*axis]).map(|axis| times(v[axis], v[axis])).sum()
    }

    /// Whether the point is in it, and not on its skin.
    pub fn holds(&self, p: P) -> bool {
        (0..3).all(|axis| self.round[axis] || (self.lo[axis] < p[axis] && p[axis] < self.hi[axis]))
            && (!self.is_round() || self.off(sub(p, self.lo)) < times(self.r, self.r))
    }

    /// Whether the point is in it or on its skin.
    pub fn has(&self, p: P) -> bool {
        (0..3).all(|axis| self.round[axis] || (self.lo[axis] <= p[axis] && p[axis] <= self.hi[axis]))
            && (!self.is_round() || self.off(sub(p, self.lo)) <= times(self.r, self.r))
    }

    fn reach(&self, n: P) -> i128 {
        (0..3)
            .map(|axis| {
                let low = times(n[axis], self.lo[axis]);
                if self.round[axis] { low } else { low.max(times(n[axis], self.hi[axis])) }
            })
            .sum()
    }

    /// A plane across `n` parts it from the triangle.
    pub fn is_parted(&self, n: P, corners: [P; 3]) -> bool {
        let (reach, wide) = (self.reach(n), times(self.r, self.r) * self.off(n));
        n != [0; 3]
            && corners.iter().all(|corner| {
                let beyond = dot(n, *corner) - reach;
                beyond >= 0 && wide <= beyond * beyond
            })
    }

    /// With a border that wide, or nothing when the sums might no longer fit.
    pub fn grown(&self, e: i64) -> Option<Self> {
        let mut zone = *self;
        for axis in (0..3).filter(|axis| !self.round[*axis]) {
            (zone.lo[axis], zone.hi[axis]) = (self.lo[axis].checked_sub(e)?, self.hi[axis].checked_add(e)?);
        }
        zone.r = self.r.checked_add(e)?;
        let is_near = zone.lo.iter().chain(&zone.hi).all(|x| (-FAR..=FAR).contains(x));
        (is_near && (0..=FAR / 2).contains(&zone.r)).then_some(zone)
    }

    /// The triangle lies in the hole of a tube.
    pub fn is_in_hole(&self, hole: i64, corners: [P; 3]) -> bool {
        corners.iter().all(|corner| self.off(sub(*corner, self.lo)) <= times(hole, hole))
    }

    /// The two sides across a rod's axis.
    pub fn across(&self, p: P) -> [i64; 2] {
        let axis = self.round.iter().position(|round| !round).unwrap_or(2);
        let v = sub(p, self.lo);
        [v[(axis + 1) % 3], v[(axis + 2) % 3]]
    }
}

/// The straight line from one point of a ring to the next stays out of the hole, against the clock.
fn is_step(hole: i64, g: [i64; 2], k: [i64; 2]) -> bool {
    let turn = times(g[0], k[1]) - times(g[1], k[0]);
    let (x, y) = (k[0] - g[0], k[1] - g[1]);
    turn > 0 && times(hole, hole) * (times(x, x) + times(y, y)) < turn * turn
}

/// Two half turns round a hole: from the first side to its opposite, which stands at `half`, and back to the first.
pub fn is_ring(hole: i64, ring: &[[i64; 2]], half: usize) -> bool {
    let (Some(first), Some(opposite)) = (ring.first(), ring.get(half)) else { return false };
    half > 0
        && half + 1 < ring.len()
        && first[1] == 0
        && first[0] > 0
        && opposite[1] == 0
        && opposite[0] < 0
        && ring.last() == Some(first)
        && ring.windows(2).all(|pair| is_step(hole, pair[0], pair[1]))
}

/// What shows that a region is free, or full.
pub struct Evidence {
    /// A plane for each triangle.
    pub planes: Vec<P>,
    /// Points, each with a ray. One is enough but for a tube.
    pub rays: Vec<(P, P)>,
    /// Where the second half turn of a tube's ring begins.
    pub half: usize,
}

/// Whether the evidence shows that all of the region is material, or that none is. The mesh has to be closed.
pub fn shows(mesh: &Mesh, zone: &Zone, hole: Option<i64>, is_full: bool, evidence: &Evidence) -> bool {
    let is_clear = evidence.planes.len() >= mesh.faces.len()
        && mesh.faces.iter().zip(&evidence.planes).all(|(face, plane)| {
            let corners = mesh.corners_of(*face);
            zone.is_parted(*plane, corners) || hole.is_some_and(|hole| zone.is_in_hole(hole, corners))
        });
    is_clear && sees(mesh, zone, hole, is_full, evidence)
}

/// The same of the exact shape that the mesh was made for. `far` holds for each triangle how far the exact skin may be from it.
pub fn shows_exactly(mesh: &Mesh, zone: &Zone, hole: Option<i64>, is_full: bool, evidence: &Evidence, far: &[i64]) -> bool {
    let is_clear = zone.r >= 0
        && evidence.planes.len().min(far.len()) >= mesh.faces.len()
        && mesh.faces.iter().zip(&evidence.planes).zip(far).all(|((face, plane), e)| {
            let corners = mesh.corners_of(*face);
            *e >= 1
                && (zone.grown(*e).is_some_and(|zone| zone.is_parted(*plane, corners))
                    || hole.is_some_and(|hole| *e <= hole && zone.is_in_hole(hole - e, corners)))
        });
    is_clear && sees(mesh, zone, hole, is_full, evidence)
}

/// What the points of the evidence see from where they are.
fn sees(mesh: &Mesh, zone: &Zone, hole: Option<i64>, is_full: bool, evidence: &Evidence) -> bool {
    let sees_all = match hole {
        None => !evidence.rays.is_empty(),
        Some(hole) => {
            let ring: Vec<[i64; 2]> = evidence.rays.iter().map(|(at, _)| zone.across(*at)).collect();
            hole >= 0 && zone.round.iter().filter(|round| **round).count() == 2 && is_ring(hole, &ring, evidence.half)
        }
    };
    sees_all
        && evidence.rays.iter().all(|(at, along)| zone.holds(*at) && mesh.winds(*along, *at).is_some_and(|winds| (winds > 0) == is_full))
}
