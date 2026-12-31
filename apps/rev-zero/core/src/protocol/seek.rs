//! Finding the size that gives what was asked for: “it should hold 500 ml”, and the height gives way.
//!
//! The model is tried with one value after another. Every second try is a guess from what came before, which is nearly right
//! for most models, and the others halve what is left, so it ends whatever the model answers.

/// What the model came to, against what is wanted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Came {
    Under,
    /// Within what is allowed.
    Right,
    Over,
    /// It did not build.
    Broken,
}

/// Places on the slider, counted in steps from its least. What is wanted lies after `low` and before `high`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Seek {
    /// Trying the least, then the most.
    First { most: u32 },
    Second { most: u32, first: Came },
    Between { low: u32, high: u32, is_rising: bool, is_guess: bool },
    Found { at: u32 },
    /// Nothing between two neighbours is right.
    Neighbours { low: u32, high: u32 },
    /// The whole range is under it, or over it.
    OutOfReach,
    /// The model breaks on the way.
    Stuck,
}

/// The place to try next. `guess` is used at every second try, as far as it lies in what is left.
pub fn asks(seek: Seek, guess: u32) -> Option<u32> {
    match seek {
        Seek::First { .. } => Some(0),
        Seek::Second { most, .. } => Some(most),
        Seek::Between { low, high, is_guess: true, .. } if low < guess && guess < high => Some(guess),
        Seek::Between { low, high, .. } => Some(low + (high - low) / 2),
        _ => None,
    }
}

/// What is known once the model was tried `at` the place that was asked for.
pub fn seek(now: Seek, at: u32, came: Came) -> Seek {
    let near = |low: u32, high: u32, is_rising, is_guess| if high - low <= 1 { Seek::Neighbours { low, high } } else { Seek::Between { low, high, is_rising, is_guess } };
    match (now, came) {
        (Seek::Found { .. } | Seek::Neighbours { .. } | Seek::OutOfReach | Seek::Stuck, _) => now,
        (_, Came::Right) => Seek::Found { at },
        (_, Came::Broken) => Seek::Stuck,
        (Seek::First { most: 0 }, _) => Seek::OutOfReach,
        (Seek::First { most }, first) => Seek::Second { most, first },
        (Seek::Second { most, first }, last) if first != last => near(0, most, first == Came::Under, true),
        (Seek::Second { .. }, _) => Seek::OutOfReach,
        (Seek::Between { high, is_rising, is_guess, .. }, came) if (came == Came::Under) == is_rising => near(at, high, is_rising, !is_guess),
        (Seek::Between { low, is_rising, is_guess, .. }, _) => near(low, at, is_rising, !is_guess),
    }
}
