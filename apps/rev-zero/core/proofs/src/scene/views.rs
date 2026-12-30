use crate::protocol::scene::*;

/// Up to four views, each started in one before it and, when its work has ended, given up or taken into one before it.
/// The main view is the first, and its work never ends.
fn any_views() -> (List<Shown<u8>>, usize) {
    let mut views = List::new();
    views.push(Shown::main());
    let count = 1 + crate::any_below(4);
    for index in 1..count {
        let mut view = Shown::main();
        view.name = View(index as Word);
        view.from = View(crate::any_below(index) as Word);
        view.end = match kani::any::<u8>() % 3 {
            0 => None,
            1 => Some(End::GivenUp),
            _ => Some(End::TakenInto(View(crate::any_below(index) as Word))),
        };
        views.push(view);
    }
    (views, count)
}

/// Work always goes on in a view that is open: in its own while that is, and otherwise in one that was there before it.
#[kani::proof]
#[kani::unwind(6)]
fn work_goes_on_in_a_view_that_is_open() {
    let (views, count) = any_views();
    let view = View(crate::any_below(count) as Word);
    let place = goes_on_in(&views, view);
    let Some(there) = find_view(&views, place) else { unreachable!() };
    assert!(there.end.is_none());
    let Some(own) = find_view(&views, view) else { unreachable!() };
    if own.end.is_none() {
        assert!(place == view);
    } else {
        assert!(place.0 < view.0);
        // One step up the line changes nothing.
        let next = if let Some(End::TakenInto(taken)) = own.end { taken } else { own.from };
        assert!(goes_on_in(&views, next) == place);
    }
}

/// A view that nobody knows, as one of a project that was replaced, leads to the main one.
#[kani::proof]
#[kani::unwind(6)]
fn an_unknown_view_leads_to_the_main_one() {
    let (views, count) = any_views();
    assert!(goes_on_in(&views, View(count as Word)) == View::MAIN);
}
