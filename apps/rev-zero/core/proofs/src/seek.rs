//! Seeking a size for what is wanted ends, stays on the slider, and claims nothing that the model did not say.

use crate::protocol::seek::{Came, Seek, asks, seek};

/// How many tries may still come.
fn left(seek: Seek) -> u32 {
    let halvings = |room: u32| 32 - room.leading_zeros();
    match seek {
        Seek::First { most } => 3 + 2 * halvings(most),
        Seek::Second { most, .. } => 2 + 2 * halvings(most),
        Seek::Between { low, high, is_guess, .. } => 2 * halvings(high - low - 1) + u32::from(is_guess),
        _ => 0,
    }
}

fn any_came() -> Came {
    match kani::any::<u8>() % 4 {
        0 => Came::Under,
        1 => Came::Right,
        2 => Came::Over,
        _ => Came::Broken,
    }
}

fn is_in(seek: Seek, end: u32) -> bool {
    match seek {
        Seek::First { most } => most == end,
        Seek::Second { most, first } => most == end && most > 0 && matches!(first, Came::Under | Came::Over),
        Seek::Between { low, high, .. } => low < high && high - low >= 2 && high <= end,
        Seek::Found { at } => at <= end,
        Seek::Neighbours { low, high } => low < high && high - low == 1 && high <= end,
        Seek::OutOfReach | Seek::Stuck => true,
    }
}

fn any_seek(end: u32) -> Seek {
    let seek = match kani::any::<u8>() % 3 {
        0 => Seek::First { most: kani::any() },
        1 => Seek::Second { most: kani::any(), first: any_came() },
        _ => Seek::Between { low: kani::any(), high: kani::any(), is_rising: kani::any(), is_guess: kani::any() },
    };
    kani::assume(is_in(seek, end));
    seek
}

/// Whatever the model answers and whatever is guessed, no place outside the slider is tried, and each try brings the end
/// nearer. A slider of a thousand steps never takes more than 23.
#[kani::proof]
fn seeking_stays_inside_and_ends() {
    let end: u32 = kani::any();
    let before = any_seek(end);
    let at = asks(before, kani::any()).unwrap();
    assert!(at <= end);
    let after = seek(before, at, any_came());
    assert!(is_in(after, end));
    assert!(left(after) < left(before));
    assert!(left(after) > 0 || asks(after, kani::any()).is_none());
    assert!(left(Seek::First { most: 1_000 }) == 23);
}

/// Where the measure rises, or falls, with the size, a size that is right is found if there is one. The right ones are
/// those from `a` to `b`.
#[kani::proof]
fn what_exists_is_found() {
    let (end, a, b): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    let is_rising: bool = kani::any();
    kani::assume(a <= b && b <= end);
    let (less, more) = if is_rising { (Came::Under, Came::Over) } else { (Came::Over, Came::Under) };
    let model = |at: u32| if at < a { less } else if at > b { more } else { Came::Right };
    let holds = |seek: Seek| match seek {
        Seek::First { .. } => true,
        Seek::Second { first, .. } => first == model(0) && first != Came::Right,
        Seek::Between { low, high, is_rising: rises, .. } => low < a && b < high && rises == is_rising,
        Seek::Found { at } => a <= at && at <= b,
        _ => false,
    };
    let before = any_seek(end);
    kani::assume(holds(before));
    let at = asks(before, kani::any()).unwrap();
    assert!(holds(seek(before, at, model(at))));
}

/// It never says that a size is right unless the model said so of that very size.
#[kani::proof]
fn found_is_what_the_model_said() {
    let before = any_seek(kani::any());
    let (at, came) = (asks(before, kani::any()).unwrap(), any_came());
    if let Seek::Found { at: found } = seek(before, at, came) {
        assert!(came == Came::Right && found == at);
    }
}
