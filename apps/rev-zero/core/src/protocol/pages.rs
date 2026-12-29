//! Where the blocks of a report stand on its pages, in points from the top of what may be printed on.
//!
//! A block is what is never cut: a line of words, a row of a table, a picture. A report has any number of them, so this
//! places one at a time, and each only has to know where the last one ended.

/// One block of a report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct PageBlock {
    pub height: u32,
    /// The room above it. At the top of a page there is none.
    pub gap: u32,
    /// It belongs to the block after it: a heading to its words, a picture to its caption.
    pub keeps: bool,
}

/// Where a block stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct PagePlace {
    /// From 0.
    pub page: u32,
    pub top: u32,
    /// As high as it asked for, or as the page. What is higher has to be drawn smaller.
    pub height: u32,
}

/// The height of the first block with all that it keeps to it. Twice as wide as a height, so that no sum is cut off.
pub fn page_group(blocks: &[PageBlock]) -> u64 {
    let mut sum = 0u64;
    for (place, block) in blocks.iter().enumerate() {
        let gap = if place == 0 { 0 } else { block.gap };
        sum = sum.saturating_add(u64::from(block.height) + u64::from(gap));
        if !block.keeps {
            break;
        }
    }
    sum
}

/// Where the first of `blocks` stands, after the one at `last`, on pages that have this much room.
///
/// It goes on below the last one if all that it keeps to it fits there, and otherwise begins a page. A group that no page
/// can hold is taken apart.
pub fn page_place(blocks: &[PageBlock], last: Option<PagePlace>, room: u32) -> Option<PagePlace> {
    let block = blocks.first()?;
    let height = block.height.min(room);
    let Some(last) = last else { return Some(PagePlace { page: 0, top: 0, height }) };
    let group = page_group(blocks);
    let needed = if group > u64::from(room) { u64::from(height) } else { group };
    let top = u64::from(last.top) + u64::from(last.height) + u64::from(block.gap);
    match u32::try_from(top) {
        Ok(top) if u64::from(top).saturating_add(needed) <= u64::from(room) => Some(PagePlace { page: last.page, top, height }),
        _ => Some(PagePlace { page: last.page.saturating_add(1), top: 0, height }),
    }
}

/// Where every block stands, in the same order.
#[cfg(not(kani))]
#[uniffi::export]
pub fn page_places(blocks: Vec<PageBlock>, room: u32) -> Vec<PagePlace> {
    let mut places: Vec<PagePlace> = Vec::with_capacity(blocks.len());
    for first in 0..blocks.len() {
        places.extend(page_place(&blocks[first..], places.last().copied(), room));
    }
    places
}
