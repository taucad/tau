//! Puts the projects of a list in order. Nothing here decides: the rules are in `protocol/arranging.rs`.

use crate::protocol::*;

/// The places of the projects that are shown, in the order they are shown in. They come as the app lists them, the one that
/// changed last first.
#[uniffi::export]
pub fn arrange_projects(projects: Vec<ShownProject>, kind: ShownKind, order: ShownOrder, place: ShownIn) -> Vec<u32> {
    let mut shown: Vec<_> = projects.into_iter().zip(0..).filter(|(project, _)| is_shown(*project, kind, place)).collect();
    shown.sort_by_key(|(project, _)| shown_rank(*project, order));
    shown.into_iter().map(|(_, at)| at).collect()
}
