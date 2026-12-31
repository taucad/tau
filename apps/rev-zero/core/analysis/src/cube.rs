//! The matrices of one cube of side 1. All cubes of a material are alike, so there is one for each material.

use crate::rules;

/// Where the sums are taken: two points along each edge, which is exact for what is summed here.
pub(crate) fn points() -> impl Iterator<Item = [f64; 3]> {
    let g = 1.0 / 3f64.sqrt();
    (0..8).map(move |c| rules::corner(c).map(|s| if s == 1 { g } else { -g }))
}

/// How fast the share of corner `c` grows along x, y and z, at a place from -1 to 1.
pub fn slope(c: usize, at: [f64; 3]) -> [f64; 3] {
    let sign = rules::corner(c).map(|s| if s == 1 { 1.0 } else { -1.0 });
    let part: [f64; 3] = std::array::from_fn(|x| 0.5 * (1.0 + sign[x] * at[x]));
    [sign[0] * part[1] * part[2], part[0] * sign[1] * part[2], part[0] * part[1] * sign[2]]
}

/// The strain (xx, yy, zz, yz, zx, xy; the last three count both ways) when a corner with this slope moves along `axis`.
pub fn strain(slope: [f64; 3], axis: usize) -> [f64; 6] {
    let [x, y, z] = slope;
    match axis {
        0 => [x, 0.0, 0.0, 0.0, z, y],
        1 => [0.0, y, 0.0, z, 0.0, x],
        _ => [0.0, 0.0, z, y, x, 0.0],
    }
}

/// How many ways a cube has to change its shape: three for each corner, and the inner ones.
pub(crate) const ALL: usize = 33;

/// The strain at a place for each way.
pub(crate) fn strains(p: [f64; 3]) -> [[f64; 6]; ALL] {
    std::array::from_fn(|i| {
        if i < 24 {
            strain(slope(i / 3, p), i % 3)
        } else {
            let mode = (i - 24) / 3;
            strain(std::array::from_fn(|x| if x == mode { -4.0 * p[x] } else { 0.0 }), i % 3)
        }
    })
}

/// Works the inner ways out and leaves rows for the corners' 24 alone. A row may go on past `ALL` with what acts.
fn without_inner<const N: usize>(k: &mut [[f64; N]]) {
    for q in (24..ALL).rev() {
        let pivot = k[q];
        for row in k.iter_mut().take(q) {
            let f = row[q] / pivot[q];
            for (v, p) in row.iter_mut().zip(&pivot) {
                *v -= f * p;
            }
        }
    }
}

/// Stiffness against bending and pulling, 24 by 24, for `stiffness` in the order of [`strain`].
///
/// Three inner modes for each direction (Wilson and Taylor) are worked out and removed again. Without them a cube
/// cannot bend, and a wall one cube thick comes out a third too stiff.
pub fn solid(stiffness: &[[f64; 6]; 6]) -> Vec<f64> {
    let mut k = with_warmth(stiffness, &[0.0; 6]);
    without_inner(&mut k);
    // Rounding leaves it a hair off its mirror image.
    (0..24 * 24).map(|i| 0.5 * (k[i / 24][i % 24] + k[i % 24][i / 24])).collect()
}

/// The same for a cube of which only some is solid. `weights` go with the places that `strains` are for, and `powers`
/// are 1, x, x², y and so on over what is solid. `None` when that is nothing to speak of.
///
/// `warm` are columns to go with it: what a kelvin of growth pushes with, and at each place the share of what is there
/// that each column has. They come after the 24 by 24, as in [`warmth`].
pub(crate) fn solid_in_part<const WARM: usize, const N: usize>(
    stiffness: &[[f64; 6]; 6],
    strains: &[[[f64; 6]; ALL]],
    weights: &[f64],
    powers: &[f64],
    warm: Option<(&[f64; 6], &[[f64; WARM]])>,
) -> Option<(Vec<f64>, Vec<f64>)> {
    const { assert!(N == ALL + WARM) };
    // An inner way must not take part in an even stretch, so each one is measured from the middle of what is solid.
    let middle = [powers[1], powers[3], powers[9]].map(|p| p / powers[0]);
    let inner: [[f64; 6]; 9] = std::array::from_fn(|i| {
        let mode = i / 3;
        strain(std::array::from_fn(|x| if x == mode { 4.0 * middle[x] } else { 0.0 }), i % 3)
    });
    let mut k = vec![[0.0; N]; ALL];
    for (at, (strains, weight)) in strains.iter().zip(weights).enumerate() {
        let mut strains = *strains;
        for (s, i) in strains[24..].iter_mut().zip(&inner) {
            s.iter_mut().zip(i).for_each(|(s, i)| *s += i);
        }
        let stresses = strains.map(|e| times(stiffness, &e).map(|s| s * weight));
        for (row, e) in k.iter_mut().zip(&strains) {
            row.iter_mut().zip(&stresses).for_each(|(v, s)| *v += dot(e, s));
            if let Some((push, shares)) = warm {
                let push = weight * dot(e, push);
                row[ALL..].iter_mut().zip(&shares[at]).for_each(|(v, s)| *v += push * s);
            }
        }
    }
    // An inner way that nearly nothing resists is held by a little of what a full cube resists with.
    for i in 24..ALL {
        k[i][i] += 1e-3 * powers[0] * stiffness[i % 3][i % 3];
    }
    without_inner(&mut k);
    let warm: Vec<f64> = k[..24].iter().flat_map(|row| &row[ALL..]).copied().collect();
    let k: Vec<f64> = (0..24 * 24).map(|i| 0.5 * (k[i / 24][i % 24] + k[i % 24][i / 24])).collect();
    k.iter().chain(&warm).all(|v| v.is_finite()).then_some((k, warm))
}

