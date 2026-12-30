use crate::protocol::*;

/// What any block before may have left behind. The first proof shows that every place is like this.
fn any_place(room: u32) -> PagePlace {
    let place: PagePlace = kani::any();
    kani::assume(place.top <= room && place.height <= room - place.top && place.page < u32::MAX - 4);
    place
}

/// Nothing is cut by the end of a page, whatever is in a report: every block is within its page, and as high as it asked
/// for unless no page has that much room.
#[kani::proof]
#[kani::unwind(5)]
fn no_block_is_cut() {
    let (blocks, room): ([PageBlock; 3], u32) = (kani::any(), kani::any());
    let last = kani::any::<bool>().then(|| any_place(room));
    let Some(place) = page_place(&blocks, last, room) else { return assert!(false) };
    assert!(place.top <= room && place.height <= room - place.top);
    assert!(place.height == blocks[0].height.min(room));
}

/// They are read in the order they were written, and none lies on another. No page is left out or left empty.
#[kani::proof]
#[kani::unwind(5)]
fn blocks_follow_each_other() {
    let (blocks, room): ([PageBlock; 3], u32) = (kani::any(), kani::any());
    let Some(first) = page_place(&blocks, None, room) else { return assert!(false) };
    assert!(first.page == 0 && first.top == 0);
    let last = any_place(room);
    let Some(next) = page_place(&blocks, Some(last), room) else { return assert!(false) };
    if next.page == last.page {
        assert!(next.top >= last.top + last.height && next.top - last.top - last.height == blocks[0].gap);
    } else {
        assert!(next.page == last.page + 1 && next.top == 0);
    }
}

/// A heading is on the page of the words under it, and a picture on that of its caption, as long as a page can hold what
/// belongs together. It is shown for the first two of a row, and so for each two in turn.
#[kani::proof]
#[kani::unwind(5)]
fn what_belongs_together_stays_together() {
    let (blocks, room): ([PageBlock; 3], u32) = (kani::any(), kani::any());
    kani::assume(blocks[0].keeps && page_group(&blocks) <= u64::from(room));
    let last = kani::any::<bool>().then(|| any_place(room));
    let Some(first) = page_place(&blocks, last, room) else { return assert!(false) };
    let Some(second) = page_place(&blocks[1..], Some(first), room) else { return assert!(false) };
    assert!(first.page == second.page);
}

/// A page ends only where what comes next does not fit below what is on it.
#[kani::proof]
#[kani::unwind(5)]
fn a_page_is_filled() {
    let (blocks, room): ([PageBlock; 3], u32) = (kani::any(), kani::any());
    let last = any_place(room);
    let Some(next) = page_place(&blocks, Some(last), room) else { return assert!(false) };
    if next.page != last.page {
        let group = page_group(&blocks);
        let needed = if group > u64::from(room) { u64::from(blocks[0].height.min(room)) } else { group };
        assert!(u64::from(last.top) + u64::from(last.height) + u64::from(blocks[0].gap) + needed > u64::from(room));
    }
}
