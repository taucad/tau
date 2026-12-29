use crate::protocol::tendons::*;

/// Steps of the longest path, and ties of the largest model, that are looked at.
const MOST: usize = 6;

fn any_steps() -> ([Step; MOST], usize) {
    let steps = std::array::from_fn(|_| Step { piece: kani::any(), is_point: kani::any() });
    (steps, crate::any_below(MOST + 1))
}

/// Every step is in one piece, in the order of the path, and a piece runs from one point to another.
#[kani::proof]
#[kani::unwind(8)]
fn no_step_is_lost() {
    let (steps, count) = any_steps();
    let steps = &steps[..count];
    let mut next = 0;
    let is_taken = pieces(steps, |piece| {
        assert!(piece.start == next && piece.end >= piece.start + 2 && piece.end <= count);
        assert!(steps[piece.start].is_point && steps[piece.end - 1].is_point);
        assert!((piece.start..piece.end).all(|step| steps[step].piece == steps[piece.start].piece));
        assert!(piece.end == count || steps[piece.end].piece != steps[piece.start].piece);
        next = piece.end;
    });
    assert!(!is_taken || (next == count && count > 0));
}

/// A path is refused only where a piece is too short, or starts or ends at something round.
#[kani::proof]
#[kani::unwind(8)]
fn a_good_path_is_taken() {
    let (steps, count) = any_steps();
    let steps = &steps[..count];
    let is_joined = |one: usize, other: usize| other < count && steps[one].piece == steps[other].piece;
    let is_good = |at: usize| {
        let (starts, ends) = (at == 0 || !is_joined(at - 1, at), !is_joined(at, at + 1));
        !(starts && ends) && (steps[at].is_point || !(starts || ends))
    };
    assert!(pieces(steps, |_| ()) == (count > 0 && (0..count).all(is_good)));
}

/// Every constraint that is written belongs to exactly one tie.
#[kani::proof]
#[kani::unwind(8)]
fn ties_share_no_constraint() {
    // Constraints are only ever added, so no tie begins before the one ahead of it.
    let starts: [usize; MOST] = kani::any();
    let (ties, written) = (crate::any_below(MOST + 1), kani::any::<usize>());
    kani::assume(ties == 0 || starts[0] == 0);
    kani::assume(ties > 0 || written == 0);
    kani::assume((1..ties).all(|tie| starts[tie - 1] <= starts[tie]));
    kani::assume(ties == 0 || starts[ties - 1] <= written);
    let one: usize = kani::any();
    let holding = (0..ties).filter(|tie| group(&starts[..ties], written, *tie).contains(&one)).count();
    assert!(holding == usize::from(one < written));
}