/// What pushes on the 24 values of the corners for each corner that is 1 K warmer, 24 by 8. `growth` is the strain for
/// each kelvin. The inner modes are in it, so a wall one cube thick bends when one side of it is warmer.
pub fn warmth(stiffness: &[[f64; 6]; 6], growth: &[f64; 6]) -> Vec<f64> {
    let mut k = with_warmth(stiffness, growth);
    without_inner(&mut k);
    (0..24 * 8).map(|i| k[i / 8][ALL + i % 8]).collect()
}

/// The stiffness of all ways, and in the last eight columns what warmth at each corner does.
fn with_warmth(stiffness: &[[f64; 6]; 6], growth: &[f64; 6]) -> Vec<[f64; ALL + 8]> {
    let mut k = vec![[0.0; ALL + 8]; ALL];
    let grown = times(stiffness, growth);
    for p in points() {
        let strains = strains(p);
        let stresses = strains.map(|e| times(stiffness, &e));
        let share: [f64; 8] = std::array::from_fn(|c| {
            let step = rules::corner(c);
            (0..3).map(|x| 0.5 * (1.0 + if step[x] == 1 { p[x] } else { -p[x] })).product()
        });
        for (row, e) in k.iter_mut().zip(&strains) {
            for (v, s) in row.iter_mut().zip(&stresses) {
                *v += dot(e, s) / 8.0;
            }
            for (v, s) in row[ALL..].iter_mut().zip(share) {
                *v += dot(e, &grown) * s / 8.0;
            }
        }
    }
    k
}

/// What passes between the corners, 8 by 8, for heat, charge, current, seepage and sound.
pub fn flux(conductivity: &[[f64; 3]; 3]) -> Vec<f64> {
    let mut k = vec![0.0; 64];
    for p in points() {
        let slopes: [[f64; 3]; 8] = std::array::from_fn(|c| slope(c, p));
        for (i, v) in k.iter_mut().enumerate() {
            *v += dot(&slopes[i / 8], &times(conductivity, &slopes[i % 8])) / 8.0;
        }
    }
    k
}

/// The most that a matrix can give, measured by its own diagonal. A whole grid of cubes, however full each one is,
/// can never give more than the most of its cubes, so this holds for the grid too and nothing has to be tried on it.
///
/// It is guessed from below by trying, and raised until elimination shows that nothing is above it. `None` when there
/// is no such number, for a matrix that makes no sense.
pub fn most(matrix: &[f64], n: usize) -> Option<f64> {
    let mut v: Vec<f64> = (0..n).map(|i| 1.0 + ((i * 7919) % 101) as f64 / 50.0 * if i % 2 == 0 { 1.0 } else { -1.0 }).collect();
    let mut most = 0.0;
    for _ in 0..100 {
        let w: Vec<f64> = (0..n).map(|i| dot(&matrix[i * n..][..n], &v) / matrix[i * n + i]).collect();
        most = dot(&w, &w).sqrt();
        v = w.iter().map(|x| x / most).collect();
    }
    // The last thousandth covers what single precision rounds away.
    std::iter::successors(Some(most), |m| Some(m * 1.01)).take(400).find(|m| is_above(matrix, n, *m)).map(|m| m * 1.001)
}

/// Whether `most` times the diagonal, less the matrix, never gives anything negative: no pivot of its elimination is.
fn is_above(matrix: &[f64], n: usize, most: f64) -> bool {
    let mut m: Vec<f64> = (0..n * n).map(|i| if i / n == i % n { most * matrix[i] - matrix[i] } else { -matrix[i] }).collect();
    for i in 0..n {
        let pivot = m[i * n + i];
        // Far above what rounding can do to it.
        if pivot.is_nan() || pivot <= 1e-9 * matrix[i * n + i] {
            return false;
        }
        for j in i + 1..n {
            let f = m[j * n + i] / pivot;
            for k in i..n {
                m[j * n + k] -= f * m[i * n + k];
            }
        }
    }
    true
}

pub(crate) fn times<const N: usize>(matrix: &[[f64; N]; N], v: &[f64; N]) -> [f64; N] {
    std::array::from_fn(|i| dot(&matrix[i], v))
}

pub(crate) fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
