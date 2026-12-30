//! All artifacts of a person in one list: the reports in the projects on this device, and what Tau shows to others, which
//! may be from a project that this device does not have. Both speak of the same report by one id.
//!
//! The list never says that nobody can see a report unless that is known.

/// What Tau last said about a report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ArtifactWord {
    /// The project is in no cloud, so there can be no link.
    NoCloud,
    /// Tau was not asked yet, or did not answer.
    NotKnown,
    NoLink,
    /// `is_newest` is whether the link shows the report as it is now, where that can be told.
    Link { is_newest: Option<bool> },
}

/// Who can see a report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ArtifactStand {
    /// Only who can open the project.
    Private,
    Linked,
    /// Anyone with the link, who sees it as it was before.
    LinkedOlder,
    NotKnown,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn artifact_stand(word: ArtifactWord) -> ArtifactStand {
    match word {
        ArtifactWord::NoCloud | ArtifactWord::NoLink => ArtifactStand::Private,
        ArtifactWord::NotKnown => ArtifactStand::NotKnown,
        ArtifactWord::Link { is_newest: Some(false) } => ArtifactStand::LinkedOlder,
        ArtifactWord::Link { .. } => ArtifactStand::Linked,
    }
}

/// Which artifacts the list shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ArtifactKind {
    All,
    /// Those that others may see.
    Linked,
}

/// Whether the list shows one that stands so. What is not known stays in sight, because there may be a link.
pub fn is_on_shelf(kind: ArtifactKind, stand: ArtifactStand) -> bool {
    kind == ArtifactKind::All || stand != ArtifactStand::Private
}

/// One line of the list: the place of its report on this device, and the place of what Tau shows. One of them is there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ArtifactLine {
    pub kept: Option<usize>,
    pub shown: Option<usize>,
}

/// The line that a place has in a list with first all reports of this device and then all that Tau shows. `None` where a
/// report of this device has the line already.
pub fn artifact_line<T: PartialEq>(kept: &[T], shown: &[T], place: usize) -> Option<ArtifactLine> {
    if let Some(id) = kept.get(place) {
        return Some(ArtifactLine { kept: Some(place), shown: shown.iter().position(|other| other == id) });
    }
    let place = place - kept.len();
    let id = shown.get(place)?;
    (!kept.contains(id)).then_some(ArtifactLine { kept: None, shown: Some(place) })
}
