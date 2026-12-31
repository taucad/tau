//! Shapes made of triangles, and a table that compares numbers with their formulas.

#![allow(dead_code)]

use std::f64::consts::PI;

use rev_zero_analysis::{Fill, Grid, Held, Mesh, Physics, Problem, Refusal, Values};

/// A flat outline pulled up along z, with holes: every ring runs with the solid on its left.
pub fn block(rings: &[Vec<[f64; 2]>], caps: &[[usize; 3]], height: f64) -> Mesh {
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

pub fn bar(x: f64, y: f64, z: f64) -> Mesh {
    block(&[vec![[0.0, 0.0], [x, 0.0], [x, y], [0.0, y]]], &[[0, 1, 2], [0, 2, 3]], z)
}

/// Between an outer ring and an inner one with as many points, which starts at the same angle.
pub fn ring(outer: Vec<[f64; 2]>, inner: Vec<[f64; 2]>, height: f64) -> Mesh {
    let n = outer.len();
    let caps: Vec<_> = (0..n).flat_map(|i| [[i, (i + 1) % n, 2 * n - 1 - (i + 1) % n], [i, 2 * n - 1 - (i + 1) % n, 2 * n - 1 - i]]).collect();
    block(&[outer, inner.into_iter().rev().collect()], &caps, height)
}

pub fn circle(middle: [f64; 2], radius: f64, many: usize) -> Vec<[f64; 2]> {
    (0..many).map(|i| 2.0 * PI * i as f64 / many as f64).map(|a| [middle[0] + radius * a.cos(), middle[1] + radius * a.sin()]).collect()
}

/// Triangles whose every corner is on some face.
pub fn on(mesh: &Mesh, face: impl Fn([f64; 3]) -> bool) -> Vec<u32> {
    let all = |t: &[u32; 3]| t.iter().all(|c| face(mesh.points[*c as usize]));
    mesh.triangles.iter().enumerate().filter(|(_, t)| all(t)).map(|(i, _)| i as u32).collect()
}

pub fn grid(mesh: &Mesh, side: f64) -> Result<Grid, Refusal> {
    let bound = |pick: fn(f64, f64) -> f64, from: f64| mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    Grid::round(bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY), side)
}

pub fn blank(grid: Grid, fill: Fill, physics: Physics, material: Values) -> Problem {
    Problem { grid, fill, region: vec![], physics, material: vec![material], held: vec![], loads: vec![], film: vec![] }
}

/// Holds all three values of the nodes on a face.
pub fn clamp(problem: &Problem, face: impl Fn([f64; 3]) -> bool) -> Vec<Held> {
    let nodes = problem.nodes().into_iter().filter(|n| face(problem.grid.at(*n)));
    nodes.flat_map(|node| (0..3).map(move |axis| Held { node, axis, value: 0.0 })).collect()
}

#[derive(Default)]
pub struct Table {
    pub failed: bool,
}

impl Table {
    pub fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        println!("{} {what:<62} {got:>11.5} {known:>11.5} {unit:<5} {:>+6.2}% of {:.1}%", if fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    pub fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

/// An outline of radius and height, with the solid on its left, turned about z.
pub fn turned(outline: &[[f64; 2]], many: usize) -> Mesh {
    let n = outline.len();
    let angle = |k: usize| 2.0 * PI * (k % many) as f64 / many as f64;
    let points = (0..many).flat_map(|k| outline.iter().map(move |[r, z]| [r * angle(k).cos(), r * angle(k).sin(), *z])).collect();
    let mut triangles = vec![];
    for k in 0..many {
        for i in 0..n {
            let j = (i + 1) % n;
            let corner = |k: usize, i: usize| (if outline[i][0] == 0.0 { i } else { k % many * n + i }) as u32;
            let [a, b, c, d] = [corner(k, i), corner(k + 1, i), corner(k + 1, j), corner(k, j)];
            triangles.extend([[a, b, c], [a, c, d]].into_iter().filter(|[a, b, c]| a != b && b != c && c != a));
        }
    }
    Mesh { points, triangles }
}

/// Turned about y by an angle.
pub fn leaning(mesh: &Mesh, angle: f64) -> Mesh {
    let (sin, cos) = angle.sin_cos();
    Mesh { points: mesh.points.iter().map(|[x, y, z]| [cos * x + sin * z, *y, cos * z - sin * x]).collect(), triangles: mesh.triangles.clone() }
}
