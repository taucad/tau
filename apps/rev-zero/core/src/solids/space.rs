//! Points and vectors.

pub type P = [f64; 3];

pub fn add(a: P, b: P) -> P {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn scale(a: P, by: f64) -> P {
    a.map(|c| c * by)
}

pub fn dot(a: P, b: P) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: P, b: P) -> P {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub fn length(a: P) -> f64 {
    dot(a, a).sqrt()
}

pub fn distance(a: P, b: P) -> f64 {
    length(sub(a, b))
}

/// No direction when it has no length.
pub fn unit(a: P) -> P {
    let long = length(a);
    if long > 0.0 { scale(a, 1.0 / long) } else { [0.0; 3] }
}

/// The point `share` of the way from one to the other.
pub fn mix(a: P, b: P, share: f64) -> P {
    [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share]
}

/// The lowest and the highest corner of the box around points.
pub fn bounds<'a>(points: impl IntoIterator<Item = &'a P>) -> (P, P) {
    points.into_iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), p| {
        (std::array::from_fn(|i| low[i].min(p[i])), std::array::from_fn(|i| high[i].max(p[i])))
    })
}

/// Points where `dot(normal, p) == offset`. The normal has length one.
#[derive(Clone, Copy, Debug)]
pub struct Plane {
    pub normal: P,
    pub offset: f64,
}

impl Plane {
    pub fn through(point: P, normal: P) -> Self {
        Self { normal, offset: dot(normal, point) }
    }

    /// How far a point is on the side the normal points to.
    pub fn above(&self, p: P) -> f64 {
        dot(self.normal, p) - self.offset
    }
}
