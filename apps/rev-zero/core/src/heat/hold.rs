//! What touches a surface: air that passes it, something that keeps it at a temperature, heat that goes in.

use crate::analysis::{Film, Fill, Grid, Load, Mesh, Problem, Refusal, Share, spread};

use super::conducts;

/// Air or water of a temperature that takes `per_kelvin` W/(m² K) from a surface.
pub fn films(shares: &[Share], per_kelvin: f64, degrees: f64) -> Vec<Film> {
    shares.iter().map(|s| Film { node: s.node, axis: 0, pull: per_kelvin * s.area, toward: degrees }).collect()
}

/// Heat that goes in through a surface, alike everywhere on it.
pub fn warmed(shares: &[Share], watts: f64) -> Vec<Load> {
    let area: f64 = shares.iter().map(|s| s.area).sum();
    shares.iter().map(|s| Load { node: s.node, axis: 0, amount: watts * s.area / area }).collect()
}

/// Heat that is made inside, such as by a current: W/m³ of the material for each cube of the fill, in its order.
pub fn made(problem: &Problem, per_volume: &[f64]) -> Result<Vec<Load>, Refusal> {
    if per_volume.len() != problem.fill.cubes.len() {
        return Err(Refusal::Unusable("heat that is made inside"));
    }
    let nodes = problem.nodes();
    let watts = super::lumped(problem, &nodes, |i| per_volume[i])?;
    Ok(nodes.iter().zip(watts).map(|(node, amount)| Load { node: *node, axis: 0, amount }).collect())
}

/// Keeps a surface at a temperature, a voltage or a pressure, wherever it lies between the nodes of the grid.
///
/// The nodes round a curved surface are not on it, so holding those would move it by up to a cube: a pipe wall gave 6
/// to 12% too much heat. Here the first nodes well inside are joined to the surface, each by the material between it and
/// the surface, as if a rod of its own length led there. It costs the solver nothing. The nodes outside take part in
/// nothing, so whoever draws the surface gives it the value it is kept at.
pub fn kept(surface: &Mesh, problem: &Problem, value: f64) -> Result<Vec<Film>, Refusal> {
    let (grid, fill, nodes) = (&problem.grid, &problem.fill, problem.nodes());
    let mut films = vec![];
    let mut failed = None;
    for t in &surface.triangles {
        let corners = t.map(|c| surface.points[c as usize]);
        let (facing, area) = facing(corners);
        if area == 0.0 {
            continue;
        }
        small(corners, grid.side, &mut |piece| {
            let area = self::facing(piece).1;
            let middle = middle(piece);
            // The material just there. Two that meet under one piece are taken as the one in its middle.
            let under = cube_at(grid, std::array::from_fn(|x| middle[x] - 1e-3 * grid.side * facing[x]));
            let stuff = under.and_then(|cube| fill.cubes.binary_search(&cube).ok()).map_or(0, |i| super::region(problem, i));
            let through = match conducts(&problem.material[stuff], facing) {
                Ok(through) => through * area,
                Err(refusal) => return failed = Some(refusal),
            };
            let thick = thickness(grid, fill, middle, facing);
            let rods = if thick < THIN * grid.side { vec![] } else { rods(grid, &nodes, middle, facing) };
            if rods.is_empty() {
                // Through half of the wall to its middle, where what keeps the other side ends as well.
                let deep = thick / 2.0;
                // Beside an edge that is not square, straight in can lead out of the part and even of the grid.
                let most: [f64; 3] = std::array::from_fn(|x| grid.origin[x] + f64::from(grid.cells[x]) * grid.side);
                let sunk = piece.map(|p| std::array::from_fn(|x| (p[x] - facing[x] * deep).clamp(grid.origin[x], most[x])));
                match spread(&Mesh { points: sunk.to_vec(), triangles: vec![[0, 1, 2]] }, &[0], grid, fill) {
                    Ok(shares) => films.extend(shares.iter().map(|s| Film { node: s.node, axis: 0, pull: through / area * s.area / deep, toward: value })),
                    Err(refusal) => failed = Some(refusal),
                }
            }
            let all: f64 = rods.iter().map(|r| r.1).sum();
            films.extend(rods.iter().map(|(node, share, long)| Film { node: *node, axis: 0, pull: through * share / all / long, toward: value }));
        });
    }
    match failed {
        Some(refusal) => Err(refusal),
        None => Ok(films),
    }
}

/// A rod is at least this long, in cubes, and at most one cube longer. A shorter one would ask for more exactness than
/// a triangle has.
const SHORTEST: f64 = 0.3;
/// Below this many cubes the rods from both sides of a wall would pass each other.
const THIN: f64 = 2.0 * (SHORTEST + 1.0);

