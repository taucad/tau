//! Finds the middle of a thin part: a cloth, a can, a folded bracket.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

use super::even::{Mesh, even};
use super::regular::{axes, regular};
use super::space::{P, add, cross, dot, length, mix, scale, sub, unit};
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
    /// The area of the middle without ledges, in square millimetres.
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
    let behind = behind(&mesh, &whole, 3.0 * about);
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
    // The rim of a sheet has little of its surface, but that of a block has much.
    if thickness > 1.5 * about {
        return Err(Unfit::NotASheet);
    }
    let side = Mesh { points: mesh.points.clone(), triangles: only(first) }.tidied();
    let other = Surface::new(&shape.points, &only(second));
    let along = axes(&whole);
    let finish = |made: Mesh| {
        let (area, regularity) = (made.area(), made.regularity());
        let made = with_ledges(made, &whole, thickness);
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

/// The grid with a row of triangles for every ledge at its rim, such as the clips of a phone case. The surface half-way
/// between the sides has none of it, though it is what holds the phone. A ledge that reaches further than three times the
/// thickness is more than that, and is left out.
fn with_ledges(mut mesh: Mesh, whole: &Surface, thickness: f64) -> Mesh {
    let mut rim: Vec<(u32, u32)> = mesh.rim();
    rim.sort_unstable();
    // At each point of the rim: the way out of the sheet, and the way across it.
    let mut ways: HashMap<u32, (P, P)> = HashMap::new();
    let normals = mesh.normals();
    for &(a, b) in &rim {
        let along = sub(mesh.points[b as usize], mesh.points[a as usize]);
        for v in [a, b] {
            let normal = normals[v as usize];
            let way = ways.entry(v).or_insert(([0.0; 3], normal));
            way.0 = add(way.0, unit(cross(along, normal)));
        }
    }
    for side in [1.0, -1.0] {
        let mut places: HashMap<u32, Option<u32>> = HashMap::new();
        let mut place = |mesh: &mut Mesh, v: u32| {
            *places.entry(v).or_insert_with(|| {
                let (out, across) = ways[&v];
                let at = ledge(mesh.points[v as usize], unit(out), scale(across, side), whole, thickness)?;
                mesh.points.push(at);
                Some(mesh.points.len() as u32 - 1)
            })
        };
        for &(a, b) in &rim {
            if let (Some(c), Some(d)) = (place(&mut mesh, a), place(&mut mesh, b)) {
                mesh.triangles.extend([[b, a, c], [b, c, d]]);
            }
        }
    }
    mesh.tidied()
}

/// Where the edge of the grid goes for a ledge that stands out from the sheet at this place of the rim: the middle of
/// its height, and half a thickness back from its face, because the solver adds that again.
fn ledge(rim: P, out: P, across: P, whole: &Surface, thickness: f64) -> Option<P> {
    // From twice the thickness beyond the rim, for what sits on top of it, to three times inside.
    const STEPS: usize = 50;
    let deep = |step: usize| ((step as f64 + 0.5) * 5.0 / STEPS as f64 - 2.0) * thickness;
    let reach = |step: usize| {
        let from = sub(rim, scale(out, deep(step)));
        let mut reach = f64::INFINITY;
        whole.crossings(from, across, |far, _, leaves| if leaves { reach = reach.min(far) });
        if whole.holds(from) { reach } else { 0.0 }
    };
    let is_ledge = |reach: &f64| *reach > 0.75 * thickness;
    let reaches: Vec<f64> = (0..STEPS).map(reach).collect();
    let first = reaches.iter().position(is_ledge)?;
    // It starts near the rim and ends again: another wall that meets the sheet there goes on.
    let count = reaches[first..].iter().take_while(|reach| is_ledge(reach)).count();
    let far = reaches[first..first + count].iter().copied().fold(0.0, f64::max);
    if deep(first) > thickness || first + count == STEPS || far > 3.0 * thickness {
        return None;
    }
    let face: Vec<f64> = (first..first + count).filter(|step| reaches[*step] > far - 0.1 * thickness).map(deep).collect();
    let middle = (face[0] + face[face.len() - 1]) / 2.0;
    Some(add(sub(rim, scale(out, middle)), scale(across, far - 0.5 * thickness)))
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

/// What every triangle of a side has right behind it: how far away, and which triangle. The rim has nothing, even where a
/// hole close to it makes it see something: what a flat part of the surface is, most of it decides.
fn behind(mesh: &Mesh, surface: &Surface, most: f64) -> Vec<Option<(f64, usize)>> {
    let area = |t: usize| length(mesh.cross(&mesh.triangles[t])) / 2.0;
    let mut seen: Vec<Vec<(f64, usize)>> = (0..mesh.triangles.len()).map(|t| through(mesh, t, surface)).collect();
    seen.iter_mut().for_each(|seen| seen.retain(|(far, _)| *far < most));
    // As thick as half of the surface is, and not much thicker.
    let of = |(t, seen): (usize, &Vec<(f64, usize)>)| seen.iter().map(|(far, _)| (*far, area(t))).collect::<Vec<_>>();
    let mut deep: Vec<(f64, f64)> = seen.iter().enumerate().flat_map(of).collect();
    deep.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut left = deep.iter().map(|(_, area)| area).sum::<f64>() / 2.0;
    let mut is_half = |(_, area): &&(f64, f64)| {
        left -= area;
        left <= 0.0
    };
    let usual = deep.iter().find(&mut is_half).map_or(0.0, |(far, _)| *far);
    seen.iter_mut().for_each(|seen| seen.retain(|(far, _)| *far < 2.0 * usual));
    let flats = mesh.flats();
    let count = flats.iter().max().map_or(0, |last| last + 1);
    let mut is_side = vec![true; count];
    loop {
        let mut shares = vec![(0.0, 0.0); count];
        for (t, seen) in seen.iter().enumerate() {
            let there = seen.iter().filter(|(_, other)| is_side[flats[*other]]).count();
            let share = &mut shares[flats[t]];
            *share = (share.0 + area(t) * there as f64 / LOOKS as f64, share.1 + area(t));
        }
        let now: Vec<bool> = shares.iter().zip(&is_side).map(|((there, whole), before)| *before && *there > 0.5 * whole).collect();
        if now == is_side {
            break;
        }
        is_side = now;
    }
    let nearest = |(t, seen): (usize, &Vec<(f64, usize)>)| {
        let there = seen.iter().filter(|(_, other)| is_side[flats[t]] && is_side[flats[*other]]);
        there.min_by(|a, b| a.0.total_cmp(&b.0)).copied()
    };
    seen.iter().enumerate().map(nearest).collect()
}

/// From how many places of a triangle its other side is looked for.
const LOOKS: usize = 7;

/// The far side seen from places of a triangle through the solid. Only what looks about the opposite way.
fn through(mesh: &Mesh, triangle: usize, surface: &Surface) -> Vec<(f64, usize)> {
    let corners = mesh.triangles[triangle].map(|i| mesh.points[i as usize]);
    let inwards = scale(unit(mesh.cross(&mesh.triangles[triangle])), -1.0);
    if inwards == [0.0; 3] {
        return Vec::new();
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
    from.filter_map(see).collect()
}

/// Which connected side every triangle is of, and the area of each. A triangle and what is behind it are never of the same
/// side: the edge of a narrow bridge sees its other edge, and would else join the two sides. What is as thick as the
/// largest triangles goes first, so that such edges come last.
fn sides(mesh: &Mesh, behind: &[Option<(f64, usize)>]) -> (Vec<Option<usize>>, Vec<f64>) {
    let mut names: Vec<Option<usize>> = vec![None; mesh.triangles.len()];
    let mut areas = Vec::new();
    let edges = mesh.edges();
    let mut seen_from: Vec<Vec<usize>> = vec![Vec::new(); mesh.triangles.len()];
    for (t, other) in behind.iter().enumerate() {
        if let Some((_, other)) = other {
            seen_from[*other].push(t);
        }
    }
    let area = |t: usize| length(mesh.cross(&mesh.triangles[t])) / 2.0;
    let mut starts: Vec<usize> = (0..mesh.triangles.len()).filter(|t| behind[*t].is_some()).collect();
    starts.sort_by(|a, b| area(*b).total_cmp(&area(*a)).then(a.cmp(b)));
    let usual = starts.first().and_then(|t| behind[*t]).map_or(1.0, |(far, _)| far);
    // How unlike the rest, in thousandths.
    let odd = |t: usize| behind[t].map_or(0, |(far, _)| ((far / usual - 1.0).abs() * 1e3) as u64);
    for start in starts {
        if names[start].is_some() {
            continue;
        }
        let side = areas.len();
        areas.push(0.0);
        let mut waiting = BinaryHeap::from([Reverse((odd(start), start))]);
        while let Some(Reverse((_, t))) = waiting.pop() {
            let faces_itself = behind[t].is_some_and(|(_, other)| names[other] == Some(side))
                || seen_from[t].iter().any(|other| names[*other] == Some(side));
            if names[t].is_some() || faces_itself {
                continue;
            }
            names[t] = Some(side);
            let corners = mesh.triangles[t];
            areas[side] += area(t);
            for i in 0..3 {
                let (a, b) = (corners[i], corners[(i + 1) % 3]);
                for next in edges.get(&(a.min(b), a.max(b))).into_iter().flatten().map(|next| *next as usize) {
                    // One that is all beside a wall sees nothing, and is of the side it lies flat with.
                    let is_flat = || dot(unit(mesh.cross(&mesh.triangles[next])), unit(mesh.cross(&corners))) > 0.9999;
                    if names[next].is_none() && (behind[next].is_some() || is_flat()) {
                        waiting.push(Reverse((odd(next), next)));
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
