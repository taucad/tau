//! The stress on the surface, where it is highest. A cube that the surface cuts says little about it, so the value is
//! not read there: a smooth way to move is fitted to the nodes around, one that is in balance inside and pulls on the
//! surface with what really acts there. Its stress on the surface is the answer.

use std::sync::LazyLock;

use rayon::prelude::*;

use crate::{Answer, Grid, Problem, Refusal, Values, cube, grid, part::Part};

/// How far around a place nodes count, in cubes.
const REACH: f64 = 2.5;
/// How much a bit of surface counts against a node.
const SURFACE: f64 = 3.0;
/// The powers of x, y and z up to the third: ten to fit bends and ten more to fit how those change.
const TERMS: usize = 20;
const ALL: usize = 3 * TERMS;
/// Equations of balance: three directions, for a constant and for each axis.
const BALANCE: usize = 12;
const FREE: usize = ALL - BALANCE;

static POWERS: LazyLock<[[i32; 3]; TERMS]> = LazyLock::new(|| {
    let mut powers = [[0; 3]; TERMS];
    let all = (0..=3).flat_map(|d| (0..=d).flat_map(move |x| (0..=d - x).map(move |y| [x, y, d - x - y])));
    powers.iter_mut().zip(all).for_each(|(p, q)| *p = q);
    powers
});

/// A bit of the surface: what of it lies in one cube and faces one way.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bit {
    /// In metres.
    pub at: [f64; 3],
    /// Outwards, of length 1.
    pub facing: [f64; 3],
    /// In square metres.
    pub area: f64,
    /// Of the grid.
    pub cube: u32,
    /// The triangle that most of it is on.
    pub triangle: u32,
    /// What pulls at it along each axis, in pascals. `None` along one that it is held on.
    pub pull: [Option<f64>; 3],
}

/// The surface of a part, in bits, in the order of their cubes.
pub fn bits(part: &Part, problem: &Problem, is_real: impl Fn(usize) -> bool) -> Result<Vec<Bit>, Refusal> {
    let grid = &problem.grid;
    let mut pieces = vec![];
    for (triangle, touch) in part.touch.iter().enumerate().filter(|(t, _)| is_real(*t)) {
        grid::cut(&part.mesh, triangle, grid, &mut |_, piece| {
            for (middle, facing) in piece.fan() {
                let area = length(facing);
                if area < 1e-12 {
                    continue;
                }
                let facing = facing.map(|v| v / area);
                let under = std::array::from_fn(|x| middle[x] - 1e-6 * facing[x]);
                if let Some(cube) = grid::nearest(grid, &problem.fill, under) {
                    pieces.push(Bit { at: middle, facing, area, cube: grid.cube(cube), triangle: triangle as u32, pull: touch.pulls(facing) });
                }
            }
        })?;
    }
    pieces.sort_by_key(|p| p.cube);
    let mut bits: Vec<Bit> = vec![];
    for cube in pieces.chunk_by(|a, b| a.cube == b.cube) {
        // Faces that meet at an edge stay apart, and a curved one goes together.
        let mut groups: Vec<Vec<&Bit>> = vec![];
        for piece in cube {
            match groups.iter_mut().find(|g| dot(g[0].facing, piece.facing) > 0.85 && g[0].pull.map(|p| p.is_some()) == piece.pull.map(|p| p.is_some())) {
                Some(group) => group.push(piece),
                None => groups.push(vec![piece]),
            }
        }
        bits.extend(groups.iter().map(|group| {
            let area: f64 = group.iter().map(|b| b.area).sum();
            let mean = |of: &dyn Fn(&Bit) -> [f64; 3]| -> [f64; 3] {
                std::array::from_fn(|x| group.iter().map(|b| b.area * of(b)[x]).sum::<f64>() / area)
            };
            let facing = mean(&|b| b.facing);
            let long = length(facing);
            let at = mean(&|b| b.at);
            let most = group.iter().fold(group[0], |m, b| if b.area > m.area { b } else { m });
            Bit {
                at: std::array::from_fn(|x| grid.origin[x] + at[x] * grid.side),
                facing: facing.map(|v| v / long),
                area: area * grid.side * grid.side,
                pull: {
                    let all = mean(&|b| b.pull.map(Option::unwrap_or_default));
                    std::array::from_fn(|x| most.pull[x].map(|_| all[x]))
                },
                ..*most
            }
        }));
    }
    Ok(bits)
}