/// The nodes that a piece of surface is joined to, on the four lines of the grid next to it that lead inwards most
/// straight: each with its share and its distance from the plane of the piece.
fn rods(grid: &Grid, nodes: &[u32], middle: [f64; 3], facing: [f64; 3]) -> Vec<(u32, f64, f64)> {
    let main = (0..3).max_by(|a, b| facing[*a].abs().total_cmp(&facing[*b].abs())).unwrap_or(0);
    let (u, v) = ((main + 1) % 3, (main + 2) % 3);
    let at: [f64; 3] = std::array::from_fn(|x| (middle[x] - grid.origin[x]) / grid.side);
    let mut out = vec![];
    for (du, dv) in [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)] {
        let (pu, pv) = (at[u].floor() + du, at[v].floor() + dv);
        let share = (1.0 - (pu - at[u]).abs()) * (1.0 - (pv - at[v]).abs());
        if share <= 0.0 {
            continue;
        }
        // Where the plane of the piece crosses this line, and the first node that is far enough inside.
        let crossing = at[main] - (facing[u] * (pu - at[u]) + facing[v] * (pv - at[v])) / facing[main];
        let least = (SHORTEST - 1e-9) / facing[main].abs();
        let place = if facing[main] > 0.0 { (crossing - least).floor() } else { (crossing + least).ceil() };
        let mut spot = [0.0; 3];
        (spot[main], spot[u], spot[v]) = (place, pu, pv);
        if (0..3).any(|x| spot[x] < 0.0 || spot[x] > f64::from(grid.cells[x])) {
            continue;
        }
        let node = grid.node(spot.map(|s| s as u32));
        if nodes.binary_search(&node).is_ok() {
            out.push((node, share, (crossing - place).abs() * facing[main].abs() * grid.side));
        }
    }
    out
}

/// How thick the part is under a place, as far as it matters.
fn thickness(grid: &Grid, fill: &Fill, from: [f64; 3], facing: [f64; 3]) -> f64 {
    const EACH: f64 = 1.0 / 16.0;
    let cube = |far: f64| cube_at(grid, std::array::from_fn(|x| from[x] - facing[x] * far * grid.side));
    let first = cube(EACH / 2.0);
    let (mut before, mut deep) = (0.0, 0.0);
    let mut far = EACH / 2.0;
    while far < THIN + 1.0 {
        let here = cube(far);
        if here == first {
            before += EACH;
        } else {
            match here.map_or(0.0, |cube| fill.of(cube)) {
                0.0 => break,
                full => deep += EACH * f64::from(full),
            }
        }
        far += EACH;
    }
    // The first cube is cut by this surface, and full up to it. If nothing follows, the other side is in it as well.
    let own = if deep > 0.0 { before } else { first.map_or(before, |cube| f64::from(fill.of(cube)).min(before)) };
    (own + deep).max(EACH) * grid.side
}

fn middle(triangle: [[f64; 3]; 3]) -> [f64; 3] {
    std::array::from_fn(|x| triangle.iter().map(|p| p[x]).sum::<f64>() / 3.0)
}

fn cube_at(grid: &Grid, at: [f64; 3]) -> Option<u32> {
    let mut place = [0; 3];
    for x in 0..3 {
        let i = ((at[x] - grid.origin[x]) / grid.side).floor();
        if !(i >= 0.0 && i < f64::from(grid.cells[x])) {
            return None;
        }
        place[x] = i as u32;
    }
    Some(grid.cube(place))
}

/// The direction of a triangle, of length 1, and its area.
pub(super) fn facing([a, b, c]: [[f64; 3]; 3]) -> ([f64; 3], f64) {
    let u: [f64; 3] = std::array::from_fn(|x| b[x] - a[x]);
    let v: [f64; 3] = std::array::from_fn(|x| c[x] - a[x]);
    let cross: [f64; 3] = std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]);
    let long = cross.iter().map(|v| v * v).sum::<f64>().sqrt();
    (cross.map(|v| if long > 0.0 { v / long } else { 0.0 }), long / 2.0)
}

/// Halves a triangle across its longest side until none is longer than `longest`.
pub(super) fn small(triangle: [[f64; 3]; 3], longest: f64, each: &mut dyn FnMut([[f64; 3]; 3])) {
    let long = |i: usize| -> f64 {
        let (p, q) = (triangle[i], triangle[(i + 1) % 3]);
        (0..3).map(|x| (q[x] - p[x]).powi(2)).sum::<f64>()
    };
    let i = (0..3).max_by(|a, b| long(*a).total_cmp(&long(*b))).unwrap_or(0);
    if long(i) <= longest * longest {
        each(triangle);
        return;
    }
    let (p, q, r) = (triangle[i], triangle[(i + 1) % 3], triangle[(i + 2) % 3]);
    let middle = std::array::from_fn(|x| (p[x] + q[x]) / 2.0);
    small([p, middle, r], longest, each);
    small([middle, q, r], longest, each);
}

/// How well a heap of grains lets a fluid through, in m², after Kozeny and Carman: from the size of a grain in metres
/// and the share of the heap that is open. Over the fluid's viscosity it is what [`super::steady`] takes as conductivity,
/// with pressures for temperatures.
pub fn seeps(grain: f64, open: f64) -> f64 {
    grain * grain * open.powi(3) / (180.0 * (1.0 - open).powi(2))
}
