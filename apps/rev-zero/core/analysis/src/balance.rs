//! Where a part has its weight, when it falls over, and how it lies in water. All from its surface, with no field solved.

use std::{cmp::Reverse, collections::BinaryHeap};

use crate::{Fill, Grid, Mesh, Refusal, cube::dot, fill};

type Point = [f64; 3];

fn less(a: Point, b: Point) -> Point {
    std::array::from_fn(|x| a[x] - b[x])
}

fn cross(a: Point, b: Point) -> Point {
    std::array::from_fn(|x| a[(x + 1) % 3] * b[(x + 2) % 3] - a[(x + 2) % 3] * b[(x + 1) % 3])
}

/// How heavy something is, and where all of its weight could sit instead.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Weight {
    pub kilograms: f64,
    /// In metres.
    pub middle: Point,
}

/// The weight of what a closed surface holds, alike everywhere. Exact but for rounding.
pub fn weight(mesh: &Mesh, density: f64) -> Result<Weight, Refusal> {
    let from = *mesh.points.first().ok_or(Refusal::Empty)?;
    let (mut volume, mut moment) = (0.0, [0.0; 3]);
    for corners in triangles(mesh)? {
        let [a, b, c] = corners.map(|p| less(p, from));
        let six = dot(&a, &cross(b, c));
        volume += six / 6.0;
        for x in 0..3 {
            moment[x] += six / 24.0 * (a[x] + b[x] + c[x]);
        }
    }
    if !(volume.abs() > 0.0 && volume.is_finite() && density > 0.0 && density.is_finite()) {
        return Err(Refusal::Empty);
    }
    Ok(Weight { kilograms: volume.abs() * density, middle: std::array::from_fn(|x| from[x] + moment[x] / volume) })
}

/// Several things that are fixed to each other.
pub fn together(all: &[Weight]) -> Option<Weight> {
    let kilograms: f64 = all.iter().map(|w| w.kilograms).sum();
    let middle = std::array::from_fn(|x| all.iter().map(|w| w.kilograms * w.middle[x]).sum::<f64>() / kilograms);
    (kilograms > 0.0).then_some(Weight { kilograms, middle })
}

fn triangles(mesh: &Mesh) -> Result<Vec<[Point; 3]>, Refusal> {
    let corner = |i: u32| mesh.points.get(i as usize).copied().ok_or(Refusal::Unusable("a corner of a triangle"));
    mesh.triangles.iter().map(|t| Ok([corner(t[0])?, corner(t[1])?, corner(t[2])?])).collect()
}

/// When something that stands on a flat floor falls over.
#[derive(Debug, Clone, PartialEq)]
pub struct Stands {
    /// In degrees: the slope at which it falls, whichever way the slope goes. 0 when it falls on a level floor.
    pub tips_at: f64,
    /// The way it falls most easily, along x and y.
    pub towards: [f64; 2],
    /// The corners of what it stands on, anticlockwise from above.
    pub foot: Vec<[f64; 2]>,
}

/// `touch` is how far above its lowest point something still counts as standing on the floor, in metres.
pub fn stands(mesh: &Mesh, middle: Point, touch: f64) -> Result<Stands, Refusal> {
    let low = mesh.points.iter().map(|p| p[2]).fold(f64::INFINITY, f64::min);
    let foot = hull(mesh.points.iter().filter(|p| p[2] <= low + touch).map(|p| [p[0], p[1]]).collect());
    if foot.is_empty() || !middle.iter().all(|v| v.is_finite()) {
        return Err(Refusal::Empty);
    }
    let high = middle[2] - low;
    let mut best = Stands { tips_at: f64::INFINITY, towards: [0.0; 2], foot: vec![] };
    for (i, a) in foot.iter().enumerate() {
        let b = foot[(i + 1) % foot.len()];
        let along = [b[0] - a[0], b[1] - a[1]];
        let long = along[0].hypot(along[1]);
        if long == 0.0 {
            continue;
        }
        // Outwards, as the corners go round anticlockwise.
        let out = [along[1] / long, -along[0] / long];
        let inside = (a[0] - middle[0]) * out[0] + (a[1] - middle[1]) * out[1];
        let at = inside.max(0.0).atan2(high).to_degrees();
        if at < best.tips_at {
            best = Stands { tips_at: at, towards: out, foot: vec![] };
        }
    }
    // On a point or an edge nothing stands.
    if foot.len() < 3 {
        best.tips_at = 0.0;
    }
    Ok(Stands { foot, ..best })
}

