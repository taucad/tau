//! Where a thing is and how it is turned.

use crate::matrix::Matrix;

pub type Vector = [f64; 3];

pub fn add(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] + b[i])
}

pub fn less(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] - b[i])
}

pub fn times(a: Vector, by: f64) -> Vector {
    a.map(|c| c * by)
}

pub fn dot(a: Vector, b: Vector) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: Vector, b: Vector) -> Vector {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub fn length(a: Vector) -> f64 {
    dot(a, a).sqrt()
}

/// `None` for a vector that points nowhere.
pub fn unit(a: Vector) -> Option<Vector> {
    let length = length(a);
    (length.is_normal()).then(|| times(a, 1.0 / length))
}

/// A turn about the origin and a move after it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub at: Vector,
    /// A unit quaternion, the real part first.
    pub turn: [f64; 4],
}

impl Pose {
    pub const HERE: Self = Self { at: [0.0; 3], turn: [1.0, 0.0, 0.0, 0.0] };

    /// How a matrix in millimetres moves and turns, and how much larger it makes things along its own axes. A mirror
    /// image is a negative size along the first of them.
    pub fn of(matrix: &Matrix) -> (Self, Vector) {
        let column = |i: usize| -> Vector { std::array::from_fn(|row| matrix.0[row][i]) };
        let mut size = [0, 1, 2].map(|i| length(column(i)));
        if matrix.determinant() < 0.0 {
            size[0] = -size[0];
        }
        // Taken one after another, so that a sheared one still gives a turn.
        let x = unit(times(column(0), size[0].signum())).unwrap_or([1.0, 0.0, 0.0]);
        let y = less(column(1), times(x, dot(x, column(1))));
        let y = unit(y).or_else(|| unit(cross(column(2), x))).or_else(|| unit(cross([0.0, 0.0, 1.0], x)));
        let y = y.unwrap_or([0.0, 1.0, 0.0]);
        let at = times(column(3), super::MILLIMETRE);
        (Self { at, turn: quaternion([x, y, cross(x, y)]) }, size)
    }

    /// Turn a direction.
    pub fn turned(&self, v: Vector) -> Vector {
        let [w, x, y, z] = self.turn;
        let q = [x, y, z];
        let t = times(cross(q, v), 2.0);
        add(add(v, times(t, w)), cross(q, t))
    }

    pub fn apply(&self, p: Vector) -> Vector {
        add(self.turned(p), self.at)
    }

    pub fn inverse(&self) -> Self {
        let [w, x, y, z] = self.turn;
        let back = Self { at: [0.0; 3], turn: [w, -x, -y, -z] };
        Self { at: times(back.turned(self.at), -1.0), ..back }
    }

    /// `other` first and this one after it.
    pub fn after(&self, other: &Self) -> Self {
        let ([a, b, c, d], [e, f, g, h]) = (self.turn, other.turn);
        let turn = [
            a * e - b * f - c * g - d * h,
            a * f + b * e + c * h - d * g,
            a * g - b * h + c * e + d * f,
            a * h + b * g - c * f + d * e,
        ];
        let size = turn.iter().map(|c| c * c).sum::<f64>().sqrt();
        Self { at: self.apply(other.at), turn: turn.map(|c| c / size) }
    }
}

/// A turn that takes X to this direction.
pub fn facing(axis: Vector) -> [f64; 4] {
    let x = unit(axis).unwrap_or([1.0, 0.0, 0.0]);
    let side = if x[2].abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] };
    let y = unit(cross(side, x)).unwrap_or([0.0, 1.0, 0.0]);
    quaternion([x, y, cross(x, y)])
}

/// The turn that takes the axes to these three.
fn quaternion([x, y, z]: [Vector; 3]) -> [f64; 4] {
    // The largest of the four is found first, so that nothing is divided by almost nothing.
    let squares = [
        1.0 + x[0] + y[1] + z[2],
        1.0 + x[0] - y[1] - z[2],
        1.0 - x[0] + y[1] - z[2],
        1.0 - x[0] - y[1] + z[2],
    ];
    let largest = (0..4).fold(0, |best, i| if squares[i] > squares[best] { i } else { best });
    let twice = squares[largest].sqrt();
    let (a, b, c) = (y[2] - z[1], z[0] - x[2], x[1] - y[0]);
    let (d, e, f) = (x[1] + y[0], x[2] + z[0], y[2] + z[1]);
    let own = twice * twice;
    [[own, a, b, c], [a, own, d, e], [b, d, own, f], [c, e, f, own]][largest].map(|part| part / (2.0 * twice))
}

/// The corners of the box around some points.
pub(crate) fn bounds(points: &[Vector]) -> (Vector, Vector) {
    points.iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), point| {
        (std::array::from_fn(|i| low[i].min(point[i])), std::array::from_fn(|i| high[i].max(point[i])))
    })
}

/// The three directions about which a table that is the same both ways only stretches, and by how much.
pub fn axes(mut table: [Vector; 3]) -> ([Vector; 3], Vector) {
    let mut found = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let size = table.as_flattened().iter().fold(0.0_f64, |most, c| most.max(c.abs()));
    // Jacobi's way: each turn takes one of the three away, and leaves less of the others every time.
    for _ in 0..50 {
        let (i, j) = [(0, 1), (0, 2), (1, 2)]
            .into_iter()
            .fold((0, 1), |most: (usize, usize), at| if table[at.0][at.1].abs() > table[most.0][most.1].abs() { at } else { most });
        if table[i][j].abs() <= size * 1e-17 {
            break;
        }
        let half = (table[j][j] - table[i][i]) / (2.0 * table[i][j]);
        let tan = 1.0_f64.copysign(half) / (half.abs() + (half * half + 1.0).sqrt());
        let cos = 1.0 / (tan * tan + 1.0).sqrt();
        let sin = tan * cos;
        for row in &mut table {
            (row[i], row[j]) = (cos * row[i] - sin * row[j], sin * row[i] + cos * row[j]);
        }
        let (one, other) = (table[i], table[j]);
        table[i] = std::array::from_fn(|k| cos * one[k] - sin * other[k]);
        table[j] = std::array::from_fn(|k| sin * one[k] + cos * other[k]);
        let (one, other) = (found[i], found[j]);
        found[i] = std::array::from_fn(|k| cos * one[k] - sin * other[k]);
        found[j] = std::array::from_fn(|k| sin * one[k] + cos * other[k]);
    }
    (found, [table[0][0], table[1][1], table[2][2]])
}
