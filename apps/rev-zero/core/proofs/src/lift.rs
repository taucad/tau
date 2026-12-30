use crate::protocol::*;

/// From one place to another along one side, in points. Across and down are the same question asked twice.
#[derive(Clone, Copy)]
struct Reach {
    from: i32,
    to: i32,
}

impl Reach {
    fn has(self, other: Reach) -> bool {
        self.from <= other.from && other.to <= self.to
    }
}

/// Anything on glass that is lifted: its words, and its glass with the edge and the shadow, which reaches further.
struct Thing {
    words: Reach,
    glass: Reach,
}

fn any_reach() -> Reach {
    let (from, to): (i32, i32) = (kani::any(), kani::any());
    kani::assume(from <= to);
    Reach { from, to }
}

fn any_thing() -> Thing {
    let (words, glass) = (any_reach(), any_reach());
    kani::assume(glass.from < words.from && words.to < glass.to);
    Thing { words, glass }
}

/// Whether all of it is seen while the picture is on its way: what is in the picture has to be inside the cut, and what is not
/// is drawn by the page, where nothing cuts it.
fn is_whole(thing: &Thing, cut: Reach, has_glass_in_picture: bool) -> bool {
    cut.has(thing.words) && (!has_glass_in_picture || cut.has(thing.glass))
}

/// Whatever is lifted, however large it is and wherever the system cuts its picture: as long as the words are kept, nothing
/// of it is missing at any time.
#[kani::proof]
fn nothing_lifted_is_ever_cut() {
    let (thing, cut) = (any_thing(), any_reach());
    kani::assume(cut.has(thing.words));
    assert!(is_whole(&thing, cut, draws_glass(true)));
}

/// The rule is needed, and not only enough: with the glass in the picture, any cut that ends before the glass does spoils it.
/// That is what the title of a project looked like.
#[kani::proof]
fn glass_in_the_picture_would_be_cut() {
    let (thing, cut) = (any_thing(), any_reach());
    kani::assume(cut.from > thing.glass.from || cut.to < thing.glass.to);
    assert!(!is_whole(&thing, cut, true));
    let bar = Thing { words: Reach { from: 13, to: 31 }, glass: Reach { from: 0, to: TARGET as i32 } };
    let kept = Reach { from: ((TARGET - BAR_KEPT) / 2) as i32, to: ((TARGET + BAR_KEPT) / 2) as i32 };
    assert!(!is_whole(&bar, kept, true) && is_whole(&bar, kept, draws_glass(true)));
}

/// What is not lifted has its glass: the rule takes it from nothing else.
#[kani::proof]
fn what_stays_has_its_glass() {
    assert!(draws_glass(false));
}

/// The title of a project fits into what the top row keeps of it, at every size of text the row allows.
#[kani::proof]
fn a_title_fits_into_what_is_kept() {
    let setting = crate::any_below(BAR_SETTING_MOST + 1);
    assert!(title_line(setting) <= BAR_KEPT && title_line(setting) <= bar_kept());
}
