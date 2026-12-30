//! How far a flat triangle can be from the exact face it was made for, step by step as `specs/geometry/Faces.lean` proves it.
//! Everything is in whole ticks. What does not fit in 128 bits is refused and never cut off: `Geo.near_fits`.

/// Ticks in a millimetre, as `Mesh.lean` has them.
pub const TICKS: f64 = 262_144.0;
/// Nothing further than this from the place of its face, about four metres, is looked at.
pub const FAR: i64 = 1 << 30;
/// No number that gives a direction is larger.
pub const TURN: i64 = 1 << 30;
/// Nor any size that is given times the length of a direction.
pub const WIDE: i128 = 1 << 62;

pub type P = [i64; 3];
/// The same for products of two.
pub type Q = [i128; 3];

/// An exact face, as far as it goes. `c` is a point of the plane or of the axis, or the middle. `n` is the way across the plane
/// or along the axis, of any length, and the sizes beside it are given times that length.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Exact {
    Plane { c: P, n: P },
    Cylinder { c: P, n: P, r: i128 },
    /// `r` is the radius at `c`, and for every `w` along the axis it grows by `t`.
    Cone { c: P, n: P, r: i128, t: i64, w: i64 },
    Ball { c: P, r: i128 },
    Torus { c: P, n: P, ring: i128, tube: i128 },
}

/// For each corner of a triangle, how far out it is: at least `lo` and at most `hi`. `g`, no longer than `w`, is a direction in
/// which all three lie.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Look {
    pub g: P,
    pub w: i64,
    pub lo: Q,
    pub hi: Q,
}

/// What shows that a triangle is near its face. `k` is no more than the length of `n`, and `l` no more than that of a cone's
/// `(t, w)`. For a torus, `turn` is a direction in the half plane beside the axis in which the triangle lies from the middle of
/// the tube, no longer than `wide`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Shown {
    pub look: Look,
    pub k: i64,
    pub l: i64,
    pub turn: [i64; 2],
    pub wide: i64,
}

fn times(a: i64, b: i64) -> i128 {
    i128::from(a) * i128::from(b)
}

fn small(numbers: &[i64], most: i64) -> bool {
    numbers.iter().all(|number| (-most..=most).contains(number))
}

fn fits(numbers: &[i128]) -> bool {
    numbers.iter().all(|number| (-WIDE..=WIDE).contains(number))
}

/// From `c` to `a`, if that is not too far.
pub fn sub(a: P, c: P) -> Option<P> {
    let mut way = [0; 3];
    for axis in 0..3 {
        way[axis] = a[axis].checked_sub(c[axis])?;
    }
    small(&way, FAR).then_some(way)
}

pub fn mul(n: P, a: P) -> i128 {
    times(n[0], a[0]) + times(n[1], a[1]) + times(n[2], a[2])
}

pub fn cross(a: P, b: P) -> Q {
    let side = |i: usize, j: usize| times(a[i], b[j]) - times(a[j], b[i]);
    [side(1, 2), side(2, 0), side(0, 1)]
}

pub fn square(d: Q) -> i128 {
    d.iter().map(|side| side * side).sum()
}

pub fn reach(g: P, d: Q) -> i128 {
    (0..3).map(|axis| i128::from(g[axis]) * d[axis]).sum()
}

impl Look {
    fn holds(&self, corners: [Q; 3]) -> bool {
        let (g, w) = (self.g, i128::from(self.w));
        0 < self.w
            && mul(g, g) <= w * w
            && (0..3).all(|i| {
                self.lo[i] * w <= reach(g, corners[i]) && square(corners[i]) <= self.hi[i] * self.hi[i] && 0 <= self.hi[i]
            })
    }
}

/// A corner in the half plane of a torus: no further from the middle of the tube than `most`, and at least `least` in the
/// direction `turn`.
fn is_at_tube(ring: i128, least: i128, most: i128, shown: &Shown, lo: i128, hi: i128, d: i128) -> bool {
    let [g, h] = shown.turn.map(i128::from);
    (lo - ring) * (lo - ring) + d * d <= most * most
        && (hi - ring) * (hi - ring) + d * d <= most * most
        && least * i128::from(shown.wide) <= g * ((if 0 <= g { lo } else { hi }) - ring) + h * d
}

