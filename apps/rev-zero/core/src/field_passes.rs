//! The passes of one step of a solve on the graphics processor, in their order, and whether its lists can be trusted.
//!
//! It has no dependencies, so that the prover reads it. `App/Analysis/Metal/Field.metal` holds the kernels.

/// A kernel of Field.metal, in the order of `FieldPlan.Kernel` in FieldRunner.swift.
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
    /// What is missing on each lump. Then the core works out how the lumps move.
    Collect,
    Shift,
}

/// Smoothing on a grid writes each move into the one of two buffers that the last move is not in, because a point reads
/// its neighbours' last moves while they get new ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pass {
    pub kernel: Kernel,
    /// The grid it writes on; 0 is the finest.
    pub level: u8,
    /// Which step of the smoothing. For `Total`, which sum: 0, 1 or 2.
    pub step: u8,
    /// `First` starts from an answer of 0.
    pub is_fresh: bool,
    /// The last move is in the second buffer.
    pub is_swapped: bool,
}

impl Pass {
    const fn new(kernel: Kernel, level: u8) -> Self {
        Self { kernel, level, step: 0, is_fresh: false, is_swapped: false }
    }
}

/// The most grids, and how often the engine smooths on a side and on the coarsest grid, for which the order is proved. Nothing else is run.
pub const GRIDS: u8 = 10;
pub const SIDE: u8 = 3;
pub const BOTTOM: u8 = 40;

pub fn is_proved(levels: u8, smooth: u8, coarsest: u8) -> bool {
    (1..=GRIDS).contains(&levels) && smooth == SIDE && coarsest == BOTTOM
}

/// One step: down to the coarsest grid and back, smoothing `smooth` times on each side and `coarsest` times there, then, with
/// `lumps`, moves whole lumps of the part, and goes
/// as far along the new direction as is best. Hands each pass to `out`.
pub fn passes(levels: u8, smooth: u8, coarsest: u8, lumps: bool, mut out: impl FnMut(Pass)) {
    let last = levels.saturating_sub(1);
    let smoothing = |out: &mut dyn FnMut(Pass), level, times: u8, is_fresh| {
        out(Pass { is_fresh, ..Pass::new(Kernel::First, level) });
        for step in 1..times {
            out(Pass { step, is_swapped: step.is_multiple_of(2), ..Pass::new(Kernel::Turn, level) });
        }
    };
    for level in 0..last {
        smoothing(&mut out, level, smooth, true);
        out(Pass { is_swapped: smooth.is_multiple_of(2), ..Pass::new(Kernel::Rest, level) });
        out(Pass::new(Kernel::Down, level + 1));
    }
    smoothing(&mut out, last, coarsest, true);
    for level in (0..last).rev() {
        out(Pass::new(Kernel::Up, level));
        out(Pass::new(Kernel::Rest, level));
        smoothing(&mut out, level, smooth, false);
    }
    if lumps {
        out(Pass { is_swapped: (if last == 0 { coarsest } else { smooth }).is_multiple_of(2), ..Pass::new(Kernel::Rest, 0) });
        out(Pass::new(Kernel::Collect, 0));
        out(Pass::new(Kernel::Shift, 0));
    }
    out(Pass::new(Kernel::Weigh, 0));
    out(Pass::new(Kernel::Total, 0));
    out(Pass::new(Kernel::Aim, 0));
    out(Pass::new(Kernel::Across, 0));
    out(Pass { step: 1, ..Pass::new(Kernel::Total, 0) });
    out(Pass::new(Kernel::Go, 0));
    out(Pass { step: 2, ..Pass::new(Kernel::Total, 0) });
}

/// Writes the points into `order`, lump by lump, and into `starts` where each lump begins, with the end. `of` says the lump of
/// each point. `starts` holds zeros, one more than there are lumps.
pub fn by_lump(of: &[u32], order: &mut [u32], starts: &mut [u32]) {
    for lump in of {
        starts[*lump as usize] += 1;
    }
    // Each says where its lump ends, until its points are put in from the last on.
    let mut end = 0;
    for start in starts.iter_mut() {
        end += *start;
        *start = end;
    }
    for (point, lump) in of.iter().enumerate().rev() {
        let place = &mut starts[*lump as usize];
        *place -= 1;
        order[*place as usize] = point as u32;
    }
}

/// In a list of places: there is none here.
pub const NOWHERE: u32 = u32::MAX;

/// Whether every number in the list is the place of something, of which there are `count`. The graphics processor looks
/// nothing up that this did not pass.
pub fn all_within(list: &[u32], count: usize, may_be_nowhere: bool) -> bool {
    list.iter().all(|place| (*place as usize) < count || (may_be_nowhere && *place == NOWHERE))
}
