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