impl Exact {
    pub fn place(&self) -> P {
        match self {
            Self::Plane { c, .. } | Self::Cylinder { c, .. } | Self::Cone { c, .. } | Self::Ball { c, .. } | Self::Torus { c, .. } => *c,
        }
    }

    fn way(&self) -> P {
        match self {
            Self::Plane { n, .. } | Self::Cylinder { n, .. } | Self::Cone { n, .. } | Self::Torus { n, .. } => *n,
            Self::Ball { .. } => [0; 3],
        }
    }

    /// Whether the numbers of the face are small enough, with sizes up to `most`.
    fn fits(&self, most: i128) -> bool {
        let (sizes, slope) = match *self {
            Self::Plane { .. } => ([0, 0], [0, 0]),
            Self::Cylinder { r, .. } | Self::Ball { r, .. } => ([r, 0], [0, 0]),
            Self::Cone { r, t, w, .. } => ([r, 0], [t, w]),
            Self::Torus { ring, tube, .. } => ([ring, tube], [0, 0]),
        };
        small(&self.way(), TURN) && small(&slope, TURN) && sizes.iter().all(|size| (-most..=most).contains(size))
    }

    /// The corners seen from the face's place, if every number is small enough: `Exact.fits`.
    pub fn ways(&self, e: i64, shown: &Shown, corners: [P; 3]) -> Option<[P; 3]> {
        let [Some(a), Some(b), Some(c)] = corners.map(|corner| sub(corner, self.place())) else { return None };
        let is_small = self.fits(WIDE)
            && e <= FAR
            && small(&[shown.k, shown.l, shown.wide, shown.look.w], 2 * TURN)
            && small(&shown.look.g, TURN)
            && small(&shown.turn, TURN)
            && fits(&shown.look.lo)
            && fits(&shown.look.hi);
        is_small.then_some([a, b, c])
    }

    /// Whether every point of the triangle is within `e` of the face.
    pub fn is_near(&self, e: i64, shown: &Shown, corners: [P; 3]) -> bool {
        let Some(ways) = self.ways(e, shown, corners) else { return false };
        let look = &shown.look;
        let x = times(e, shown.k);
        let axis = |n: P| 0 < mul(n, n) && 0 <= shown.k && times(shown.k, shown.k) <= mul(n, n);
        let out = |n: P| ways.map(|way| cross(way, n));
        0 <= e && match *self {
            Self::Plane { n, .. } => axis(n) && ways.iter().all(|way| (-x..=x).contains(&mul(n, *way))),
            Self::Cylinder { n, r, .. } => {
                axis(n) && look.holds(out(n)) && look.lo.iter().all(|lo| r - x <= *lo) && look.hi.iter().all(|hi| *hi <= r + x)
            }
            Self::Cone { n, r, t, w, .. } => {
                let x = x * i128::from(shown.l);
                axis(n)
                    && look.holds(out(n))
                    && 0 <= w
                    && 0 < times(t, t) + times(w, w)
                    && 0 <= shown.l
                    && times(shown.l, shown.l) <= times(t, t) + times(w, w)
                    && (0..3).all(|i| {
                        let (w, wall) = (i128::from(w), i128::from(w) * r + i128::from(t) * mul(n, ways[i]));
                        wall - x <= w * look.lo[i] && w * look.hi[i] <= wall + x
                    })
            }
            Self::Ball { r, .. } => {
                let e = i128::from(e);
                look.holds(ways.map(|way| way.map(i128::from)))
                    && look.lo.iter().all(|lo| r - e <= *lo)
                    && look.hi.iter().all(|hi| *hi <= r + e)
            }
            Self::Torus { n, ring, tube, .. } => {
                let [g, h] = shown.turn;
                axis(n)
                    && look.holds(out(n))
                    && 0 <= tube
                    && 0 < shown.wide
                    && times(g, g) + times(h, h) <= times(shown.wide, shown.wide)
                    && (0..3).all(|i| is_at_tube(ring, tube - x, tube + x, shown, look.lo[i], look.hi[i], mul(n, ways[i])))
            }
        }
    }
}

