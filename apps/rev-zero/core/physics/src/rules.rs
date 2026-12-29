//! What decides around the solver, as pure functions. `core/proofs/src/physics.rs` proves them, and nothing here may
//! name anything else of the crate, so that what is proved is what runs.

/// What happens to a run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// The solver worked out some steps, and says whether all went well.
    Stepped { well: bool },
    /// The solver was told to go back to a saved state, and says whether it is there.
    Restored { there: bool },
    /// A tie was let go, a pull was set or a hand moved. It touches no place.
    Touched,
}

/// Whether what the solver holds can be shown. Once it cannot, only going back to a saved state helps.
pub const fn good(is_good: bool, event: Event) -> bool {
    match event {
        Event::Stepped { well } => is_good && well,
        Event::Restored { there } => there,
        Event::Touched => is_good,
    }
}

/// What happens to the ties.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Hold {
    /// A tie is let go.
    Release { tie: usize },
    /// Back to a saved state, in which this constraint held or not.
    Restore { held: bool },
}

/// Whether one constraint of the solver still holds. `owner` is the tie it belongs to, if any.
pub const fn holds(owner: Option<usize>, held: bool, event: Hold) -> bool {
    match (event, owner) {
        (Hold::Release { tie }, Some(owner)) => held && owner != tie,
        (Hold::Release { .. }, None) => held,
        (Hold::Restore { held }, _) => held,
    }
}

/// Gives a constraint to a tie. `None` when there is no such constraint, or another tie has it: letting go of one would
/// then let go of a part of the other.
#[must_use]
pub fn claim(owners: &mut [Option<usize>], constraint: usize, tie: usize) -> Option<()> {
    let owner = owners.get_mut(constraint)?;
    match *owner {
        Some(other) if other != tie => None,
        _ => {
            *owner = Some(tie);
            Some(())
        }
    }
}

/// What one part of a world may be made of, with every repetition of it.
pub const PIECES: u64 = 200_000;
/// Stands for every number that is too large.
const TOO_MANY: u64 = PIECES + 1;

/// How large a world is, as far as its text was read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Size {
    /// The pieces of the largest part.
    pub most: u64,
    /// How often all repetitions together repeat a part.
    pub repeats: u64,
}

/// What a text says about its size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Said {
    /// A part has this many pieces.
    Pieces(u64),
    /// One side of a grid is this long. The other one is counted when it is read.
    Side(u64),
    /// What follows is there this many times.
    Repeat(u64),
}

impl Size {
    pub const START: Self = Self { most: 1, repeats: 1 };

    #[must_use]
    pub const fn with(self, said: Said) -> Self {
        let Self { most, repeats } = self;
        match said {
            Said::Pieces(count) => Self { most: larger(most, times(count, 1)), repeats },
            Said::Side(long) => Self { most: larger(most, area(long)), repeats },
            Said::Repeat(count) => Self { most, repeats: times(repeats, count) },
        }
    }

    pub const fn fits(self) -> bool {
        times(self.most, self.repeats) <= PIECES
    }
}

/// `a` times `b`, or [`TOO_MANY`]. Nothing counts as one, so that it cannot hide what it is multiplied with.
pub const fn times(a: u64, b: u64) -> u64 {
    let (a, b) = (larger(a, 1), larger(b, 1));
    if a > PIECES || b > PIECES || a * b > PIECES { TOO_MANY } else { a * b }
}

/// A sixteenth of a square with this side: the points of a grid are cheaper than other pieces.
pub const fn area(side: u64) -> u64 {
    if side > PIECES { TOO_MANY } else { times(side * side / 16, 1) }
}

const fn larger(a: u64, b: u64) -> u64 {
    if a > b { a } else { b }
}