/// What is alike for every place of a part: the ways to move that are in balance.
struct Ways {
    stiffness: [[f64; 6]; 6],
    /// A row for each term and direction, with its share of each way that is in balance.
    ways: Vec<[f64; FREE]>,
    /// The balance of each term, divided by the largest stiffness.
    balance: [[f64; ALL]; BALANCE],
}

impl Ways {
    fn new(stiffness: [[f64; 6]; 6]) -> Self {
        let mut balance = [[0.0; ALL]; BALANCE];
        let monomial = |p: [i32; 3]| match p {
            [0, 0, 0] => Some(0),
            [1, 0, 0] => Some(1),
            [0, 1, 0] => Some(2),
            [0, 0, 1] => Some(3),
            _ => None,
        };
        for (t, power) in POWERS.iter().enumerate() {
            for axis in 0..3 {
                // Its second slopes: along `a` and `b`.
                for a in 0..3 {
                    for b in 0..3 {
                        let mut p = *power;
                        let mut size = f64::from(p[a]);
                        p[a] -= 1;
                        size *= f64::from(p[b]);
                        p[b] -= 1;
                        let Some(m) = monomial(p).filter(|_| size != 0.0) else { continue };
                        // The strain grows along `a`; its stress pulls along `b`.
                        let stress = cube::times(&stiffness, &cube::strain(unit(a), axis));
                        for (to, s) in pulls(&stress, unit(b)).into_iter().enumerate() {
                            balance[to * 4 + m][t * 3 + axis] += size * s / stiffness[0][0];
                        }
                    }
                }
            }
        }
        // What is at a right angle to every equation of balance.
        let mut all: Vec<[f64; ALL]> = Vec::with_capacity(ALL);
        let mut square = |mut v: [f64; ALL], least: f64| {
            for _ in 0..2 {
                for q in &all {
                    let along: f64 = q.iter().zip(&v).map(|(a, b)| a * b).sum();
                    v.iter_mut().zip(q).for_each(|(a, b)| *a -= along * b);
                }
            }
            let long = v.iter().map(|x| x * x).sum::<f64>().sqrt();
            if long > least {
                all.push(v.map(|x| x / long));
            }
        };
        balance.iter().for_each(|row| square(*row, 0.0));
        for i in 0..ALL {
            square(std::array::from_fn(|j| if i == j { 1.0 } else { 0.0 }), 1e-2);
        }
        let ways = (0..ALL).map(|i| std::array::from_fn(|w| all.get(BALANCE + w).map_or(0.0, |q| q[i]))).collect();
        Self { stiffness, ways, balance }
    }

    /// The rows of the ways for terms with these values: how far a place moves along each axis.
    fn moves(&self, terms: &[f64; TERMS]) -> [[f64; FREE]; 3] {
        let mut rows = [[0.0; FREE]; 3];
        for (axis, row) in rows.iter_mut().enumerate() {
            for (t, v) in terms.iter().enumerate().filter(|(_, v)| **v != 0.0) {
                row.iter_mut().zip(&self.ways[t * 3 + axis]).for_each(|(r, w)| *r += v * w);
            }
        }
        rows
    }

    /// For each term and direction, the stress at a place. `scale` is the length that places are counted in.
    fn stresses(&self, at: [f64; 3], scale: f64) -> Vec<[f64; 6]> {
        let slopes: [[f64; 3]; TERMS] = std::array::from_fn(|t| {
            let p = POWERS[t];
            std::array::from_fn(|a| {
                let mut value = f64::from(p[a]) / scale;
                for x in 0..3 {
                    value *= at[x].powi(if x == a { (p[x] - 1).max(0) } else { p[x] });
                }
                value
            })
        });
        (0..ALL).map(|i| cube::times(&self.stiffness, &cube::strain(slopes[i / 3], i % 3))).collect()
    }
}

/// The stress (xx, yy, zz, yz, zx, xy) in pascals at each bit of the surface. `None` where too little of the part is
/// around to tell.
pub fn on_surface(part: &Part, problem: &Problem, answer: &Answer, bits: &[Bit]) -> Result<Vec<Option<[f64; 6]>>, Refusal> {
    let Values::Solid(stiffness) = part.material else { return Err(Refusal::Unusable("a material")) };
    let ways = Ways::new(stiffness);
    Ok(bits.par_iter().map(|bit| at_bit(&ways, part, problem, answer, bits, bit)).collect())
}

