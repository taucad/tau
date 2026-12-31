//! Which projects a list shows, and in what order.

/// Which projects are shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ShownKind {
    All,
    Pinned,
    Single,
    Assembly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ShownOrder {
    /// The one that changed last is first, as the app lists them.
    Changed,
    /// The newest is first.
    Made,
    Name,
}

/// Where the projects are shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ShownIn {
    /// The page has all of them, the pinned ones first.
    Page,
    /// The list at the side has the pinned ones in a part of their own.
    Recents,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ShownProject {
    pub is_pinned: bool,
    pub is_assembly: bool,
    /// When it was made, in milliseconds.
    pub made: i64,
    /// Its place when all are in the order of their names. Only the system knows how names are sorted in a language.
    pub name: u32,
}

pub fn is_shown(project: ShownProject, kind: ShownKind, place: ShownIn) -> bool {
    let fits = match kind {
        ShownKind::All => true,
        ShownKind::Pinned => project.is_pinned,
        ShownKind::Single => !project.is_assembly,
        ShownKind::Assembly => project.is_assembly,
    };
    fits && !(place == ShownIn::Recents && project.is_pinned)
}

/// What the projects are sorted by, the smallest first. Those that are equal stay as they are listed.
pub fn shown_rank(project: ShownProject, order: ShownOrder) -> (bool, i64) {
    let rank = match order {
        ShownOrder::Changed => 0,
        // `!` turns the order round, and has a value for every number.
        ShownOrder::Made => !project.made,
        ShownOrder::Name => project.name as i64,
    };
    (!project.is_pinned, rank)
}
