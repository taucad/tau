//! A project that another device made comes here: its files are written before anything is said about them, and only a file
//! that was looked at can be the reason why it does not open.
//!
//! A project here always has a newest version, if only the empty start (`git/repository.rs`), so "nothing to compare with"
//! is no state, and never passes for "nothing is new".

/// What a model can start in. Whatever Rev0 can make a project of is one of these, so it opens on every device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StartKind {
    /// OpenSCAD.
    Solids,
    /// Exact shapes, with Replicad.
    Exact,
    /// Several models put together, or a circuit as a script, which is read as such a file (D970).
    Assembly,
    Lattice,
    Board,
}

/// `None` for a file that no model of Rev0's starts in.
pub fn start_kind(path: &[u8]) -> Option<StartKind> {
    let kinds: [(&[u8], StartKind); 6] = [
        (b".scad", StartKind::Solids),
        (b".ts", StartKind::Exact),
        (b".usda", StartKind::Assembly),
        (b".tsx", StartKind::Assembly),
        (b".field", StartKind::Lattice),
        (b".circuit.json", StartKind::Board),
    ];
    kinds.into_iter().find(|(ending, _)| path.ends_with(ending)).map(|(_, kind)| kind)
}

/// What to do next with a project that was fetched and has nothing of this device in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArrivalStep {
    /// Note the cloud's newest version as the one to write.
    Note,
    /// Write the files of the version that was noted, and make it the newest here.
    Write,
    /// The files are the cloud's newest version. Only now can anything be said about them.
    Read,
}

/// `is_noted`: a version was noted and its files are not all written. `is_here`: the newest version here holds the cloud's.
/// The app may stop between any two steps and in the middle of one.
pub fn arrival_step(is_noted: bool, is_here: bool) -> ArrivalStep {
    match (is_noted, is_here) {
        (true, _) => ArrivalStep::Write,
        (false, false) => ArrivalStep::Note,
        (false, true) => ArrivalStep::Read,
    }
}

/// What is wrong with a file of a project that is here as a whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ArrivalFault {
    /// The project has no such file.
    Missing,
    /// It is there, and says nothing that can be read.
    Unreadable,
    /// The model starts in it, and it is no model of Rev0's. Somebody chose it elsewhere: Rev0 names no such file.
    Foreign,
}

/// Whether the description of a project can be gone by. `None` when it can.
pub fn description_fault(is_there: bool, is_readable: bool) -> Option<ArrivalFault> {
    match (is_there, is_readable) {
        (false, _) => Some(ArrivalFault::Missing),
        (true, false) => Some(ArrivalFault::Unreadable),
        (true, true) => None,
    }
}

/// Whether the model can start in the file that the description names. `None` when it can.
pub fn start_fault(kind: Option<StartKind>, is_there: bool) -> Option<ArrivalFault> {
    match (kind, is_there) {
        (None, _) => Some(ArrivalFault::Foreign),
        (Some(_), false) => Some(ArrivalFault::Missing),
        (Some(_), true) => None,
    }
}