fn at_bit(ways: &Ways, part: &Part, problem: &Problem, answer: &Answer, bits: &[Bit], bit: &Bit) -> Option<[f64; 6]> {
    let grid = &problem.grid;
    let scale = REACH * grid.side;
    let (cubes, near) = around(problem, bits, bit);
    let local = |at: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| (at[x] - bit.at[x]) / scale) };

    // Nodes on the inner side of the surface nearest to them.
    let mut nodes: Vec<u32> = cubes.iter().flat_map(|c| grid.corners(*c)).collect();
    nodes.sort_unstable();
    nodes.dedup();
    let mut seen = vec![];
    for node in nodes {
        let at = local(grid.at(node));
        let far = dot(at, at);
        if far >= 1.0 {
            continue;
        }
        let nearest = near.iter().map(|b| local(b.at)).zip(&near).map(|(b, bit)| {
            let to = [at[0] - b[0], at[1] - b[1], at[2] - b[2]];
            (dot(to, to), dot(to, bit.facing))
        });
        let above = nearest.min_by(|a, b| a.0.total_cmp(&b.0)).map_or(0.0, |n| n.1);
        if above * REACH < 1e-3 && let Some(moved) = answer.at(node) {
            seen.push((at, 1.0 - far, [moved[0], moved[1], moved[2]]));
        }
    }
    if seen.len() < 4 {
        return None;
    }
    // As warm as it is here, all of it would grow alike, which takes no stress: that comes off first. The rest of the growth
    // pushes at the inside and at the surface as if it were a load, and is no stress either in the end.
    let warm = match &part.warm {
        None => None,
        Some(warm) => {
            let terms = |at: [f64; 3]| [1.0, at[0], at[1], at[2], at[0] * at[0], at[1] * at[1], at[2] * at[2], at[1] * at[2], at[2] * at[0], at[0] * at[1]];
            let here = (warm.above)(bit.at);
            let (mut square, mut known) = (vec![0.0; 100], vec![0.0; 10]);
            for (at, weight, _) in &seen {
                let terms = terms(*at);
                let more = (warm.above)(std::array::from_fn(|x| bit.at[x] + scale * at[x])) - here;
                for i in 0..10 {
                    known[i] += weight * terms[i] * more;
                    (0..10).for_each(|j| square[i * 10 + j] += weight * terms[i] * terms[j]);
                }
            }
            let shares = settle(square, known, 1e-9)?;
            let [x, y, z, yz, zx, xy] = warm.growth.map(|g| g * here * scale);
            let grows = [[x, xy / 2.0, zx / 2.0], [xy / 2.0, y, yz / 2.0], [zx / 2.0, yz / 2.0, z]];
            for (at, _, moved) in &mut seen {
                moved.iter_mut().zip(grows).for_each(|(m, g)| *m -= dot(g, *at));
            }
            Some((cube::times(&ways.stiffness, &warm.growth), shares, terms))
        }
    };

    let first = seen[0].2;

    // One way that balances what pulls at the inside; the others come on top of it.
    let mut whole = [0.0; ALL];
    let inner = part.body_near(bit.at, scale);
    let body = inner.at(bit.at);
    let mut right = [0.0; BALANCE];
    for axis in 0..3 {
        right[axis * 4] = -body[axis];
        for x in 0..3 {
            right[axis * 4 + 1 + x] = -inner.grows[axis][x] * scale;
        }
    }
    if let Some((push, shares, _)) = &warm {
        // How fast it gets warmer, there and for each axis further on.
        let slopes = [
            [shares[1], shares[2], shares[3]],
            [2.0 * shares[4], shares[9], shares[8]],
            [shares[9], 2.0 * shares[5], shares[7]],
            [shares[8], shares[7], 2.0 * shares[6]],
        ];
        for (m, slope) in slopes.into_iter().enumerate() {
            pulls(push, slope).into_iter().enumerate().for_each(|(axis, p)| right[axis * 4 + m] += p / scale);
        }
    }
    if right.iter().any(|v| *v != 0.0) {
        let right = right.map(|v| v * scale * scale / ways.stiffness[0][0]);
        let square: Vec<f64> = (0..BALANCE * BALANCE).map(|i| cube::dot(&ways.balance[i / BALANCE], &ways.balance[i % BALANCE])).collect();
        let shares = settle(square, right.to_vec(), 0.0)?;
        for (row, share) in ways.balance.iter().zip(shares) {
            whole.iter_mut().zip(row).for_each(|(w, r)| *w += share * r);
        }
    }

    let mut square = vec![0.0; FREE * FREE];
    let mut known = vec![0.0; FREE];
    let mut add = |row: &[f64; FREE], value: f64, weight: f64| {
        for (i, r) in row.iter().enumerate() {
            let r = r * weight;
            known[i] += r * value;
            square[i * FREE..=i * FREE + i].iter_mut().zip(row).for_each(|(s, q)| *s += r * q);
        }
    };
    for (at, weight, moved) in &seen {
        let terms: [f64; TERMS] = std::array::from_fn(|t| (0..3).map(|x| at[x].powi(POWERS[t][x])).product());
        for (axis, row) in ways.moves(&terms).iter().enumerate() {
            let there: f64 = terms.iter().enumerate().map(|(t, v)| v * whole[t * 3 + axis]).sum();
            add(row, moved[axis] - first[axis] - there, weight * weight);
        }
    }
    let count = grid.side / ways.stiffness[0][0];
    for other in &near {
        let at = local(other.at);
        let weight = SURFACE * (1.0 - dot(at, at)).max(0.0) * (other.area / grid.side.powi(2)).min(1.0).sqrt() * count;
        if weight == 0.0 {
            continue;
        }
        let swells = warm.as_ref().map_or([0.0; 3], |(push, shares, terms)| {
            pulls(push, other.facing).map(|p| p * cube::dot(shares, &terms(at)))
        });
        let mut rows = [[0.0; FREE]; 3];
        let mut there = [0.0; 3];
        for (i, stress) in ways.stresses(at, scale).iter().enumerate() {
            for (axis, p) in pulls(stress, other.facing).into_iter().enumerate().filter(|(_, p)| *p != 0.0) {
                rows[axis].iter_mut().zip(&ways.ways[i]).for_each(|(r, w)| *r += p * w);
                there[axis] += p * whole[i];
            }
        }
        for axis in 0..3 {
            if let Some(pull) = other.pull[axis] {
                add(&rows[axis], pull + swells[axis] - there[axis], weight * weight);
            }
        }
    }
    let shares = settle(square, known, 1e-7)?;
    let mut stress = [0.0; 6];
    for (i, one) in ways.stresses([0.0; 3], scale).iter().enumerate() {
        let share = whole[i] + cube::dot(&ways.ways[i], &shares);
        stress.iter_mut().zip(one).for_each(|(s, o)| *s += share * o);
    }
    if let Some((push, shares, _)) = &warm {
        stress.iter_mut().zip(push).for_each(|(s, p)| *s -= p * shares[0]);
    }
    stress.iter().all(|s| s.is_finite()).then_some(stress)
}

