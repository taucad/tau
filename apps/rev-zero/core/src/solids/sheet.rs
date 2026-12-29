//! Finds the middle of a thin part: a cloth, a can, a folded bracket.

use super::even::{Mesh, even};
use super::regular::{axes, regular};
use super::space::{P, add, cross, dot, length, mix, scale, unit};
use super::surface::Surface;
use super::{Shape, Unfit};
use crate::kernel::Stop;

#[derive(Clone, Debug, PartialEq)]
pub struct Sheet {
    pub points: Vec<P>,
    /// All look to the same side.
    pub triangles: Vec<[u32; 3]>,
    /// The mean, in millimetres.
    pub thickness: f64,
    /// The area of the middle, in square millimetres.
    pub area: f64,
    /// The share of the points inside the outline that have six neighbours, from 0 to 1. The solver bends a sheet rightly
    /// where they do. Flat, folded and rolled sheets are regular nearly everywhere; a dome cannot be.
    pub regularity: f64,
}

/// The share of the area that a grid may miss.
const OFF: f64 = 0.03;

pub fn sheet(shape: &Shape, spacing: f64, stop: &Stop) -> Result<Sheet, Unfit> {
    shape.check()?;
    // The two sides have most of the surface, so this is about the thickness, and never above it.
    let about = 2.0 * shape.volume() / shape.area();
    if !(about > 0.0 && about < 0.25 * (shape.area() / 2.0).sqrt()) {
        return Err(Unfit::NotASheet);
    }
    let spacing = if spacing.is_finite() { spacing.max(1e-2) } else { return Err(Unfit::TooCoarse) };
    let whole = Surface::new(&shape.points, &shape.triangles);
    let mesh = Mesh { points: shape.points.clone(), triangles: shape.triangles.clone() };
    // A triangle of a side has the other side right behind it. One of the rim has the length of the sheet there.
    let behind: Vec<Option<(f64, usize)>> =
        (0..mesh.triangles.len()).map(|t| behind(&mesh, t, &whole).filter(|(far, _)| *far < 3.0 * about)).collect();
    stop.check()?;
    let (names, areas) = sides(&mesh, &behind);
    let mut order: Vec<usize> = (0..areas.len()).collect();
    order.sort_by(|a, b| areas[*b].total_cmp(&areas[*a]).then(a.cmp(b)));
    let (Some(&first), Some(&second)) = (order.first(), order.get(1)) else { return Err(Unfit::NotASheet) };
    // They face each other, are about as large, and are most of what there is.
    let faces: f64 = (0..names.len())
        .filter(|t| names[*t] == Some(first) && behind[*t].is_some_and(|(_, other)| names[other] == Some(second)))
        .map(|t| length(mesh.cross(&mesh.triangles[t])) / 2.0)
        .sum();
    if areas[second] < 0.5 * areas[first] || areas[first] + areas[second] < 0.6 * shape.area() || faces < 0.7 * areas[first] {
        return Err(Unfit::NotASheet);
    }
    let only = |side: usize| -> Vec<[u32; 3]> {
        (0..names.len()).filter(|t| names[*t] == Some(side)).map(|t| mesh.triangles[t]).collect()
    };
    let thickness = {
        let of = |t: usize| length(mesh.cross(&mesh.triangles[t])) / 2.0;
        let sides = (0..names.len()).filter(|t| names[*t] == Some(first) || names[*t] == Some(second));
        let sum = sides.filter_map(|t| Some((behind[t]?.0 * of(t), of(t)))).fold((0.0, 0.0), |s, one| (s.0 + one.0, s.1 + one.1));
        sum.0 / sum.1
    };
    let side = Mesh { points: mesh.points.clone(), triangles: only(first) }.tidied();
    let other = Surface::new(&shape.points, &only(second));
    let along = axes(&whole);
    let finish = |made: Mesh| {
        let (area, regularity) = (made.area(), made.regularity());
        Sheet { points: made.points, triangles: made.triangles, thickness, area, regularity }
    };
    let mut step = spacing;
    // Where folds or layers are closer than the squares, smaller ones follow them.
    for _ in 0..4 {
        // Half as wide, so that round parts are round.
        let middle = middle(&even(&side, step / 2.0, stop)?, &other, thickness);
        let area = middle.area();
        match regular(&middle, &along, step, stop) {
            Ok(made) if (made.area() / area - 1.0).abs() < OFF => {
                return Ok(finish(made));
            }
            Ok(_) | Err(Unfit::TooCoarse) => step *= 0.7,
            Err(Unfit::TooFine) => break,
            Err(reason) => return Err(reason),
        }
    }
    let made = middle(&even(&side, spacing, stop)?, &other, thickness);
    Ok(finish(made))
}

