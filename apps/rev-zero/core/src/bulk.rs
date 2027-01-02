//! Tells whether two solids are the same solid in another place, from numbers alone.
//!
//! A kernel may bake a part's place into its shape, or two files may describe one bolt. Then the names of the shapes
//! differ and only the geometry can say that they are equal. Comparing triangles would need every mesh at hand, and two
//! kernels cut the same surface into different ones. So each shape carries its *bulk*: integrals over its inside and its
//! surface, which do not depend on how that is cut up, and which can be moved, turned, scaled and added without the mesh.
//!
//! Two bulks are compared each in its own principal axes. That also tells a left hand from a right one, which are two
//! parts to whoever makes or buys them.

use std::cell::OnceCell;

use openrscad_geom::Mesh;

use crate::matrix::Matrix;

type V = [f64; 3];
type M = [V; 3];
type T = [M; 3];

/// How far two numbers of the same part may be apart, on a scale where the part has a surface of 1. Points kept as `f32`
/// and a surface that is triangulated again after a move stay below it.
const TOLERANCE: f64 = 2e-5;
/// Two principal axes closer than this are not told apart, as in anything round or square.
const DISTINCT: f64 = 1e-2;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Bulk {
    /// The middle of the surface. Everything else is measured from it.
    pub at: V,
    pub area: f64,
    /// Of the surface: the integral of `x x`, `n n` and `n n x`, with `n` the way it faces.
    pub spread: M,
    pub facing: M,
    pub twist: T,
    /// Of the inside: the integral of 1, `x`, `x x` and `x x x`.
    pub volume: f64,
    pub first: V,
    pub second: M,
    pub third: T,
}

fn vector(f: impl Fn(usize) -> f64) -> V {
    std::array::from_fn(f)
}

fn square(f: impl Fn(usize, usize) -> f64) -> M {
    std::array::from_fn(|i| std::array::from_fn(|j| f(i, j)))
}

