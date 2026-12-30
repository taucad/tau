use crate::protocol::*;

/// How many versions the proofs about keeping one look at. The line from one to the main one can be as long as that.
const SOME: usize = 5;

fn rows(count: u32, columns: u32) -> u32 {
    count.div_ceil(columns)
}

/// A window of any size that has room for one tile, and any number of versions up to the most.
fn any_window() -> (u32, u32, u32) {
    let (count, width, height): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    kani::assume(count >= 1 && count <= MOST_COMPARED);
    // Points of a window, more than any screen has.
    kani::assume(width < 1 << 12 && height < 1 << 12);
    (count, width, height)
}

/// No tile is too small to see a model in, and there is no empty column.
#[kani::proof]
#[kani::unwind(5)]
fn a_compared_model_can_always_be_seen() {
    let (count, width, height) = any_window();
    let tiles = compare_tiles(count, width, height);
    assert!(tiles.columns >= 1 && tiles.columns <= MOST_COLUMNS && tiles.columns <= count);
    assert!(tiles.height >= TILE);
    if width >= TILE {
        assert!(width / tiles.columns >= TILE);
    }
}

/// When there is a way to have all of them in sight, large enough, the page does not scroll, and in no other way is each
/// model larger.
#[kani::proof]
#[kani::unwind(5)]
fn all_are_in_sight_as_large_as_they_can_be() {
    let (count, width, height) = any_window();
    let other: u32 = kani::any();
    kani::assume(other >= 1 && other <= MOST_COLUMNS && other <= count);
    let tiles = compare_tiles(count, width, height);
    if tile_side(count, width, height, other) >= TILE {
        assert!(tiles.height * rows(count, tiles.columns) <= height);
        assert!(tile_side(count, width, height, tiles.columns) >= tile_side(count, width, height, other));
    }
}

/// Versions as the scene has them: each was started in one that was there before, and the main one never ends.
fn any_versions() -> [Candidate; SOME] {
    let mut all = [Candidate { from: 0, is_open: true, is_seen: kani::any() }; SOME];
    for place in 1..SOME {
        let from: u32 = kani::any();
        kani::assume((from as usize) < place);
        all[place] = Candidate { from, is_open: kani::any(), is_seen: kani::any() };
    }
    all
}

/// Where the scene takes a version in: the nearest open one up its line. It is `target_of` in `scene/views.rs`.
fn taken_into(all: &[Candidate; SOME], kept: usize) -> usize {
    let mut place = all[kept].from as usize;
    for _ in 0..SOME {
        if all[place].is_open {
            break;
        }
        place = all[place].from as usize;
    }
    place
}

/// Keeping one never puts away the one that is kept, the main one, the one that the kept one goes into, one that has ended
/// or one that the person did not see beside it.
#[kani::proof]
#[kani::unwind(7)]
fn keeping_one_loses_nothing_unseen() {
    let all = any_versions();
    let (kept, idea) = (crate::any_below(SOME), crate::any_below(SOME));
    if is_passed_over(&all, kept, idea) {
        assert!(idea != 0 && idea != kept && idea != taken_into(&all, kept));
        assert!(all[idea].is_open && all[idea].is_seen);
    }
}

/// After one was kept, what is still open of those on the page is the main one or leads to the kept one. So nobody is left
/// with two versions to choose from that were both on the page and that do not follow from each other.
#[kani::proof]
#[kani::unwind(7)]
fn after_keeping_one_there_is_one_line() {
    let all = any_versions();
    let (kept, one, other) = (crate::any_below(SOME), crate::any_below(SOME), crate::any_below(SOME));
    let stays = |idea: usize| all[idea].is_open && all[idea].is_seen && !is_passed_over(&all, kept, idea);
    if stays(one) && stays(other) {
        assert!(leads_to(&all, one, other) || leads_to(&all, other, one));
    }
}