/// The corners of the smallest shape without dents round all points, anticlockwise (Andrew's way).
fn hull(mut points: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    points.dedup();
    if points.len() < 3 {
        return points;
    }
    let half = |points: &mut dyn Iterator<Item = [f64; 2]>| {
        let mut out: Vec<[f64; 2]> = vec![];
        for p in points {
            while let [.., a, b] = out[..]
                && (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) <= 0.0
            {
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        out
    };
    let mut all = half(&mut points.iter().copied());
    all.extend(half(&mut points.iter().rev().copied()));
    all
}

/// How something lies in water when it is turned.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Heeled {
    /// In degrees.
    pub angle: f64,
    /// How deep its lowest point is, in metres.
    pub draught: f64,
    /// How far to the side the water pushes up from where the weight pulls down, in metres. More than 0 turns it back.
    pub arm: f64,
}

/// A surface that is ready to be put into water.
pub struct Water {
    triangles: Vec<[Point; 3]>,
    /// The nearest open cube on the outer side of each, or none where walls meet too closely to tell.
    open: Vec<Option<usize>>,
    grid: Grid,
    /// Which cubes hold something. There is a layer of empty ones all round.
    solid: Vec<bool>,
    /// Cubic metres of water that weigh as much as it does.
    needs: f64,
    middle: Point,
}

impl Water {
    /// `side` is that of the cubes that tell which hollows water can run into. A gap narrower than one counts as closed.
    /// Everything else is worked out from the surface itself.
    pub fn new(mesh: &Mesh, weight: Weight, water: f64, side: f64) -> Result<Self, Refusal> {
        let bound = |pick: fn(f64, f64) -> f64, from: f64, out: f64| {
            mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x]))).map(|v| v + out)
        };
        let grid = Grid::round(bound(f64::min, f64::INFINITY, -1.5 * side), bound(f64::max, f64::NEG_INFINITY, 1.5 * side), side)?;
        let Fill { cubes, .. } = fill(mesh, &grid)?;
        let mut solid = vec![false; grid.cells.iter().map(|n| *n as usize).product()];
        cubes.iter().for_each(|c| solid[*c as usize] = true);
        if !(weight.kilograms > 0.0 && water > 0.0) {
            return Err(Refusal::Unusable("a weight"));
        }
        let mut triangles = triangles(mesh)?;
        let six: f64 = triangles.iter().map(|[a, b, c]| dot(a, &cross(*b, *c))).sum();
        if six < 0.0 {
            triangles.iter_mut().for_each(|t| t.swap(1, 2));
        }
        // Small enough that each lies in one hollow or outside, and not in both.
        let triangles = triangles.into_iter().flat_map(|t| split(t, 8.0 * side)).collect::<Vec<_>>();
        let open = triangles
            .iter()
            .map(|t| {
                let out = cross(less(t[1], t[0]), less(t[2], t[0]));
                let long = dot(&out, &out).sqrt();
                let from: Point = std::array::from_fn(|x| (t[0][x] + t[1][x] + t[2][x]) / 3.0);
                (1..8).map(|i| f64::from(i) * 0.5 * side / long).find_map(|far| {
                    let at: [u32; 3] = std::array::from_fn(|x| ((from[x] + far * out[x] - grid.origin[x]) / side) as u32);
                    let cube = (0..3).all(|x| at[x] < grid.cells[x]).then(|| grid.cube(at) as usize)?;
                    (!solid[cube]).then_some(cube)
                })
            })
            .collect();
        Ok(Self { triangles, open, grid, solid, needs: weight.kilograms / water, middle: weight.middle })
    }

    /// How many times its own weight the water can carry as it stands, before it closes over it or runs over a rim. It
    /// floats above 1.
    pub fn carries(&self) -> f64 {
        let up = [0.0, 0.0, 1.0];
        let (_, rim, dry) = self.dry(up);
        self.pushed(up, rim, &dry).0 / self.needs
    }

    /// Its lowest point, how high the water may stand before it runs in, and which triangles have a dry hollow on their
    /// outer side until then.
    fn dry(&self, up: Point) -> (f64, f64, Vec<bool>) {
        let spills = self.spills(up);
        let heights = |t: &[Point; 3]| t.map(|p| dot(&p, &up));
        let low = self.triangles.iter().flat_map(heights).fold(f64::INFINITY, f64::min);
        let high = self.triangles.iter().flat_map(heights).fold(f64::NEG_INFINITY, f64::max);
        // The first level at which water runs into a hollow, for those hollows that it does not fill from below.
        let own = |cube: usize| self.lowest(cube, up);
        // Steps between cubes on a slope hold no water.
        let is_dry = |cube: &Option<usize>| cube.is_some_and(|c| spills[c] > own(c) + 1.01 * self.grid.side);
        let dry: Vec<bool> = self.open.iter().map(is_dry).collect();
        let rim = self.open.iter().zip(&dry).filter(|(_, d)| **d).filter_map(|(c, _)| c.map(|c| spills[c])).fold(high, f64::min);
        (low, rim, dry)
    }

    /// Turned about a level axis (0 for x, 1 for y) that keeps its direction, and left to rise or sink until the water
    /// carries it. None when it sinks, or when water runs over a rim first.
    pub fn heeled(&self, axis: usize, degrees: f64) -> Option<Heeled> {
        let (sin, cos) = degrees.to_radians().sin_cos();
        // Up, as the part sees it.
        let up = if axis == 0 { [0.0, sin, cos] } else { [-sin, 0.0, cos] };
        let (low, rim, dry) = self.dry(up);
        let (mut least, mut most) = (low, rim);
        if self.pushed(up, most, &dry).0 < self.needs {
            return None;
        }
        for _ in 0..50 {
            let level = (least + most) / 2.0;
            if self.pushed(up, level, &dry).0 < self.needs { least = level } else { most = level }
        }
        let (volume, turns) = self.pushed(up, most, &dry);
        Some(Heeled { angle: degrees, draught: most - low, arm: -turns[axis] / volume })
    }

    /// The water that is pushed aside, and how its pressure turns the part about where its weight is. Exact for a surface of
    /// triangles: what each part of it under the level feels is a sum of products of straight functions.
    fn pushed(&self, up: Point, level: f64, dry: &[bool]) -> (f64, Point) {
        let (mut volume, mut turns) = (0.0, [0.0; 3]);
        for (t, _) in self.triangles.iter().zip(dry).filter(|(_, dry)| !**dry) {
            let deep = t.map(|p| level - dot(&p, &up));
            let mut under: Vec<(Point, f64)> = Vec::with_capacity(4);
            for i in 0..3 {
                let (p, q, a, b) = (t[i], t[(i + 1) % 3], deep[i], deep[(i + 1) % 3]);
                if a >= 0.0 {
                    under.push((p, a));
                }
                if a * b < 0.0 {
                    let s = a / (a - b);
                    under.push((std::array::from_fn(|x| p[x] + s * (q[x] - p[x])), 0.0));
                }
            }
            for i in 2..under.len() {
                let part = [under[0], under[i - 1], under[i]];
                let points = part.map(|(p, _)| less(p, self.middle));
                let facing = cross(less(points[1], points[0]), less(points[2], points[0])).map(|v| v / 2.0);
                let depth: f64 = part.iter().map(|(_, d)| d).sum();
                volume -= depth / 3.0 * dot(&facing, &up);
                // The mean of depth times place.
                let place: Point = std::array::from_fn(|x| {
                    (depth * points.iter().map(|p| p[x]).sum::<f64>() + points.iter().zip(&part).map(|(p, (_, d))| p[x] * d).sum::<f64>()) / 12.0
                });
                let turn = cross(place, facing);
                (0..3).for_each(|x| turns[x] -= turn[x]);
            }
        }
        (volume, turns)
    }

    fn place(&self, cube: usize) -> Point {
        let at = self.grid.cube_place(cube as u32);
        std::array::from_fn(|x| self.grid.origin[x] + (f64::from(at[x]) + 0.5) * self.grid.side)
    }

    /// The lowest place that a rim just under this cube can have.
    fn lowest(&self, cube: usize, up: Point) -> f64 {
        dot(&self.place(cube), &up) - 1.5 * self.grid.side * up.iter().map(|v| v.abs()).sum::<f64>()
    }

    /// For each open cube, how high water outside has to stand before it gets there: the lowest rim on any way in. A cube
    /// that is partly filled counts as full, so a rim can look up to a cube too high; that much is taken off again, and the
    /// answer errs towards water that comes in too soon.
    fn spills(&self, up: Point) -> Vec<f64> {
        #[derive(PartialEq)]
        struct At(f64, usize);
        impl Eq for At {}
        impl Ord for At {
            fn cmp(&self, other: &Self) -> std::cmp::Ordering {
                self.0.total_cmp(&other.0).then(self.1.cmp(&other.1))
            }
        }
        impl PartialOrd for At {
            fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
                Some(self.cmp(other))
            }
        }
        let height = |cube: usize| self.lowest(cube, up);
        let mut spills = vec![f64::INFINITY; self.solid.len()];
        let mut next = BinaryHeap::new();
        // The lowest corner of the grid is outside.
        let first = (0..8)
            .map(|c| self.grid.cube(std::array::from_fn(|x| if crate::rules::corner(c)[x] == 1 { self.grid.cells[x] - 1 } else { 0 })) as usize)
            .min_by(|a, b| dot(&self.place(*a), &up).total_cmp(&dot(&self.place(*b), &up)))
            .unwrap_or(0);
        spills[first] = height(first);
        next.push(Reverse(At(spills[first], first)));
        while let Some(Reverse(At(level, cube))) = next.pop() {
            if level > spills[cube] {
                continue;
            }
            let at = self.grid.cube_place(cube as u32);
            for way in 0..6 {
                let mut to = at;
                to[way / 2] = if way % 2 == 0 { at[way / 2].wrapping_sub(1) } else { at[way / 2] + 1 };
                if to[way / 2] >= self.grid.cells[way / 2] {
                    continue;
                }
                let to = self.grid.cube(to) as usize;
                let reach = level.max(height(to));
                if !self.solid[to] && reach < spills[to] {
                    spills[to] = reach;
                    next.push(Reverse(At(reach, to)));
                }
            }
        }
        spills
    }
}

/// Cuts a triangle in half along its longest side until none is longer than `most`.
fn split(t: [Point; 3], most: f64) -> Vec<[Point; 3]> {
    let (mut open, mut done) = (vec![t], vec![]);
    while let Some(t) = open.pop() {
        let long = |i: usize| {
            let d = less(t[(i + 1) % 3], t[i]);
            dot(&d, &d)
        };
        let i = (0..3).max_by(|a, b| long(*a).total_cmp(&long(*b))).unwrap_or(0);
        if long(i) <= most * most {
            done.push(t);
            continue;
        }
        let (a, b, c) = (t[i], t[(i + 1) % 3], t[(i + 2) % 3]);
        let half = std::array::from_fn(|x| (a[x] + b[x]) / 2.0);
        open.extend([[a, half, c], [half, b, c]]);
    }
    done
}
