use crate::scalar::Real;

pub type V3<T> = [T; 3];
pub type P = [f64; 3];

pub fn add<T: Real>(a: &V3<T>, b: &V3<T>) -> V3<T> {
    std::array::from_fn(|i| a[i].clone() + b[i].clone())
}
pub fn sub<T: Real>(a: &V3<T>, b: &V3<T>) -> V3<T> {
    std::array::from_fn(|i| a[i].clone() - b[i].clone())
}
pub fn scale<T: Real>(a: &V3<T>, k: &T) -> V3<T> {
    std::array::from_fn(|i| a[i].clone() * k.clone())
}
pub fn dot<T: Real>(a: &V3<T>, b: &V3<T>) -> T {
    let [x, y, z]: V3<T> = std::array::from_fn(|i| a[i].clone() * b[i].clone());
    x + y + z
}
pub fn cross<T: Real>(a: &V3<T>, b: &V3<T>) -> V3<T> {
    std::array::from_fn(|i| {
        let (j, k) = ((i + 1) % 3, (i + 2) % 3);
        a[j].clone() * b[k].clone() - a[k].clone() * b[j].clone()
    })
}
pub fn norm(a: &P) -> f64 {
    dot(a, a).sqrt()
}
pub fn dist(a: &P, b: &P) -> f64 {
    norm(&sub(a, b))
}
pub fn unit(a: &P) -> P {
    scale(a, &(1.0 / norm(a)))
}
/// `a + k b`
pub fn along(a: &P, k: f64, b: &P) -> P {
    std::array::from_fn(|i| a[i] + k * b[i])
}

/// Solve `rows · x = rhs`. `None` when the rows are dependent.
pub fn solve3(rows: &[P; 3], rhs: P) -> Option<P> {
    let (bc, ca, ab) = (
        cross(&rows[1], &rows[2]),
        cross(&rows[2], &rows[0]),
        cross(&rows[0], &rows[1]),
    );
    let det = dot(&rows[0], &bc);
    if det.abs() < 1e-12 {
        return None;
    }
    Some(std::array::from_fn(|i| {
        (rhs[0] * bc[i] + rhs[1] * ca[i] + rhs[2] * ab[i]) / det
    }))
}

/// An axis-aligned box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub lo: P,
    pub hi: P,
}

impl Bounds {
    pub fn empty() -> Self {
        Bounds {
            lo: [f64::INFINITY; 3],
            hi: [f64::NEG_INFINITY; 3],
        }
    }
    pub fn include(&mut self, p: &P, r: f64) {
        for (i, x) in p.iter().enumerate() {
            self.lo[i] = self.lo[i].min(x - r);
            self.hi[i] = self.hi[i].max(x + r);
        }
    }
    pub fn union(mut self, o: &Bounds) -> Self {
        for i in 0..3 {
            self.lo[i] = self.lo[i].min(o.lo[i]);
            self.hi[i] = self.hi[i].max(o.hi[i]);
        }
        self
    }
    /// Whether the other box is further away than `clear` in some direction.
    pub fn beyond(&self, o: &Bounds, clear: f64) -> bool {
        (0..3).any(|k| (o.lo[k] - self.hi[k]).max(self.lo[k] - o.hi[k]) > clear)
    }

    /// The overlap of both boxes grown by `pad`, if there is any.
    pub fn overlap(&self, o: &Bounds, pad: f64) -> Option<Bounds> {
        let b = Bounds {
            lo: std::array::from_fn(|i| self.lo[i].max(o.lo[i]) - pad),
            hi: std::array::from_fn(|i| self.hi[i].min(o.hi[i]) + pad),
        };
        (0..3).all(|i| b.lo[i] <= b.hi[i]).then_some(b)
    }
    pub fn touches_ball(&self, p: &P, r: f64) -> bool {
        let d: P = std::array::from_fn(|i| (self.lo[i] - p[i]).max(p[i] - self.hi[i]).max(0.0));
        dot(&d, &d) <= r * r
    }
    /// Whether a ray comes into the box grown by `pad`.
    pub fn meets_ray(&self, from: &P, dir: &P, pad: f64) -> bool {
        let (mut enter, mut leave) = (0.0_f64, f64::INFINITY);
        for i in 0..3 {
            let (lo, hi) = (self.lo[i] - pad - from[i], self.hi[i] + pad - from[i]);
            if dir[i] == 0.0 {
                if lo > 0.0 || hi < 0.0 {
                    return false;
                }
                continue;
            }
            let (a, b) = (lo / dir[i], hi / dir[i]);
            enter = enter.max(a.min(b));
            leave = leave.min(a.max(b));
        }
        enter <= leave
    }
    pub fn contains(&self, p: &P) -> bool {
        self.touches_ball(p, 0.0)
    }
    pub fn center(&self) -> P {
        std::array::from_fn(|i| 0.5 * (self.lo[i] + self.hi[i]))
    }
    pub fn diagonal(&self) -> f64 {
        dist(&self.lo, &self.hi)
    }
    /// The area of the largest section, and so about that of a face that fills it.
    pub fn section(&self) -> f64 {
        let [x, y, z] = sub(&self.hi, &self.lo);
        norm(&[y * z, z * x, x * y])
    }
    pub fn corners(&self) -> [P; 8] {
        std::array::from_fn(|k| {
            std::array::from_fn(|i| {
                if k >> i & 1 == 0 {
                    self.lo[i]
                } else {
                    self.hi[i]
                }
            })
        })
    }
    /// Halve the longest side.
    pub fn split(&self) -> [Bounds; 2] {
        let len = sub(&self.hi, &self.lo);
        let i = (0..3).max_by(|&a, &b| len[a].total_cmp(&len[b])).unwrap();
        let mid = 0.5 * (self.lo[i] + self.hi[i]);
        let (mut a, mut b) = (*self, *self);
        a.hi[i] = mid;
        b.lo[i] = mid;
        [a, b]
    }
}
