//! Where the surface of a part cuts the line between two cubes, from nothing but how full the cubes are.

use super::rules::WAYS;

/// How much of a cube of side 1 lies behind a plane at distance `d` from its middle. `n` has length 1 and points out of
/// the solid.
fn behind(n: [f64; 3], d: f64) -> f64 {
    let mut m = n.map(f64::abs);
    m.sort_by(|a, b| b.total_cmp(a));
    let sum: f64 = m.iter().sum();
    let a = (d + 0.5 * sum).clamp(0.0, sum);
    let cube = |x: f64| x.max(0.0).powi(3);
    let square = |x: f64| x.max(0.0).powi(2);
    if m[1] < 1e-6 {
        a / m[0]
    } else if m[2] < 1e-6 {
        (square(a) - square(a - m[0]) - square(a - m[1])) / (2.0 * m[0] * m[1])
    } else {
        let mut v = cube(a);
        for x in m {
            v -= cube(a - x);
        }
        v += cube(a - m[0] - m[1]) + cube(a - m[0] - m[2]) + cube(a - m[1] - m[2]);
        v / (6.0 * m[0] * m[1] * m[2])
    }
}

/// The plane that stands for the surface inside one cube: where it looks, and how far it is from the middle.
pub(super) fn plane(fill: &dyn Fn([i32; 3]) -> f32) -> Option<([f64; 3], f64)> {
    let own = fill([0; 3]) as f64;
    if !(0.001..=0.999).contains(&own) {
        return None;
    }
    let mut n = [0.0; 3];
    for k in -1i32..=1 {
        for j in -1i32..=1 {
            for i in -1i32..=1 {
                let v = fill([i, j, k]) as f64;
                let p = [i, j, k];
                let near = p.iter().map(|x| 2.0 - x.abs() as f64).product::<f64>();
                for a in 0..3 {
                    n[a] -= p[a] as f64 * near * v;
                }
            }
        }
    }
    let long = n.iter().map(|x| x * x).sum::<f64>().sqrt();
    if long < 1e-6 {
        return None;
    }
    let n = n.map(|x| x / long);
    let (mut low, mut high) = (-0.87, 0.87);
    for _ in 0..40 {
        let d = 0.5 * (low + high);
        if behind(n, d) < own { low = d } else { high = d }
    }
    Some((n, 0.5 * (low + high)))
}

/// How far along `way` from a free cube to a full one the surface lies, from 0 to 1.
pub(super) fn cut(free: Option<([f64; 3], f64)>, full: Option<([f64; 3], f64)>, way: usize) -> f32 {
    let toward = |n: [f64; 3]| (0..3).map(|a| n[a] * WAYS[way][a] as f64).sum::<f64>();
    let (mut sum, mut count) = (0.0, 0.0);
    for (it, start) in [(free, 0.0), (full, 1.0)] {
        if let Some((n, d)) = it {
            let slope = toward(n);
            if slope < -0.05 {
                sum += (start + d / slope).clamp(0.0, 1.0);
                count += 1.0;
            }
        }
    }
    if count == 0.0 { 0.5 } else { (sum / count).clamp(0.02, 1.0) as f32 }
}
