use crate::field_passes::*;

/// Runs the passes on a model of the buffers, and stops at the first that reads what is not there.
///
/// `last` says for each grid in which buffer its last move is, if it has one. `left` says whether what is missing there
/// has that move taken out already. Both are what the kernels in Field.metal do.
struct Buffers {
    last: [Option<bool>; 4],
    left: [bool; 4],
    answers: [bool; 4],
    sums: u8,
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
            Kernel::Weigh | Kernel::Aim | Kernel::Across | Kernel::Go => {
                assert!(at == 0 && self.answers[0], "the search uses the finest grid's answer");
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

/// For up to four grids and up to four moves on each side: every pass reads only what an earlier one wrote, each move is
/// taken out of what is missing exactly once, and a step leaves the buffers as the next one needs them.
#[kani::proof]
#[kani::unwind(6)]
fn every_pass_finds_what_it_reads() {
    let (levels, smooth, coarsest): (u8, u8, u8) = (kani::any(), kani::any(), kani::any());
    kani::assume(levels >= 1 && levels <= 4 && smooth >= 1 && smooth <= 4 && coarsest >= 1 && coarsest <= 4);
    let mut buffers = Buffers { last: [None; 4], left: [true, false, false, false], answers: [false; 4], sums: 0 };
    passes(levels, smooth, coarsest, |pass| buffers.take(pass, levels, coarsest, smooth));
    assert!(buffers.sums == 3 && buffers.left[0]);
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
