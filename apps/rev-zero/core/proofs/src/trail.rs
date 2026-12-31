use crate::protocol::*;

/// Where the person can be, on top of the project's own conversation.
#[derive(Clone, Copy, PartialEq, Eq, kani::Arbitrary)]
enum Place {
    All,
    Session(u32),
}

/// One more than the longest trail that a proof begins with.
const ROOM: usize = 5;

/// A trail as the app keeps it: only the first `count` say something.
#[derive(Clone, Copy)]
struct Trail {
    places: [Place; ROOM],
    count: usize,
}

impl Trail {
    /// Any one that has room for one more.
    fn any() -> Self {
        let trail = Self { places: kani::any(), count: kani::any() };
        kani::assume(trail.count < ROOM);
        trail
    }

    /// Without one, the person is at the project's conversation.
    fn front(&self) -> Option<Place> {
        self.count.checked_sub(1).map(|last| self.places[last])
    }

    /// As `AppModel.follow` does it.
    fn follow(mut self, step: TrailMove, place: Option<Place>) -> Self {
        let step = trail_step(self.count as u32, step);
        self.count = step.keeps as usize;
        if step.adds {
            self.places[self.count] = place.unwrap();
            self.count += 1;
        }
        self
    }

    fn open(self, place: Place) -> Self {
        self.follow(TrailMove::Opens { is_in_front: self.front() == Some(place) }, Some(place))
    }

    fn back(self) -> Self {
        self.follow(TrailMove::GoesBack { left: self.count.saturating_sub(1) as u32 }, None)
    }

    fn is(&self, other: &Self) -> bool {
        let place = kani::any_where(|place: &usize| *place < ROOM);
        self.count == other.count && (place >= self.count || self.places[place] == other.places[place])
    }
}

/// The rule itself. Whatever the person opens, from wherever they are, is in front, and one step back is exactly where they
/// were, with all that lay beneath. One opening after another, back so leads through every place, the last first.
#[kani::proof]
fn back_leads_where_the_person_was() {
    let (trail, place): (Trail, Place) = (Trail::any(), kani::any());
    let opened = trail.open(place);
    assert!(opened.front() == Some(place));
    if trail.front() == Some(place) {
        assert!(opened.is(&trail));
    } else {
        assert!(opened.back().is(&trail));
    }
}

/// What a trail is made of does not matter to the step, only how long it is, so the rule holds for one of any length: what
/// is opened takes nothing away, and going back adds nothing and leaves what it was asked to.
#[kani::proof]
fn a_trail_of_any_length_is_kept() {
    let (count, left): (u32, u32) = kani::any();
    let opened = trail_step(count, TrailMove::Opens { is_in_front: false });
    assert!(opened == TrailStep { keeps: count, adds: true });
    assert!(trail_step(count, TrailMove::Opens { is_in_front: true }) == TrailStep { keeps: count, adds: false });
    let back = trail_step(count, TrailMove::GoesBack { left });
    assert!(!back.adds && back.keeps <= count && (left > count || back.keeps == left));
}

/// From the page of all to a session, back is that page. From the conversation to a session, it is the conversation.
#[kani::proof]
fn the_page_of_all_is_there_only_for_whoever_came_by_it() {
    let session = Place::Session(kani::any());
    let start = Trail { count: 0, ..Trail::any() };
    assert!(start.open(session).back().front().is_none());
    let chosen = start.open(Place::All).open(session);
    assert!(chosen.back().front() == Some(Place::All));
    assert!(chosen.back().back().front().is_none());
}

/// Nobody is caught: each step back leaves one less, and closing leads to the project from anywhere.
#[kani::proof]
fn the_project_is_always_reached() {
    let trail = Trail::any();
    assert!(trail.back().count == trail.count.saturating_sub(1));
    assert!(trail.follow(TrailMove::Closes, None).front().is_none());
}