/// The surface half-way to the other side.
fn middle(side: &Mesh, other: &Surface, thickness: f64) -> Mesh {
    let deep: Vec<f64> = side.points.iter().map(|p| other.nearest(*p, 3.0 * thickness).map_or(thickness, |near| near.distance)).collect();
    // Each point goes half the thickness inwards from every triangle at it, which keeps a fold a fold.
    let mut pulls = vec![([[0.0; 3]; 3], [0.0; 3]); side.points.len()];
    for corners in &side.triangles {
        let across = side.cross(corners);
        let (normal, area) = (unit(across), length(across) / 2.0);
        // At the outside of a fold the other side is further away than the sheet is thick.
        let way = -0.5 * corners.iter().map(|v| deep[*v as usize]).fold(f64::INFINITY, f64::min);
        for v in corners {
            let (square, sum) = &mut pulls[*v as usize];
            for row in 0..3 {
                square[row] = add(square[row], scale(normal, normal[row] * area));
            }
            *sum = add(*sum, scale(normal, way * area));
        }
    }
    let moved = side.points.iter().zip(pulls).map(|(p, (square, sum))| {
        let step = solve(square, sum);
        // Where three sides meet at a needle, the way there is not worth going.
        if length(step) < 2.0 * thickness { add(*p, step) } else { *p }
    });
    Mesh { points: moved.collect(), triangles: side.triangles.clone() }
}

/// The far side seen from a triangle through the solid: how far away, and which triangle. Only one that looks about the
/// opposite way. Next to a wall some places of a triangle see all of the wall, so seven are asked and the nearest counts.
fn behind(mesh: &Mesh, triangle: usize, surface: &Surface) -> Option<(f64, usize)> {
    let corners = mesh.triangles[triangle].map(|i| mesh.points[i as usize]);
    let inwards = scale(unit(mesh.cross(&mesh.triangles[triangle])), -1.0);
    if inwards == [0.0; 3] {
        return None;
    }
    let middle = scale(corners.iter().fold([0.0; 3], |sum, p| add(sum, *p)), 1.0 / 3.0);
    let beside = (0..3).map(|i| mix(corners[i], corners[(i + 1) % 3], 0.5));
    let from = std::iter::once(middle).chain(corners.into_iter().chain(beside).map(|p| mix(p, middle, 0.2)));
    let see = |from: P| {
        let mut found: Option<(f64, usize)> = None;
        surface.crossings(add(from, scale(inwards, 1e-6)), inwards, |far, name, leaves| {
            if leaves && found.is_none_or(|(before, _)| far < before) {
                found = Some((far, name));
            }
        });
        let (far, face) = found?;
        let face = &surface.faces()[face];
        (dot(face.normal, inwards) > 0.8).then_some((far, face.name))
    };
    from.filter_map(see).min_by(|a, b| a.0.total_cmp(&b.0))
}

/// Which connected side every triangle is of, and the area of each.
fn sides(mesh: &Mesh, behind: &[Option<(f64, usize)>]) -> (Vec<Option<usize>>, Vec<f64>) {
    let mut names: Vec<Option<usize>> = vec![None; mesh.triangles.len()];
    let mut areas = Vec::new();
    let edges = mesh.edges();
    for start in 0..mesh.triangles.len() {
        if names[start].is_some() || behind[start].is_none() {
            continue;
        }
        let side = areas.len();
        areas.push(0.0);
        names[start] = Some(side);
        let mut waiting = vec![start];
        while let Some(t) = waiting.pop() {
            let corners = mesh.triangles[t];
            areas[side] += length(mesh.cross(&corners)) / 2.0;
            for i in 0..3 {
                let (a, b) = (corners[i], corners[(i + 1) % 3]);
                for next in edges.get(&(a.min(b), a.max(b))).into_iter().flatten().map(|next| *next as usize) {
                    // One that is all beside a wall sees nothing, and is of the side it lies flat with.
                    let is_flat = || dot(unit(mesh.cross(&mesh.triangles[next])), unit(mesh.cross(&corners))) > 0.9999;
                    if names[next].is_none() && (behind[next].is_some() || is_flat()) {
                        names[next] = Some(side);
                        waiting.push(next);
                    }
                }
            }
        }
    }
    (names, areas)
}

/// The shortest step that does what all the triangles ask, by Cramer's rule.
fn solve(mut square: [P; 3], sum: P) -> P {
    let trace = square[0][0] + square[1][1] + square[2][2];
    if trace <= 0.0 {
        return [0.0; 3];
    }
    // Sideways only as far as the triangles clearly ask for it: on something nearly flat that would be noise.
    let along = unit(sum);
    for (i, row) in square.iter_mut().enumerate() {
        *row = add(*row, scale(along, -0.02 * trace * along[i]));
        row[i] += 0.02 * trace;
    }
    let whole = dot(square[0], cross(square[1], square[2]));
    std::array::from_fn(|column| {
        let mut with = square;
        for row in 0..3 {
            with[row][column] = sum[row];
        }
        dot(with[0], cross(with[1], with[2])) / whole
    })
}