/// The stress at points of the surface, such as those of a drawing, from that of the bits round each. `facing` is the
/// direction of the surface at each point. `None` where no bit is near that faces the same way.
pub fn drawn(grid: &Grid, bits: &[Bit], stress: &[Option<[f64; 6]>], points: &[[f64; 3]], facing: &[[f64; 3]]) -> Vec<Option<[f64; 6]>> {
    let one = |at: &[f64; 3], facing: &[f64; 3]| {
        let home: [i64; 3] = std::array::from_fn(|x| ((at[x] - grid.origin[x]) / grid.side).floor() as i64);
        let (mut sum, mut all) = ([0.0; 6], 0.0);
        for i in 0..27 {
            let cube: [i64; 3] = [home[0] + i % 3 - 1, home[1] + i / 3 % 3 - 1, home[2] + i / 9 - 1];
            if (0..3).any(|x| cube[x] < 0 || cube[x] >= i64::from(grid.cells[x])) {
                continue;
            }
            let cube = grid.cube(cube.map(|c| c as u32));
            let first = bits.partition_point(|b| b.cube < cube);
            for (bit, stress) in bits[first..].iter().zip(&stress[first..]).take_while(|(b, _)| b.cube == cube) {
                let to: [f64; 3] = std::array::from_fn(|x| (bit.at[x] - at[x]) / grid.side);
                let near = (1.0 - dot(to, to)).max(0.0).powi(2) * (dot(bit.facing, *facing) - 0.5).max(0.0);
                if let Some(stress) = stress.filter(|_| near > 0.0) {
                    sum.iter_mut().zip(stress).for_each(|(s, v)| *s += near * v);
                    all += near;
                }
            }
        }
        (all > 0.0).then(|| sum.map(|s| s / all))
    };
    points.par_iter().zip(facing).map(|(at, facing)| one(at, facing)).collect()
}

