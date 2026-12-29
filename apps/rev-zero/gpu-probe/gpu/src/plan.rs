//! What the phone's GPU is asked to do for one problem: the grids, and the passes of one step of the solve in their order.
//!
//! Everything here is in single precision, because Apple's GPUs have nothing else. `App/Analysis/Metal/Field.metal` holds
//! the passes. What comes back is a correction, and is judged in double precision before it counts.

/// Points of one group, whose shares of a sum are added up together.
pub const GROUP: u32 = 128;
/// In a list, instead of a number: there is none.
pub const NONE: u32 = u32::MAX;

/// Laid out like `Cube` in Field.h.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Cube {
    pub corners: [u32; 8],
    pub full: f32,
    pub region: u32,
}

/// One grid, finest first. Only cubes and points that hold something are in it.
#[derive(Default)]
pub struct Level {
    pub cubes: Vec<Cube>,
    /// For each point the eight cubes round it, first the one that has it as corner 0.
    pub around: Vec<u32>,
    /// One over the diagonal; 0 where nothing can move.
    pub inverse: Vec<f32>,
    pub film: Vec<f32>,
    /// For each point eight of the next coarser grid, some of them more than once.
    pub parents: Vec<u32>,
    /// For each point the 27 of the next finer grid round it.
    pub children: Vec<u32>,
}

/// A kernel of Field.metal, in the order in which `Runner.swift` names them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Kernel {
    First,
    Turn,
    Rest,
    Down,
    Up,
    Weigh,
    Aim,
    Across,
    Go,
    Total,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pass {
    pub kernel: Kernel,
    /// Of what is written.
    pub level: u8,
    pub a: f32,
    pub b: f32,
    /// The last step of the smoothing is in the second of its two buffers.
    pub swapped: bool,
}

pub struct Plan {
    pub unknowns: usize,
    pub levels: Vec<Level>,
    /// 64 blocks, one for each pair of corners. Those of a solid are three columns of four numbers.
    pub matrices: Vec<f32>,
    /// One step of the solve.
    pub passes: Vec<Pass>,
}

/// Smoothing passes before and after the coarser grid has its say.
const SMOOTHINGS: usize = 3;
/// On the coarsest grid, which has a hundred points or so.
const LAST: usize = 40;

/// Stands in for the core's own until that is in.
pub fn plan(cells: [usize; 3], fill: &[f32], cube: &[f64], fixed: &[bool], film: Option<&[f64]>, most: f64) -> (Plan, Vec<u32>) {
    let d = if cube.len() == 64 { 1 } else { 3 };
    let n = 8 * d;
    let mut plan = Plan { unknowns: d, levels: vec![], matrices: vec![], passes: vec![] };
    for corner in 0..8 {
        for other in 0..8 {
            if d == 1 {
                plan.matrices.push(cube[corner * n + other] as f32);
                continue;
            }
            for column in 0..3 {
                plan.matrices.extend((0..3).map(|row| cube[(3 * corner + row) * n + 3 * other + column] as f32));
                plan.matrices.push(0.0);
            }
        }
    }
    let (mut cells, mut fill, mut fixed, mut film) = (cells, fill.to_vec(), fixed.to_vec(), film.map(<[f64]>::to_vec));
    let mut first = vec![];
    let mut before: Option<([usize; 3], Vec<u32>)> = None;
    loop {
        let sides = cells.map(|c| c + 1);
        let all: usize = sides.iter().product();
        let at = |x: usize, y: usize, z: usize| x + sides[0] * (y + sides[1] * z);
        let corner = |e: usize, c: usize| at(e % cells[0] + (c & 1), e / cells[0] % cells[1] + (c >> 1 & 1), e / cells[0] / cells[1] + (c >> 2));
        let used: Vec<usize> = (0..fill.len()).filter(|e| fill[*e] > 0.0).collect();
        let mut number = vec![NONE; all];
        used.iter().for_each(|e| (0..8).for_each(|c| number[corner(*e, c)] = 0));
        let nodes: Vec<u32> = (0..all).filter(|p| number[*p] == 0).map(|p| p as u32).collect();
        nodes.iter().enumerate().for_each(|(i, p)| number[*p as usize] = i as u32);
        let mut level = Level { around: vec![NONE; nodes.len() * 8], ..Level::default() };
        let mut diagonal = vec![0.0; nodes.len() * d];
        for (i, e) in used.iter().enumerate() {
            let corners = std::array::from_fn(|c| number[corner(*e, c)]);
            for (c, p) in corners.iter().enumerate() {
                level.around[*p as usize * 8 + c] = i as u32;
                (0..d).for_each(|u| diagonal[*p as usize * d + u] += f64::from(fill[*e]) * cube[(c * d + u) * (n + 1)]);
            }
            level.cubes.push(Cube { corners, full: fill[*e], region: 0 });
        }
        for (i, p) in nodes.iter().enumerate() {
            for u in 0..d {
                let from = *p as usize * d + u;
                if let Some(film) = &film {
                    diagonal[i * d + u] += film[from];
                    level.film.push(film[from] as f32);
                }
                level.inverse.push(if fixed[from] { 0.0 } else { (1.0 / diagonal[i * d + u]) as f32 });
            }
        }
        if let Some((fine, finer)) = &before {
            for p in &nodes {
                let p = *p as usize;
                let c = [p % sides[0], p / sides[0] % sides[1], p / sides[0] / sides[1]];
                for slot in 0..27 {
                    let o = [slot % 3, slot / 3 % 3, slot / 9];
                    let q: [usize; 3] = std::array::from_fn(|a| (2 * c[a] + o[a]).wrapping_sub(1));
                    level.children.push(if (0..3).all(|a| q[a] < fine[a]) { finer[q[0] + fine[0] * (q[1] + fine[1] * q[2])] } else { NONE });
                }
            }
            for (i, p) in finer.iter().enumerate().filter(|(_, p)| **p != NONE) {
                let c = [i % fine[0], i / fine[0] % fine[1], i / fine[0] / fine[1]];
                let last = plan.levels.last_mut().map(|l: &mut Level| &mut l.parents);
                debug_assert!(*p != NONE);
                if let Some(parents) = last {
                    parents.extend((0..8).map(|k| number[at((c[0] + (k & 1)) / 2, (c[1] + (k >> 1 & 1)) / 2, (c[2] + (k >> 2)) / 2)]));
                }
            }
        }
        if plan.levels.is_empty() {
            first = nodes;
        }
        plan.levels.push(level);
        if cells.iter().product::<usize>() < 64 || plan.levels.len() > 8 {
            break;
        }
        before = Some((sides, number));
        let coarse = cells.map(|c| c.div_ceil(2));
        let mut half = vec![0.0f32; coarse.iter().product()];
        for (e, full) in fill.iter().enumerate() {
            // An eighth of the volume, and twice the size.
            half[e % cells[0] / 2 + coarse[0] * (e / cells[0] % cells[1] / 2 + coarse[1] * (e / cells[0] / cells[1] / 2))] += full / 4.0;
        }
        let next = coarse.map(|c| c + 1);
        let place = |p: usize| [p % next[0], p / next[0] % next[1], p / next[0] / next[1]];
        let held = (0..next.iter().product::<usize>() * d)
            .map(|i| {
                let p = place(i / d);
                fixed[at((2 * p[0]).min(cells[0]), (2 * p[1]).min(cells[1]), (2 * p[2]).min(cells[2])) * d + i % d]
            })
            .collect();
        film = film.map(|film| {
            let mut sum = vec![0.0; next.iter().product::<usize>() * d];
            for (i, f) in film.iter().enumerate() {
                let p = i / d;
                let c = [p % sides[0], p / sides[0] % sides[1], p / sides[0] / sides[1]];
                for k in 0..8 {
                    sum[((c[0] + (k & 1)) / 2 + next[0] * ((c[1] + (k >> 1 & 1)) / 2 + next[1] * ((c[2] + (k >> 2)) / 2))) * d + i % d] += f / 8.0;
                }
            }
            sum
        });
        (cells, fill, fixed) = (coarse, half, held);
    }
    plan.passes = step(plan.levels.len(), most);
    (plan, first)
}

