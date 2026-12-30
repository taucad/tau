//! Closed surfaces of triangles, as a real part's are.

use std::f64::consts::PI;

use rev_zero_analysis::{Mesh, Touch};

/// Pulls rings of points up along z into a wall for each, and closes both ends with `caps`. Every ring runs with the
/// solid on its left.
fn block(rings: &[Vec<[f64; 2]>], caps: &[[usize; 3]], height: f64) -> Mesh {
    let flat: Vec<[f64; 2]> = rings.concat();
    let n = flat.len() as u32;
    let points = [0.0, height].iter().flat_map(|z| flat.iter().map(move |p| [p[0], p[1], *z])).collect();
    let mut triangles = vec![];
    let mut first = 0;
    for ring in rings {
        let len = ring.len() as u32;
        for i in 0..len {
            let (a, b) = (first + i, first + (i + 1) % len);
            triangles.extend([[a, b, b + n], [a, b + n, a + n]]);
        }
        first += len;
    }
    for cap in caps {
        let [a, b, c] = cap.map(|i| i as u32);
        triangles.extend([[a, c, b], [a + n, b + n, c + n]]);
    }
    Mesh { points, triangles }
}

/// A flat outline that a fan from its first point covers.
pub fn plate(outline: Vec<[f64; 2]>, height: f64) -> Mesh {
    let caps: Vec<_> = (2..outline.len()).map(|i| [0, i - 1, i]).collect();
    block(&[outline], &caps, height)
}

pub fn bar(x: f64, y: f64, z: f64) -> Mesh {
    plate(vec![[0.0, 0.0], [x, 0.0], [x, y], [0.0, y]], z)
}

/// A quarter of a plate with a hole of `radius` round 0: from the hole out to an edge that `outer` gives for each angle.
pub fn quarter(radius: f64, outer: impl Fn(f64) -> [f64; 2], height: f64, many: usize) -> Mesh {
    let angle = |i: usize| 0.5 * PI * i as f64 / many as f64;
    let mut points: Vec<[f64; 2]> = (0..=many).map(|i| outer(angle(i))).collect();
    points.extend((0..=many).rev().map(|i| [radius * angle(i).cos(), radius * angle(i).sin()]));
    // Exactly on the two planes that cut it.
    (points[many][0], points[0][1], points[many + 1][0], points[2 * many + 1][1]) = (0.0, 0.0, 0.0, 0.0);
    let last = 2 * many + 1;
    let caps: Vec<_> = (0..many).flat_map(|i| [[i, i + 1, last - i - 1], [i, last - i - 1, last - i]]).collect();
    block(&[points], &caps, height)
}

/// For [`quarter`]: a rectangle. No facet runs across its corner when `many` facets meet it.
pub fn rectangle(wide: f64, high: f64, many: usize) -> impl Fn(f64) -> [f64; 2] {
    let corner = high.atan2(wide);
    let step = 0.5 * PI / many as f64;
    move |a| {
        if (a - corner).abs() <= 0.5 * step {
            return [wide, high];
        }
        let far = if a < corner { wide / a.cos() } else { high / a.sin() };
        [far * a.cos(), far * a.sin()]
    }
}

/// A block from 0 to `side` with a ball-shaped hollow, both of `many` by `many` facets for each of six sides.
pub fn hollow(side: f64, middle: [f64; 3], radius: f64, many: u32) -> Mesh {
    let mut mesh = Mesh::default();
    for is_inner in [false, true] {
        for face in 0..6 {
            let first = mesh.points.len() as u32;
            let (axis, sign) = (face / 2, if face % 2 == 0 { 1.0 } else { -1.0 });
            for j in 0..=many {
                for i in 0..=many {
                    let [u, v] = [i, j].map(|k| 2.0 * f64::from(k) / f64::from(many) - 1.0);
                    let mut p = [0.0; 3];
                    (p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3]) = (sign, u * sign, v);
                    mesh.points.push(if is_inner {
                        let p = [p[0], p[1], p[2]].map(|v: f64| (v * PI / 4.0).tan());
                        let long = p.iter().map(|v| v * v).sum::<f64>().sqrt();
                        std::array::from_fn(|x| middle[x] + radius * p[x] / long)
                    } else {
                        p.map(|v| side * (v + 1.0) / 2.0)
                    });
                }
            }
            for j in 0..many {
                for i in 0..many {
                    let a = first + j * (many + 1) + i;
                    let [b, c, d] = [a + 1, a + many + 2, a + many + 1];
                    let two = if is_inner { [[a, c, b], [a, d, c]] } else { [[a, b, c], [a, c, d]] };
                    mesh.triangles.extend(two);
                }
            }
        }
    }
    mesh
}

/// Says the same of every triangle whose corners are all on a face.
pub fn touch(mesh: &Mesh, touch: &mut Vec<Touch>, with: Touch, face: impl Fn([f64; 3]) -> bool) {
    touch.resize(mesh.triangles.len(), Touch::default());
    for (t, touch) in mesh.triangles.iter().zip(touch) {
        if t.iter().all(|c| face(mesh.points[*c as usize])) {
            *touch = with;
        }
    }
}