/// A place on a triangle, as whole shares of its corners, and what shows it to be too far from the face. `k` and `l` are no less
/// than the lengths they stand for, and the place is between `lo` and `hi` out, all of it times the sum of the shares. For a torus,
/// `gap` is how far the place is at least from the ring's cylinder.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Stray {
    pub shares: [i64; 3],
    pub k: i64,
    pub l: i64,
    pub lo: i128,
    pub hi: i128,
    pub gap: i128,
}

/// The most that shares add up to. The triangle has to be as many times nearer than [`FAR`].
pub const SHARES: i64 = 8;

impl Stray {
    /// The place seen from `c`, times the sum of the shares, if that is small enough.
    pub fn place(&self, corners: [P; 3], c: P) -> Option<P> {
        let [Some(a), Some(b), Some(d)] = corners.map(|corner| sub(corner, c)) else { return None };
        let is_near = [a, b, d].iter().all(|way| small(way, FAR / (3 * SHARES)));
        if !is_near || !self.shares.iter().all(|share| (0..=SHARES).contains(share)) {
            return None;
        }
        let [i, j, m] = self.shares;
        Some(std::array::from_fn(|axis| i * a[axis] + j * b[axis] + m * d[axis]))
    }

    fn holds(&self, d: Q) -> bool {
        0 <= self.lo && 0 <= self.hi && self.lo * self.lo <= square(d) && square(d) <= self.hi * self.hi
    }
}

impl Exact {
    /// The place seen from that of the face and the sum of the shares, if every number is small enough: `Exact.fitsFar`.
    pub fn placed(&self, e: i64, spot: &Stray, corners: [P; 3]) -> Option<(P, i128)> {
        let place = spot.place(corners, self.place())?;
        let (sum, most) = (spot.shares.iter().sum::<i64>(), WIDE / i128::from(SHARES));
        let is_small = self.fits(most)
            && e <= FAR
            && small(&[spot.k, spot.l], 2 * TURN)
            && fits(&[spot.lo, spot.hi, spot.gap])
            && sum <= SHARES
            && times(e, spot.k) <= most;
        is_small.then_some((place, i128::from(sum)))
    }

    /// Whether that place on the triangle is further than `e` from the face.
    pub fn is_far(&self, e: i64, spot: &Stray, corners: [P; 3]) -> bool {
        let Some((place, sum)) = self.placed(e, spot, corners) else { return false };
        if e < 0 || sum <= 0 {
            return false;
        }
        let x = times(e, spot.k);
        let axis = |n: P| 0 < mul(n, n) && 0 <= spot.k && mul(n, n) <= times(spot.k, spot.k);
        let is_out = |r: i128, x: i128| spot.hi < sum * (r - x) || sum * (r + x) < spot.lo;
        match *self {
            Self::Plane { n, .. } => axis(n) && sum * x < mul(n, place).abs(),
            Self::Cylinder { n, r, .. } => axis(n) && spot.holds(cross(place, n)) && 0 <= r && is_out(r, x),
            Self::Cone { n, r, t, w, .. } => {
                if !(axis(n) && spot.holds(cross(place, n)) && 0 <= w && 0 <= spot.l) {
                    return false;
                }
                let w = i128::from(w);
                let (wall, x) = ((sum * (w * r) + i128::from(t) * mul(n, place)).abs(), sum * (x * i128::from(spot.l)));
                times(t, t) + w * w <= times(spot.l, spot.l) && (w * spot.hi + x < wall || wall + x < w * spot.lo)
            }
            Self::Ball { r, .. } => spot.holds(place.map(i128::from)) && 0 <= r && is_out(r, i128::from(e)),
            Self::Torus { n, ring, tube, .. } => {
                if !(axis(n) && spot.holds(cross(place, n)) && 0 <= ring && 0 <= tube) {
                    return false;
                }
                let up = mul(n, place) * mul(n, place);
                let (lo, hi) = (spot.lo - sum * ring, spot.hi - sum * ring);
                let (least, most) = (sum * (tube - x), sum * (tube + x));
                let is_inside = tube <= ring && 0 <= tube - x && lo * lo + up < least * least && hi * hi + up < least * least;
                let is_beside = 0 <= spot.gap && (spot.gap <= lo || spot.gap <= -hi || spot.gap == 0);
                is_inside || (is_beside && most * most < spot.gap * spot.gap + up)
            }
        }
    }
}
