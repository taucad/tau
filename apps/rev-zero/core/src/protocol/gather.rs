//! Parts of a model in the room that look alike are drawn together, as one mesh.
//!
//! Every draw costs the processor about as much for a screw as for a housing, so an assembly was slow by its number of
//! parts. Here the number of draws follows from how large the model is, and not from how many parts it has.

/// A group takes no part that would make it larger, in bytes.
pub const GATHER_GROUP: u64 = 8 << 20;
/// A part larger than this is drawn alone: it is worth a draw, and a group is made again when one of its parts changes.
pub const GATHER_PART: u64 = 1 << 20;
/// All groups together. What is drawn together is a copy, so it needs a limit.
pub const GATHER_ALL: u64 = 64 << 20;

/// What a part would take in a group. `look` is a number for what a group has in common, and `None` for a part that
/// has to be drawn alone: one that is see-through or on its way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct GatherPart {
    pub look: Option<u32>,
    pub bytes: u64,
}

/// The group of one look that still takes parts, and how many that look has had.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct GatherOpen {
    pub groups: u64,
    /// Bytes in the newest group.
    pub filled: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum GatherPlace {
    Alone,
    /// In the newest group of its look.
    Joins,
    /// The first of another group.
    Begins,
}

/// Where the next part of a look goes. `held` is what all groups have together.
pub(crate) fn gather_step(open: GatherOpen, held: u64, bytes: u64) -> (GatherOpen, GatherPlace) {
    if bytes > GATHER_PART || held + bytes > GATHER_ALL {
        (open, GatherPlace::Alone)
    } else if open.groups > 0 && open.filled + bytes <= GATHER_GROUP {
        (GatherOpen { filled: open.filled + bytes, ..open }, GatherPlace::Joins)
    } else {
        (GatherOpen { groups: open.groups + 1, filled: bytes }, GatherPlace::Begins)
    }
}

/// The number of each part's group, counted from 0 in the order of their first parts. `None` for one drawn alone, which
/// a part without company is too.
#[cfg(not(kani))]
#[uniffi::export]
pub fn gather_parts(parts: Vec<GatherPart>) -> Vec<Option<u32>> {
    let mut open = std::collections::HashMap::<u32, (GatherOpen, usize)>::new();
    let mut sizes = Vec::<u32>::new();
    let mut held = 0;
    let places: Vec<Option<usize>> = parts
        .iter()
        .map(|part| {
            let (state, group) = open.entry(part.look?).or_default();
            let (next, place) = gather_step(*state, held, part.bytes);
            *state = next;
            match place {
                GatherPlace::Alone => return None,
                GatherPlace::Joins => {}
                GatherPlace::Begins => {
                    *group = sizes.len();
                    sizes.push(0);
                }
            }
            held += part.bytes;
            sizes[*group] += 1;
            Some(*group)
        })
        .collect();
    let mut count = 0;
    let numbers: Vec<Option<u32>> = sizes
        .iter()
        .map(|size| {
            (*size > 1).then(|| {
                count += 1;
                count - 1
            })
        })
        .collect();
    places.into_iter().map(|place| place.and_then(|group| numbers[group])).collect()
}
