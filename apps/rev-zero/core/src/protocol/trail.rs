//! The way back from a session, and from the page of all of them.
//!
//! What the person opened lies on the project's own conversation in the order they opened it. Going back takes the last one
//! off, so back always leads to where they were before. Nothing they did not open lies in between, and nothing they opened
//! is left out.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TrailMove {
    /// A session is opened, or the page of all. `is_in_front`: it is what the person looks at already.
    Opens { is_in_front: bool },
    /// The person went back until this many were left. The system can go back several at once.
    GoesBack { left: u32 },
    /// Straight to the project.
    Closes,
}

/// What becomes of the trail: how many stay, from the first one, and whether what was opened comes after them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TrailStep {
    pub keeps: u32,
    pub adds: bool,
}

/// `count` is how many lie on the project's conversation now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trail_step(count: u32, step: TrailMove) -> TrailStep {
    match step {
        TrailMove::Opens { is_in_front } => TrailStep { keeps: count, adds: !is_in_front },
        TrailMove::GoesBack { left } => TrailStep { keeps: left.min(count), adds: false },
        TrailMove::Closes => TrailStep { keeps: 0, adds: false },
    }
}