fn cube(f: impl Fn(usize, usize, usize) -> f64) -> T {
    std::array::from_fn(|i| std::array::from_fn(|j| std::array::from_fn(|k| f(i, j, k))))
}

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: V, b: V) -> V {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn less(a: V, b: V) -> V {
    vector(|i| a[i] - b[i])
}

fn times(m: &M, v: V) -> V {
    vector(|i| dot(m[i], v))
}

impl Bulk {
    pub const NUMBERS: usize = 89;

    /// For the store.
    pub fn numbers(&self) -> impl Iterator<Item = f64> {
        let flat = |m: M| m.into_iter().flatten();
        let deep = |t: T| t.into_iter().flatten().flatten();
        (self.at.into_iter().chain([self.area]))
            .chain(flat(self.spread))
            .chain(flat(self.facing))
            .chain(deep(self.twist))
            .chain([self.volume])
            .chain(self.first)
            .chain(flat(self.second))
            .chain(deep(self.third))
    }

    pub fn from_numbers(numbers: &[f64; Self::NUMBERS]) -> Self {
        let mut rest = numbers.iter().copied();
        let mut next = || rest.next().unwrap_or_default();
        fn row(next: &mut impl FnMut() -> f64) -> V {
            std::array::from_fn(|_| next())
        }
        fn flat(next: &mut impl FnMut() -> f64) -> M {
            std::array::from_fn(|_| row(next))
        }
        fn deep(next: &mut impl FnMut() -> f64) -> T {
            std::array::from_fn(|_| flat(next))
        }
        Self {
            at: row(&mut next),
            area: next(),
            spread: flat(&mut next),
            facing: flat(&mut next),
            twist: deep(&mut next),
            volume: next(),
            first: row(&mut next),
            second: flat(&mut next),
            third: deep(&mut next),
        }
    }

    /// `None` when there is no surface.
    pub fn of(mesh: &Mesh) -> Option<Self> {
        let triangles = || mesh.tris.iter().map(|t| t.map(|v| mesh.verts[v as usize]));
        let normal = |[a, b, c]: [V; 3]| cross(less(b, a), less(c, a)).map(|n| n / 2.0);
        let (mut area, mut middle) = (0.0, [0.0; 3]);
        for t in triangles() {
            let n = normal(t);
            let size = dot(n, n).sqrt();
            area += size;
            middle = vector(|i| middle[i] + size * (t[0][i] + t[1][i] + t[2][i]) / 3.0);
        }
        if !(area > 0.0 && area.is_finite()) {
            return None;
        }
        let at = middle.map(|x| x / area);
        let mut bulk = Self { at, area, ..Self::default() };
        for t in triangles() {
            let size = dot(normal(t), normal(t)).sqrt();
            if size <= 0.0 {
                continue;
            }
            let n = normal(t).map(|x| x / size);
            let [a, b, c] = t.map(|p| less(p, at));
            let volume = dot(a, cross(b, c)) / 6.0;
            let sum = vector(|i| a[i] + b[i] + c[i]);
            let pairs = square(|i, j| a[i] * a[j] + b[i] * b[j] + c[i] * c[j]);
            bulk.volume += volume;
            for i in 0..3 {
                bulk.first[i] += volume / 4.0 * sum[i];
                for j in 0..3 {
                    let two = sum[i] * sum[j] + pairs[i][j];
                    bulk.spread[i][j] += size / 12.0 * two;
                    bulk.facing[i][j] += size * n[i] * n[j];
                    bulk.second[i][j] += volume / 20.0 * two;
                    for k in 0..3 {
                        bulk.twist[i][j][k] += size / 3.0 * n[i] * n[j] * sum[k];
                        let three = sum[i] * sum[j] * sum[k]
                            + sum[i] * pairs[j][k]
                            + sum[j] * pairs[i][k]
                            + sum[k] * pairs[i][j]
                            + 2.0 * (a[i] * a[j] * a[k] + b[i] * b[j] * b[k] + c[i] * c[j] * c[k]);
                        bulk.third[i][j][k] += volume / 120.0 * three;
                    }
                }
            }
        }
        Some(bulk)
    }

    /// The same, measured from another middle.
    fn about(&self, at: V) -> Self {
        let d = less(self.at, at);
        let (f, s) = (self.first, &self.second);
        Self {
            at,
            spread: square(|i, j| self.spread[i][j] + self.area * d[i] * d[j]),
            twist: cube(|i, j, k| self.twist[i][j][k] + self.facing[i][j] * d[k]),
            first: vector(|i| f[i] + self.volume * d[i]),
            second: square(|i, j| s[i][j] + f[i] * d[j] + d[i] * f[j] + self.volume * d[i] * d[j]),
            third: cube(|i, j, k| {
                self.third[i][j][k]
                    + s[i][j] * d[k]
                    + s[i][k] * d[j]
                    + s[j][k] * d[i]
                    + f[i] * d[j] * d[k]
                    + f[j] * d[i] * d[k]
                    + f[k] * d[i] * d[j]
                    + self.volume * d[i] * d[j] * d[k]
            }),
            ..*self
        }
    }

    /// Two bodies as one.
    pub fn with(&self, other: &Self) -> Self {
        let area = self.area + other.area;
        let at = vector(|i| (self.at[i] * self.area + other.at[i] * other.area) / area);
        let (a, b) = (self.about(at), other.about(at));
        Self {
            at,
            area,
            volume: a.volume + b.volume,
            first: vector(|i| a.first[i] + b.first[i]),
            spread: square(|i, j| a.spread[i][j] + b.spread[i][j]),
            facing: square(|i, j| a.facing[i][j] + b.facing[i][j]),
            second: square(|i, j| a.second[i][j] + b.second[i][j]),
            twist: cube(|i, j, k| a.twist[i][j][k] + b.twist[i][j][k]),
            third: cube(|i, j, k| a.third[i][j][k] + b.third[i][j][k]),
        }
    }

    /// Turned by `q`, which may also mirror, and `scale` times as large, about its middle.
    fn turned(&self, q: &M, scale: f64) -> Self {
        let two = |m: &M, by: f64| {
            let half = square(|i, j| dot(q[i], vector(|a| m[a][j])));
            square(|i, j| by * dot(half[i], q[j]))
        };
        let three = |t: &T, by: f64| {
            let layers: T = std::array::from_fn(|k| two(&square(|a, b| t[a][b][k]), by));
            cube(|i, j, k| dot(q[k], vector(|c| layers[c][i][j])))
        };
        let power = |n| scale.powi(n);
        Self {
            at: self.at,
            area: self.area * power(2),
            spread: two(&self.spread, power(4)),
            facing: two(&self.facing, power(2)),
            twist: three(&self.twist, power(3)),
            volume: self.volume * power(3),
            first: times(q, self.first).map(|x| x * power(4)),
            second: two(&self.second, power(5)),
            third: three(&self.third, power(6)),
        }
    }

    /// Where a placement puts it. `None` when that stretches it more one way than another, which the integrals over a
    /// surface cannot follow.
    pub fn placed(&self, by: &Matrix) -> Option<Self> {
        let scale = by.determinant().abs().cbrt();
        let q = square(|i, j| by.0[i][j] / scale);
        let is_even = (0..3).all(|i| (0..3).all(|j| (dot(q[i], q[j]) - f64::from(u8::from(i == j))).abs() < 1e-6));
        (scale.is_finite() && is_even).then(|| Self { at: by.apply(self.at), ..self.turned(&q, scale) })
    }

    /// What there is to compare of it. It costs a hundred times a comparison, so whoever compares one with many keeps it.
    pub fn form(self) -> Form {
        let identity = square(|i, j| f64::from(u8::from(i == j)));
        let unit = self.turned(&identity, self.area.sqrt().recip());
        let (lengths, along) = axes(&unit.spread);
        Form { area: self.area, unit, lengths, along, traits: OnceCell::new() }
    }

    fn matches(&self, other: &Self) -> bool {
        near(&self.first, &other.first)
            && near(self.facing.as_flattened(), other.facing.as_flattened())
            && near(self.second.as_flattened(), other.second.as_flattened())
            && near(self.twist.as_flattened().as_flattened(), other.twist.as_flattened().as_flattened())
            && near(self.third.as_flattened().as_flattened(), other.third.as_flattened().as_flattened())
    }

    /// Numbers that stay the same however it is turned, for a shape whose axes are not all known. The last ones change
    /// their sign in a mirror. A thing that is alike along all three axes, such as a ball or a cube, gives them nothing
    /// to hold on to, so a left and a right one of those can pass for the same.
    fn traits(&self) -> [f64; 21] {
        let length = |list: &[f64]| list.iter().map(|x| x * x).sum::<f64>().sqrt();
        let along = |t: &T| vector(|k| t[0][0][k] + t[1][1][k] + t[2][2][k]);
        let across = |t: &T| vector(|k| t[k][0][0] + t[k][1][1] + t[k][2][2]);
        let through = |a: &M, b: &M| (0..3).map(|i| dot(a[i], b[i])).sum::<f64>();
        let (pull, turn, lean) = (along(&self.third), along(&self.twist), across(&self.twist));
        // How the surface winds round an axis: nothing for a plain screw's head, and not for its thread.
        let wind = |m: &M| {
            (0..3)
                .map(|l| {
                    let t = &self.twist[l];
                    let turned = [t[1][2] - t[2][1], t[2][0] - t[0][2], t[0][1] - t[1][0]];
                    dot(m[l], turned)
                })
                .sum::<f64>()
        };
        let ((f, _), (s, _)) = (axes(&self.facing), axes(&self.second));
        [
            f[0],
            f[1],
            f[2],
            s[0],
            s[1],
            s[2],
            length(&self.first),
            length(self.third.as_flattened().as_flattened()),
            length(self.twist.as_flattened().as_flattened()),
            length(&pull),
            length(&turn),
            length(&lean),
            dot(self.first, times(&self.spread, self.first)),
            dot(turn, self.first),
            through(&self.facing, &self.spread),
            through(&self.second, &self.spread),
            wind(&self.spread),
            wind(&self.second),
            wind(&self.facing),
            dot(self.first, cross(lean, turn)),
            dot(lean, cross(times(&self.spread, lean), turn)),
        ]
    }
}

/// A bulk as it is compared: as large as all others, with its principal axes.
pub(crate) struct Form {
    area: f64,
    unit: Bulk,
    lengths: V,
    along: M,
    /// Only for one whose axes are not all known.
    traits: OnceCell<[f64; 21]>,
}

impl Form {
    /// Whether one is the other, turned and moved.
    pub fn is_like(&self, other: &Self) -> bool {
        // Lengths are compared as shares of the part, so a small part is held to the same standard as a large one.
        if (self.area - other.area).abs() > TOLERANCE * self.area.max(other.area) {
            return false;
        }
        let p = self.lengths;
        if !near(&p, &other.lengths) || (self.unit.volume - other.unit.volume).abs() > TOLERANCE {
            return false;
        }
        let apart = |i: usize| p[i] - p[i + 1] > DISTINCT * p[0];
        if apart(0) && apart(1) {
            // The axes are known but not which way each points. Two turns of a half leave a right hand right.
            let a = self.unit.turned(&self.along, 1.0);
            return [[1.0, 1.0, 1.0], [1.0, -1.0, -1.0], [-1.0, 1.0, -1.0], [-1.0, -1.0, 1.0]]
                .iter()
                .any(|flip| a.matches(&other.unit.turned(&square(|i, j| flip[i] * other.along[i][j]), 1.0)));
        }
        near(self.traits(), other.traits())
    }

    fn traits(&self) -> &[f64; 21] {
        self.traits.get_or_init(|| self.unit.traits())
    }
}

fn near(a: &[f64], b: &[f64]) -> bool {
    a.iter().zip(b).all(|(a, b)| (a - b).abs() <= TOLERANCE)
}

/// The principal axes of a symmetric matrix as the rows of a right-handed turn, longest first, with their lengths.
/// Jacobi's method.
fn axes(of: &M) -> (V, M) {
    let mut m = *of;
    let mut q = square(|i, j| f64::from(u8::from(i == j)));
    for _ in 0..12 {
        for (i, j) in [(0, 1), (0, 2), (1, 2)] {
            if m[i][j] == 0.0 {
                continue;
            }
            let angle = 0.5 * (2.0 * m[i][j]).atan2(m[i][i] - m[j][j]);
            let (s, c) = angle.sin_cos();
            let turn = |a: V, b: V| (vector(|k| c * a[k] + s * b[k]), vector(|k| c * b[k] - s * a[k]));
            (m[i], m[j]) = turn(m[i], m[j]);
            for row in &mut m {
                (row[i], row[j]) = (c * row[i] + s * row[j], c * row[j] - s * row[i]);
            }
            (q[i], q[j]) = turn(q[i], q[j]);
        }
    }
    let mut order = [0, 1, 2];
    order.sort_by(|a, b| m[*b][*b].total_cmp(&m[*a][*a]));
    let mut rows = order.map(|i| q[i]);
    rows[2] = cross(rows[0], rows[1]);
    (order.map(|i| m[i][i]), rows)
}
