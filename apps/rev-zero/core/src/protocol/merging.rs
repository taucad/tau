//! What a project becomes when two devices changed it. One side is what Tau Cloud has, the other what this device has, and
//! both began from the same version. Every value, line and file is settled by the same rule.

/// Whose is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Settled {
    Cloud,
    Mine,
    /// The cloud's, because other devices show it already. The person is asked about the other.
    Clash,
}

/// Each side may have changed it, and `same` says that both have the same now.
pub fn settle(cloud_changed: bool, mine_changed: bool, same: bool) -> Settled {
    match (mine_changed && !same, cloud_changed) {
        (false, _) => Settled::Cloud,
        (true, false) => Settled::Mine,
        (true, true) => Settled::Clash,
    }
}

/// Lines of the earlier version that a side replaced, from the first to before the last. None, where it only added some.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct OldLines {
    pub start: u32,
    pub end: u32,
}

/// Whether two sides changed the same lines, or added some at the same place. Lines next to each other are not the same:
/// a model often has its sizes one below the other.
pub fn lines_meet(one: OldLines, other: OldLines) -> bool {
    match (one.start == one.end, other.start == other.end) {
        (true, true) => one.start == other.start,
        (true, false) => other.start < one.start && one.start < other.end,
        (false, true) => one.start < other.start && other.start < one.end,
        (false, false) => one.start < other.end && other.start < one.end,
    }
}
