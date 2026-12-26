//! When to build, and which build is on screen.

/// Which revision of the model is wanted, building, attempted and on screen.
///
/// A build is not interrupted for a newer revision, or a slider that keeps moving would
/// never show anything. Revisions that arrive during a build are collapsed into one: the
/// newest. Dragging a slider never builds a queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct BuildSchedule {
    pub wanted: u64,
    pub building: Option<u64>,
    /// The last revision that finished, whether it worked or not.
    pub finished: u64,
    /// The revision whose geometry is on screen.
    pub shown: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BuildEvent {
    /// The source or a parameter changed.
    Changed,
    Finished { revision: u64, succeeded: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct BuildStep {
    pub next: BuildSchedule,
    /// Start building this revision now.
    pub start: Option<u64>,
    /// Put the finished build on screen.
    pub show: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn build_schedule_initial() -> BuildSchedule {
    BuildSchedule { wanted: 0, building: None, finished: 0, shown: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn build_schedule_step(state: BuildSchedule, event: BuildEvent) -> BuildStep {
    let mut next = state;
    let mut show = false;
    match event {
        BuildEvent::Changed => next.wanted = state.wanted.saturating_add(1),
        BuildEvent::Finished { revision, succeeded } => {
            // Only the build in flight can finish; anything else is a stray callback.
            if state.building == Some(revision) {
                next.building = None;
                next.finished = revision;
                if succeeded {
                    next.shown = revision;
                    show = true;
                }
            }
        }
    }
    let start = (next.building.is_none() && next.finished != next.wanted).then_some(next.wanted);
    if start.is_some() {
        next.building = start;
    }
    BuildStep { next, start, show }
}
