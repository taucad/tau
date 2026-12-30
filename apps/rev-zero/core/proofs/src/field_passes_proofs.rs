use crate::field_passes::*;

/// Runs the passes on a model of the buffers, and stops at the first that reads what is not there.
///
/// `last` says for each grid in which buffer its last move is, if it has one. `left` says whether what is missing there
/// has that move taken out already. Both are what the kernels in Field.metal do.
struct Buffers {
    last: [Option<bool>; GRIDS as usize],
    left: [bool; GRIDS as usize],
    answers: [bool; GRIDS as usize],
    sums: u8,
    /// What is missing on the lumps is known, and nothing has moved since.
    collected: bool,
}

impl Buffers {
    fn take(&mut self, pass: Pass, levels: u8, coarsest: u8, smooth: u8) {
        let at = pass.level as usize;
        assert!(pass.level < levels, "every pass is on a grid that is there");
        match pass.kernel {
            Kernel::First => {
                assert!(self.left[at], "a smoothing starts from what is really missing");
                assert!(pass.is_fresh || self.answers[at], "it goes on only from an answer");
                self.last[at] = Some(false);
                self.left[at] = false;
                self.answers[at] = true;
            }
            Kernel::Turn => {
                assert!(self.last[at] == Some(pass.is_swapped), "the last move is read where it was written");
                assert!(pass.step >= 1 && pass.step < if pass.level + 1 == levels { coarsest } else { smooth });
                self.last[at] = Some(!pass.is_swapped);
            }
            Kernel::Rest => {
                assert!(self.last[at] == Some(pass.is_swapped) && !self.left[at], "each move is taken out once");
                self.left[at] = true;
            }
            Kernel::Down => {
                assert!(at >= 1 && self.left[at - 1], "the coarser grid gets what is really missing");
                self.left[at] = true;
                self.answers[at] = false;
            }
            Kernel::Up => {
                assert!(pass.level + 1 < levels && self.answers[at + 1], "the coarser grid has an answer");
                assert!(self.left[at] && self.answers[at]);
                self.last[at] = Some(false);
                self.left[at] = false;
            }
            Kernel::Collect => {
                assert!(at == 0 && self.left[0] && self.answers[0], "the lumps get what is really missing");
                self.collected = true;
            }
            Kernel::Shift => {
                assert!(at == 0 && self.collected && self.answers[0], "the lumps move once, by what was missing on them");
                (self.collected, self.left[0]) = (false, false);
            }
            Kernel::Weigh | Kernel::Aim | Kernel::Across | Kernel::Go => {
                assert!(at == 0 && self.answers[0] && !self.collected, "the search uses the finest grid's answer");
                // The kernel leaves what is missing for the next step.
                if pass.kernel == Kernel::Go {
                    self.left[0] = true;
                }
            }
            Kernel::Total => {
                assert!(pass.step == self.sums, "the sums come in their order");
                self.sums += 1;
            }
        }
    }
}

/// For every plan that may run: every pass reads only what an earlier one wrote, each move is taken out of what is
/// missing exactly once, and a step leaves the buffers as the next one needs them.
fn finds_what_it_reads(from: u8, to: u8) {
    let lumps = kani::any();
    for levels in from..=to {
        let mut buffers = Buffers { last: [None; GRIDS as usize], left: [false; GRIDS as usize], answers: [false; GRIDS as usize], sums: 0, collected: false };
        buffers.left[0] = true;
        passes(levels, SIDE, BOTTOM, lumps, |pass| buffers.take(pass, levels, BOTTOM, SIDE));
        assert!(buffers.sums == 3 && buffers.left[0]);
    }
}

#[kani::proof]
#[kani::unwind(42)]
fn every_pass_finds_what_it_reads_on_few_grids() {
    finds_what_it_reads(1, 5);
}

#[kani::proof]
#[kani::unwind(42)]
fn every_pass_finds_what_it_reads_on_many_grids() {
    finds_what_it_reads(9, GRIDS);
}

#[kani::proof]
#[kani::unwind(42)]
fn every_pass_finds_what_it_reads_on_more_grids() {
    finds_what_it_reads(6, 8);
}

/// Nothing runs that the three above have not gone through.
#[kani::proof]
fn only_such_plans_run() {
    let (levels, smooth, coarsest): (u8, u8, u8) = (kani::any(), kani::any(), kani::any());
    assert!(is_proved(levels, smooth, coarsest) == (((1..=5).contains(&levels) || (6..=8).contains(&levels) || (9..=GRIDS).contains(&levels)) && smooth == SIDE && coarsest == BOTTOM));
}

/// A list that passes holds no place outside, whatever is in it.
#[kani::proof]
#[kani::unwind(7)]
fn a_list_that_passes_stays_within() {
    let list: [u32; 6] = kani::any();
    let (count, may): (usize, bool) = (kani::any(), kani::any());
    let which: usize = kani::any();
    kani::assume(which < list.len());
    if all_within(&list, count, may) {
        assert!((list[which] as usize) < count || (may && list[which] == NOWHERE));
    }
}

/// For any four points in three lumps, some of which may be empty: a point is listed once, among those of its own lump, and nothing else is.
#[kani::proof]
#[kani::unwind(6)]
fn a_lump_gets_its_own_points() {
    let of: [u32; 4] = kani::any();
    kani::assume(all_within(&of, 3, false));
    let (mut order, mut starts) = ([0; 4], [0; 4]);
    by_lump(&of, &mut order, &mut starts);
    assert!(starts[0] == 0 && starts[3] as usize == of.len());
    let point: usize = kani::any();
    kani::assume(point < of.len());
    assert!(order.iter().filter(|p| **p as usize == point).count() == 1);
    let place: usize = kani::any();
    kani::assume(place < order.len());
    let lump = of[order[place] as usize] as usize;
    assert!(starts[lump] as usize <= place && place < starts[lump + 1] as usize);
}
