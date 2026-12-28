//! Row-major 4×4 affine matrices, following OpenSCAD's transform conventions.

use openrscad_ir::Vec3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Matrix(pub [[f64; 4]; 4]);

/// Sine and cosine of an angle in degrees, exact at multiples of 90°.
fn sin_cos_degrees(degrees: f64) -> (f64, f64) {
    match degrees.rem_euclid(360.0) {
        0.0 => (0.0, 1.0),
        90.0 => (1.0, 0.0),
        180.0 => (0.0, -1.0),
        270.0 => (-1.0, 0.0),
        other => other.to_radians().sin_cos(),
    }
}

impl Matrix {
    pub const IDENTITY: Self = Self::scale([1.0, 1.0, 1.0]);

    pub const fn scale(v: Vec3) -> Self {
        Self([
            [v[0], 0.0, 0.0, 0.0],
            [0.0, v[1], 0.0, 0.0],
            [0.0, 0.0, v[2], 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    pub const fn translate(v: Vec3) -> Self {
        Self([
            [1.0, 0.0, 0.0, v[0]],
            [0.0, 1.0, 0.0, v[1]],
            [0.0, 0.0, 1.0, v[2]],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    /// Euler angles applied X, then Y, then Z.
    pub fn rotate(degrees: Vec3) -> Self {
        let (sx, cx) = sin_cos_degrees(degrees[0]);
        let (sy, cy) = sin_cos_degrees(degrees[1]);
        let (sz, cz) = sin_cos_degrees(degrees[2]);
        Self([
            [cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz, 0.0],
            [cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz, 0.0],
            [-sy, sx * cy, cx * cy, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    /// Reflection across the plane through the origin with normal `v`.
    pub fn mirror(v: Vec3) -> Self {
        let length_squared = v.iter().map(|c| c * c).sum::<f64>();
        if length_squared == 0.0 {
            return Self::IDENTITY;
        }
        let mut out = Self::IDENTITY;
        for (row, a) in v.iter().enumerate() {
            for (column, b) in v.iter().enumerate() {
                out.0[row][column] -= 2.0 * a * b / length_squared;
            }
        }
        out
    }

    /// `self · other`: `other` applies first.
    pub fn then_inside(&self, other: &Self) -> Self {
        let mut out = [[0.0; 4]; 4];
        for (row, cells) in out.iter_mut().enumerate() {
            for (column, cell) in cells.iter_mut().enumerate() {
                *cell = (0..4).map(|k| self.0[row][k] * other.0[k][column]).sum();
            }
        }
        Self(out)
    }

    pub fn apply(&self, p: Vec3) -> Vec3 {
        std::array::from_fn(|row| {
            let m = &self.0[row];
            m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3]
        })
    }

    pub fn determinant(&self) -> f64 {
        let m = &self.0;
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    }

    /// `None` when it flattens space, or nearly.
    pub fn inverse(&self) -> Option<Self> {
        let m = &self.0;
        let determinant = self.determinant();
        if !determinant.is_normal() {
            return None;
        }
        let mut out = Self::IDENTITY;
        for row in 0..3 {
            for column in 0..3 {
                let [a, b] = [1, 2].map(|step| (column + step) % 3);
                let [c, d] = [1, 2].map(|step| (row + step) % 3);
                out.0[row][column] = (m[a][c] * m[b][d] - m[a][d] * m[b][c]) / determinant;
            }
        }
        for row in 0..3 {
            out.0[row][3] = -(0..3).map(|k| out.0[row][k] * m[k][3]).sum::<f64>();
        }
        out.is_finite().then_some(out)
    }

    /// Whether it turns and moves and does nothing else: no mirror and no other size.
    pub fn is_move(&self) -> bool {
        let m = &self.0;
        self.determinant() > 0.0
            && (0..3).all(|a| {
                (0..3).all(|b| {
                    let across = (0..3).map(|row| m[row][a] * m[row][b]).sum::<f64>();
                    (across - f64::from(u8::from(a == b))).abs() < 1e-6
                })
            })
    }

    /// Whether it puts things in the same place, to a ten thousandth of a millimetre.
    pub fn is_near(&self, other: &Self) -> bool {
        (0..3).all(|row| {
            (0..4).all(|column| {
                let most = if column == 3 { 1e-4 } else { 1e-6 };
                (self.0[row][column] - other.0[row][column]).abs() <= most
            })
        })
    }

    pub fn is_finite(&self) -> bool {
        self.0.iter().flatten().all(|c| c.is_finite())
    }

    /// Column-major `f32`, the layout Metal and RealityKit read.
    pub fn to_columns_f32(self) -> Vec<f32> {
        (0..4)
            .flat_map(|column| (0..4).map(move |row| self.0[row][column] as f32))
            .collect()
    }
}