/// The cubes within reach of a bit that hang together with its own, and the bits of the surface on them. What is on
/// the other side of a gap has no say.
fn around<'a>(problem: &Problem, bits: &'a [Bit], bit: &Bit) -> (Vec<u32>, Vec<&'a Bit>) {
    const WIDE: usize = 7;
    let grid = &problem.grid;
    let home = grid.cube_place(bit.cube);
    let mut met = [false; WIDE * WIDE * WIDE];
    let slot = |at: [u32; 3]| -> Option<usize> {
        let step: [usize; 3] = std::array::from_fn(|x| (at[x] + 3).wrapping_sub(home[x]) as usize);
        step.iter().all(|s| *s < WIDE).then(|| step[0] + WIDE * (step[1] + WIDE * step[2]))
    };
    let mut cubes = vec![];
    let mut next = vec![home];
    while let Some(at) = next.pop() {
        if (0..3).any(|x| at[x] >= grid.cells[x]) {
            continue;
        }
        let Some(met) = slot(at).map(|s| &mut met[s]).filter(|m| !**m) else { continue };
        *met = true;
        if problem.fill.of(grid.cube(at)) == 0.0 {
            continue;
        }
        cubes.push(grid.cube(at));
        for x in 0..3 {
            for step in [1, u32::MAX] {
                let mut to = at;
                to[x] = to[x].wrapping_add(step);
                next.push(to);
            }
        }
    }
    let near = cubes.iter().flat_map(|c| {
        let first = bits.partition_point(|b| b.cube < *c);
        bits[first..].iter().take_while(move |b| b.cube == *c)
    });
    let near = near.collect();
    (cubes, near)
}

/// Solves a small symmetric problem, given its lower half. `least` keeps what the data say nothing about near zero.
pub(crate) fn settle(mut m: Vec<f64>, mut v: Vec<f64>, least: f64) -> Option<Vec<f64>> {
    let n = v.len();
    let most = (0..n).map(|i| m[i * n + i]).fold(0.0, f64::max);
    for i in 0..n {
        m[i * n + i] += least * most;
        for j in 0..=i {
            let (above, row) = m.split_at_mut(i * n);
            let other = if i == j { None } else { Some(&above[j * n..j * n + j]) };
            let sum = match other {
                Some(other) => cube::dot(&row[..j], other),
                None => row[..j].iter().map(|x| x * x).sum(),
            };
            let left = row[j] - sum;
            if i == j {
                if left.is_nan() || left <= 0.0 {
                    return None;
                }
                row[i] = left.sqrt();
            } else {
                row[j] = left / above[j * n + j];
            }
        }
        let sum = cube::dot(&m[i * n..i * n + i], &v[..i]);
        v[i] = (v[i] - sum) / m[i * n + i];
    }
    for i in (0..n).rev() {
        let sum: f64 = (i + 1..n).map(|k| m[k * n + i] * v[k]).sum();
        v[i] = (v[i] - sum) / m[i * n + i];
    }
    Some(v)
}

/// What a stress (xx, yy, zz, yz, zx, xy) pulls with on a surface that faces this way.
pub fn pulls(s: &[f64; 6], facing: [f64; 3]) -> [f64; 3] {
    let [x, y, z] = facing;
    [s[0] * x + s[5] * y + s[4] * z, s[5] * x + s[1] * y + s[3] * z, s[4] * x + s[3] * y + s[2] * z]
}

fn unit(axis: usize) -> [f64; 3] {
    std::array::from_fn(|x| if x == axis { 1.0 } else { 0.0 })
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn length(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}