/// One step: a cycle down to the coarsest grid and back, then as far along the new direction as is best.
fn step(levels: usize, most: f64) -> Vec<Pass> {
    let mut passes = vec![];
    let mut swapped = false;
    let mut add = |kernel, level: usize, a: f64, b: f64, after: bool| {
        passes.push(Pass { kernel, level: level as u8, a: a as f32, b: b as f32, swapped: swapped && matches!(kernel, Kernel::Turn | Kernel::Rest) });
        swapped = after;
    };
    // Chebyshev's polynomial over the upper part of what the matrix can do; the coarser grid sees to the rest.
    let mut smooth = |add: &mut dyn FnMut(Kernel, usize, f64, f64, bool), level: usize, fresh: bool, times: usize, low: f64| {
        let (middle, reach) = (most * (1.0 + low) / 2.0, most * (1.0 - low) / 2.0);
        let slope = middle / reach;
        let mut rho = 1.0 / slope;
        add(Kernel::First, level, 1.0 / middle, if fresh { 0.0 } else { 1.0 }, false);
        for turn in 1..times {
            let next = 1.0 / (2.0 * slope - rho);
            add(Kernel::Turn, level, next * rho, 2.0 * next / reach, turn % 2 == 1);
            rho = next;
        }
    };
    for level in 0..levels - 1 {
        smooth(&mut add, level, true, SMOOTHINGS, 0.1);
        add(Kernel::Rest, level, 0.0, 0.0, false);
        add(Kernel::Down, level + 1, 0.0, 0.0, false);
    }
    smooth(&mut add, levels - 1, true, LAST, 0.002);
    for level in (0..levels - 1).rev() {
        add(Kernel::Up, level, 0.0, 0.0, false);
        add(Kernel::Rest, level, 0.0, 0.0, false);
        smooth(&mut add, level, false, SMOOTHINGS, 0.1);
    }
    for (which, kernel) in [Kernel::Weigh, Kernel::Across, Kernel::Go].into_iter().enumerate() {
        add(kernel, 0, 0.0, 0.0, false);
        add(Kernel::Total, 0, which as f64, 0.0, false);
        if kernel == Kernel::Weigh {
            add(Kernel::Aim, 0, 0.0, 0.0, false);
        }
    }
    passes
}
