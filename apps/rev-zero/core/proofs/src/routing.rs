use crate::protocol::*;

/// What a person sees of a view that was asked for.
fn is_in_sight(to: Destination, on: OnScreen) -> bool {
    let is_clear = !on.has_list && on.on_top.is_none();
    match to {
        Destination::Model => is_clear && on.panel.is_none() && !on.in_room && !on.at_sessions,
        Destination::Room => is_clear && on.panel.is_none() && on.in_room && !on.at_sessions,
        Destination::Parameters => is_clear && on.panel == Some(Panel::Parameters) && !on.at_sessions,
        Destination::Parts => is_clear && on.panel == Some(Panel::Parts) && !on.at_sessions,
        Destination::History => is_clear && on.panel == Some(Panel::History) && !on.at_sessions,
        Destination::Conversation => is_clear && on.panel == Some(Panel::Conversation),
        Destination::Projects => on.on_top.is_none() && !on.in_room && !on.at_sessions,
        Destination::Settings => on.on_top == Some(OnTop::Settings),
        Destination::ProjectSettings => on.on_top == Some(OnTop::ProjectSettings),
        Destination::Compare => on.on_top == Some(OnTop::Ideas) && on.panel == Some(Panel::History) && !on.has_list,
        Destination::Reports => on.on_top == Some(OnTop::Reports),
        Destination::Bench => is_clear && on.panel == Some(Panel::Bench) && !on.at_sessions,
    }
}

/// Whatever was open before, what was asked for is what is seen. An assistant that is told it is there says the truth.
#[kani::proof]
fn what_was_asked_for_is_in_sight() {
    let (to, on, facts): (Destination, OnScreen, ScreenFacts) = (kani::any(), kani::any(), kani::any());
    match screen_after(to, on, facts) {
        ScreenMove::Nowhere(_) => {}
        ScreenMove::Here(next) => {
            assert!(is_in_sight(to, next));
            assert!(to != Destination::Projects || next.has_list);
        }
        // The page of all projects is only for someone who has none open, and nothing covers it.
        ScreenMove::AllProjects(next) => {
            assert!(to == Destination::Projects && !facts.has_project);
            assert!(is_in_sight(to, next) && !next.has_list);
        }
    }
}

/// Only one sheet at a time: what lies on top never comes with a panel that is a sheet itself, the history under its ideas
/// aside.
#[kani::proof]
fn one_sheet_at_a_time() {
    let (to, on, facts): (Destination, OnScreen, ScreenFacts) = (kani::any(), kani::any(), kani::any());
    if let ScreenMove::Here(next) | ScreenMove::AllProjects(next) = screen_after(to, on, facts) {
        match next.on_top {
            None => {}
            Some(OnTop::Ideas) => assert!(next.panel == Some(Panel::History)),
            Some(_) => assert!(next.panel.is_none() || next.panel == Some(Panel::Conversation)),
        }
        // An answer that is being read is only covered or replaced by another view of the model.
        if on.panel == Some(Panel::Conversation) && (next.on_top.is_some() || to == Destination::Projects) && to != Destination::Compare {
            assert!(next.panel == on.panel);
        }
    }
}

/// There is a way to everything that exists, and the reason why there is none is the true one.
#[kani::proof]
fn nowhere_has_its_reason() {
    let (to, on, facts): (Destination, OnScreen, ScreenFacts) = (kani::any(), kani::any(), kani::any());
    match screen_after(to, on, facts) {
        ScreenMove::Nowhere(WhyNowhere::NoProject) => assert!(!facts.has_project && to != Destination::Projects && to != Destination::Settings),
        ScreenMove::Nowhere(WhyNowhere::NoRoom) => assert!(to == Destination::Room && !facts.has_room),
        ScreenMove::Nowhere(WhyNowhere::NothingToCompare) => assert!(to == Destination::Compare && facts.has_project && facts.ideas < 2),
        ScreenMove::Nowhere(WhyNowhere::NoCircuit) => assert!(to == Destination::Bench && facts.has_project && !facts.has_circuit),
        ScreenMove::Here(_) => assert!(facts.has_project || to == Destination::Settings),
        ScreenMove::AllProjects(_) => {}
    }
    if facts.has_project && facts.has_room && facts.has_circuit && facts.ideas > 1 {
        assert!(!matches!(screen_after(to, on, facts), ScreenMove::Nowhere(_)));
    }
}

/// A button opens its panel where it can be seen, and pressed once more takes it away again. Nothing else on the screen
/// changes, but a session that lay over it.
#[kani::proof]
fn a_panels_button_goes_both_ways() {
    let (pressed, on): (Panel, OnScreen) = (kani::any(), kani::any());
    let next = panel_pressed(pressed, on);
    if next.panel.is_some() {
        assert!(next.panel == Some(pressed) && (!next.at_sessions || pressed == Panel::Conversation));
        let again = panel_pressed(pressed, next);
        assert!(again.panel.is_none() && again.at_sessions == next.at_sessions);
    } else {
        assert!(on.panel == Some(pressed));
    }
    assert!(next.has_list == on.has_list && next.in_room == on.in_room && next.on_top == on.on_top);
    // What is open always has the button that closes it.
    let buttons = panel_buttons(next.panel);
    assert!(next.panel.is_none() || buttons[0] == pressed || buttons[1] == pressed || buttons[2] == pressed);
}

/// The assistant is told of every view there is.
#[kani::proof]
fn every_destination_is_listed() {
    let to: Destination = kani::any();
    let mut is_listed = false;
    let mut at = 0;
    while at < DESTINATIONS.len() {
        is_listed |= DESTINATIONS[at] == to;
        at += 1;
    }
    assert!(is_listed);
}
