use crate::protocol::scene::*;

const EVENTS: usize = 4;

/// Any events that one device can have recorded: each follows one that was there before it, or nothing. It goes on in that
/// one's view when it follows the view's newest event, or it is the first of a new view.
struct Tree {
    follows: [Option<usize>; EVENTS],
    view: [u8; EVENTS],
    depth: [u64; EVENTS],
}

impl Tree {
    fn any() -> Tree {
        let mut tree = Tree { follows: [None; EVENTS], view: [0; EVENTS], depth: [1; EVENTS] };
        let mut newest: [Option<usize>; EVENTS] = [None; EVENTS];
        let mut views = 0;
        for event in 0..EVENTS {
            let follows: Option<usize> = if kani::any() { Some(crate::any_below(EVENTS)) } else { None };
            kani::assume(follows.is_none_or(|before| before < event));
            tree.follows[event] = follows;
            let mut goes_on = false;
            if let Some(before) = follows {
                tree.depth[event] = tree.depth[before] + 1;
                goes_on = newest[tree.view[before] as usize] == Some(before) && kani::any::<bool>();
                tree.view[event] = tree.view[before];
            }
            if !goes_on {
                tree.view[event] = views;
                views += 1;
            }
            newest[tree.view[event] as usize] = Some(event);
        }
        tree
    }

    fn place(&self, event: usize) -> Place {
        (View(self.view[event]), self.depth[event])
    }

    fn start(&self, view: View) -> Option<Place> {
        for event in 0..EVENTS {
            if self.view[event] == view.0 {
                return self.follows[event].map(|before| self.place(before));
            }
        }
        None
    }

    /// The definition: walk back from `at`.
    fn has(&self, at: usize, event: usize) -> bool {
        let mut here = Some(at);
        for _ in 0..EVENTS {
            if here == Some(event) {
                return true;
            }
            here = here.and_then(|event| self.follows[event]);
        }
        false
    }
}

/// The index says of every version and every event what walking back from the version says.
#[kani::proof]
#[kani::unwind(6)]
fn the_index_knows_what_a_version_has() {
    let tree = Tree::any();
    let (at, event) = (crate::any_below(EVENTS), crate::any_below(EVENTS));
    assert!(stands_in(tree.place(at), tree.place(event), |view| tree.start(view)) == tree.has(at, event));
}

/// Of any events, the one the index finds is the first that walking back from the version meets.
#[kani::proof]
#[kani::unwind(6)]
fn the_index_finds_the_newest() {
    let tree = Tree::any();
    let at = crate::any_below(EVENTS);
    let listed: [bool; EVENTS] = kani::any();
    let mut events = List::new();
    for event in 0..EVENTS {
        if listed[event] {
            events.push((tree.place(event), event));
        }
    }
    let (mut here, mut first) = (Some(at), None);
    for _ in 0..EVENTS {
        if let Some(event) = here {
            if listed[event] && first.is_none() {
                first = Some(event);
            }
            here = tree.follows[event];
        }
    }
    assert!(newest_in(tree.place(at), &events, |view| tree.start(view)) == first);
}
