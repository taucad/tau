use super::line::{K, V};
use super::world::*;
use crate::protocol::scene::*;

const FRESH: Fresh = Fresh { draft: Step(200), step: Step(201), view: View(3) };

fn hand_in(state: &State<K, V>, view: View) -> bool {
    state.draft.as_ref().is_some_and(|draft| draft.view == view)
}

fn hand_on(state: &State<K, V>, view: View, register: K) -> bool {
    hand_in(state, view) && state.draft.as_ref().is_some_and(|draft| draft.before.get(0).unwrap().0 == register)
}

/// Whether the hand has made a change that is not recorded yet.
fn drafted_in(state: &State<K, V>, view: View) -> bool {
    hand_in(state, view) && state.draft.as_ref().is_some_and(|draft| draft.now.get(0).unwrap().1.is_some())
}

/// What holds after every ask. Each new event is in a view that was open, on top of the version that view had. No view has
/// moved but by an event of its own, and none has ended but by the record (`ClosedIsFinal`, `Isolated`). The record has
/// at most the hand's change and one event of the ask. Gives how many events landed in `view`.
fn nothing_moves_unsaid(before: &State<K, V>, after: &Outcome<K, V>, view: View) -> usize {
    let (then, now) = (view_of(before, view), view_of(&after.state, view));
    let mut version = then.newest;
    let mut landed = 0;
    for (address, event) in after.record.events.iter() {
        if event.view == view {
            assert!(then.end.is_none());
            assert!(event.follows == version);
            version = Some(*address);
            landed += 1;
        }
    }
    assert!(now.newest == version);
    assert!(now.start == then.start && now.from == then.from && now.by == then.by);
    assert!(now.end == then.end || after.record.ended == now.end.map(|end| (view, end)));
    assert!(after.record.events.len() <= 2);
    if let Some(draft) = &after.state.draft {
        // A hand that is down is in the view on the screen, and the work there goes on.
        assert!(draft.view == after.state.front && open(&after.state, draft.view));
    }
    landed
}

/// Why an ask was refused, as its place in the order of reasons, or `None` when it was granted.
fn reason<T>(answer: &Answer<T>) -> Option<u8> {
    match answer {
        Answer::Refused(Refusal::Malformed) => Some(0),
        Answer::Refused(Refusal::NotAllowed) => Some(1),
        Answer::Refused(Refusal::Closed) => Some(2),
        Answer::Refused(Refusal::Held { .. }) => Some(3),
        Answer::Refused(Refusal::OutOfDate(_) | Refusal::Conflict(_)) => Some(4),
        _ => None,
    }
}

/// The first of the reasons that holds.
fn first(reasons: [bool; 5]) -> Option<u8> {
    let mut first = None;
    for index in (0..5).rev() {
        if reasons[index] {
            first = Some(index as u8);
        }
    }
    first
}

/// How many events a view gets: the hand's change, when the person's ask came past the first three reasons, and the
/// ask's own, when it was granted and had something to write in this view.
fn expect_events(before: &State<K, V>, after: &Outcome<K, V>, who: Who, expected: Option<u8>, writes: Option<View>) {
    assert!(reason(&after.answer) == expected);
    let view = any_view();
    let landed = nothing_moves_unsaid(before, after, view);
    let recorded = who.actor == Actor::PERSON && expected.is_none_or(|reason| reason > 2);
    let own = expected.is_none() && writes == Some(view);
    assert!(landed == (recorded && drafted_in(before, view)) as usize + own as usize);
    assert!(after.state.draft.is_some() == (before.draft.is_some() && !recorded));
    if who.actor != Actor::PERSON {
        assert!(after.state.draft == before.draft);
    }
}

/// A proposal is answered by the first reason against it. It lands as one event in the view it names, in that view and in
/// no other, only when the table allows it now, the work there goes on, no hand of the person is on what it read, and
/// nothing it read has changed (`OnlyPermitted`, `NoStaleRead`, `LandsWhereAsked`, H28 to H30, H42, H43). One that asks
/// for what is there already makes no event, and is told so (H45).
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::touched_since, super::world::touched_since)]
#[kani::stub(crate::protocol::scene::stale_reads, super::world::stale_reads)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn a_proposal_lands_only_when_nothing_is_against_it() {
    let (world, state, who, view) = (World::any(), any_state(), any_who(), any_view());
    let (read, written): (K, K) = (crate::any_below(2) as K, crate::any_below(2) as K);
    let (mut reads, mut writes) = (List::new(), List::new());
    let value: Option<V> = kani::any();
    reads.push((read, None));
    writes.push((written, value));
    let listed = if kani::any() { Some(List::new()) } else { None };
    let read_list = listed.is_some();
    let base = if kani::any() { version_of(view) } else { named(0) };
    let after = step(&state, who, Ask::Propose { view, base, reads, listed, writes }, FRESH, &world, &address_of);
    let person = who.actor == Actor::PERSON;
    let known = base == version_of(view) || world.held[0];
    let expected = first([
        !known || read != written,
        !may(&state.rights, who.actor, Right::Write, view),
        !open(&state, view),
        !person && (hand_on(&state, view, read) || (read_list && hand_on(&state, view, 1))),
        world.stale,
    ]);
    // Its author saw no value there. When it asks for none, there is nothing to write.
    expect_events(&state, &after, who, expected, value.map(|_| view));
    if expected.is_none() && value.is_none() {
        assert!(after.answer == Answer::Unchanged { view, version: view_of(&after.state, view).newest });
    }
    if let Answer::Landed { view: landed, version, .. } = after.answer {
        assert!(landed == view && version == view_of(&after.state, view).newest);
        // The event keeps that the list was read, for whoever takes it in later.
        let newest = after.record.events.iter().last().map(|(_, event)| &event.body);
        let Some(Body::Change { reads, .. }) = newest else { unreachable!() };
        assert!(reads.iter().any(|read| *read == super::line::LIST) == read_list);
    }
    assert!(after.state.rights == state.rights && after.record.ended.is_none() && after.record.started.is_none());
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::undo_plan, super::world::undo_plan)]
#[kani::stub(crate::protocol::scene::written_by, super::world::written_by)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn only_the_person_presses_undo() {
    a_press(false);
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::redo_plan, super::world::redo_plan)]
#[kani::stub(crate::protocol::scene::written_by, super::world::written_by)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn only_the_person_presses_redo() {
    a_press(true);
}

/// Only the person's press makes a mark, only in a view whose work goes on, and a press that the app makes for them only
/// at the version it is for.
fn a_press(redo: bool) {
    let (world, state, who, view) = (World::any(), any_state(), any_who(), any_view());
    let at = match kani::any::<u8>() % 3 {
        0 => None,
        1 => Some(version_of(view)),
        _ => Some(named(0)),
    };
    let ask = if redo { Ask::Redo { view, at } } else { Ask::Undo { view, at } };
    let after = step(&state, who, ask, FRESH, &world, &address_of);
    // The hand's change is recorded first, so a press for the version before it is for another version.
    let moved = at.is_some_and(|at| at != version_of(view) || drafted_in(&state, view));
    let expected = first([false, who.actor != Actor::PERSON, !open(&state, view), false, moved]);
    let finds = if redo { world.redo } else { world.undo };
    expect_events(&state, &after, who, expected, if finds { Some(view) } else { None });
    for (_, event) in after.record.events.iter() {
        // A mark is a step of its own.
        assert!(matches!(event.body, Body::Change { .. }) || (event.origin.step == FRESH.step && event.view == view));
    }
    assert!(after.state.rights == state.rights && after.record.ended.is_none() && after.record.started.is_none());
}

/// An agent goes back only from a version of which it has seen everything, and only while no hand is in the view
/// (`BackSawEverything`, H38).
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::touched_since, super::world::touched_since)]
#[kani::stub(crate::protocol::scene::restore_plan, super::world::restore_plan)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn an_agent_goes_back_only_over_what_it_has_seen() {
    let (world, state, who, view) = (World::any(), any_state(), any_who(), any_view());
    let base = if kani::any() { version_of(view) } else { named(0) };
    let after = step(&state, who, Ask::Restore { view, to: named(1), base }, FRESH, &world, &address_of);
    let person = who.actor == Actor::PERSON;
    let seen = base == version_of(view);
    let expected = first([
        !(seen || world.held[0]) || !world.held[1],
        !may(&state.rights, who.actor, Right::Write, view),
        !open(&state, view),
        !person && hand_in(&state, view),
        !person && !seen,
    ]);
    expect_events(&state, &after, who, expected, if world.back { Some(view) } else { None });
    assert!(after.state.rights == state.rights && after.record.ended.is_none() && after.record.started.is_none());
}

/// An alternative starts at the version asked for, only where the table allows it. The agent that started it may write in
/// it and close it, and nobody gets any other right.
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::touched_since, super::world::touched_since)]
#[kani::stub(crate::protocol::scene::winner, super::world::winner)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn an_alternative_starts_where_it_was_asked_for() {
    let (world, state, who, view) = (World::any(), any_state(), any_who(), any_view());
    let at = if kani::any() { Some(named(0)) } else { None };
    let after = step(&state, who, Ask::Fork { view, at }, FRESH, &world, &address_of);
    let expected = first([
        at.is_some() && !world.held[0],
        !may(&state.rights, who.actor, Right::Fork, view),
        false,
        false,
        false,
    ]);
    expect_events(&state, &after, who, expected, None);
    assert!(after.record.ended.is_none() && after.state.front == state.front);
    let (right, place) = (any_right(), any_view());
    assert!(may(&after.state.rights, AGENT, right, place) == may(&state.rights, AGENT, right, place));
    match find_view(&after.state.views, FRESH.view) {
        Some(shown) => {
            assert!(expected.is_none() && after.answer == Answer::Started { view: FRESH.view });
            let start = at.unwrap_or(view_of(&after.state, view).newest);
            assert!(shown.by == who);
            assert!(shown.from == view && shown.start == start && shown.newest == start && shown.end.is_none());
            assert!(after.record.started == Some(Started { name: FRESH.view, from: view, by: who, start }));
            if who.actor == AGENT && right != Right::Fork {
                assert!(may(&after.state.rights, AGENT, right, FRESH.view));
            }
        }
        None => assert!(expected.is_some() && after.record.started.is_none()),
    }
}

/// Work ends only where the table allows it, never the main view's, and never under the person's hand.
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn work_ends_only_when_it_may() {
    let (world, state, who, view) = (World::any(), any_state(), any_who(), any_view());
    let after = step(&state, who, Ask::Close { view }, FRESH, &world, &address_of);
    let expected = first([
        view == View::MAIN,
        !may(&state.rights, who.actor, Right::Close, view),
        false,
        who.actor != Actor::PERSON && hand_in(&state, view),
        false,
    ]);
    expect_events(&state, &after, who, expected, None);
    let ends = expected.is_none() && open(&state, view);
    assert!(after.record.ended == if ends { Some((view, End::GivenUp)) } else { None });
    let place = any_view();
    assert!(open(&after.state, place) == (open(&state, place) && !(ends && place == view)));
    assert!(after.state.rights == state.rights && after.record.started.is_none() && after.state.front == state.front);
}

/// An alternative goes into the nearest view up its line whose work goes on, as one event, and its own work ends, also when
/// nothing needed writing. An agent never does it over a conflict. The screen goes along (`TakenUpTheLine`,
/// `TakenInIsClosed`, `AgentsTakeInWithCare`, `OnlyPermitted`).
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::touched_since, super::world::touched_since)]
#[kani::stub(crate::protocol::scene::read_since, super::world::read_since)]
#[kani::stub(crate::protocol::scene::adoption, super::world::adoption)]
#[kani::stub(crate::protocol::scene::conflicts, super::world::conflicts)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn an_alternative_goes_up_its_line_and_its_work_ends() {
    let (world, state, who, source) = (World::any(), any_state(), any_who(), any_view());
    let regardless: bool = kani::any();
    let after = step(&state, who, Ask::Adopt { source, regardless, met: List::new() }, FRESH, &world, &address_of);
    let person = who.actor == Actor::PERSON;
    let target = if source == SECOND && view_of(&state, SECOND).from == FIRST && open(&state, FIRST) { FIRST } else { View::MAIN };
    // It depends on the first register.
    let expected = first([
        source == View::MAIN,
        !(may(&state.rights, who.actor, Right::Write, target) && may(&state.rights, who.actor, Right::Close, source)),
        false,
        !person && (hand_in(&state, source) || hand_on(&state, target, 0)),
        world.conflict && !(person && regardless),
    ]);
    expect_events(&state, &after, who, expected, if world.adopt { Some(target) } else { None });
    let taken = expected.is_none();
    assert!(after.record.ended == if taken { Some((source, End::TakenInto(target))) } else { None });
    assert!(open(&after.state, source) == (open(&state, source) && !taken));
    assert!(after.state.front == if taken && state.front == source { target } else { state.front });
    assert!(after.state.rights == state.rights && after.record.started.is_none());
}

/// The screen, the hand and the values under it are the person's. Turning the screen and lifting the hand record what the
/// hand did, and nothing else of the state changes.
fn a_gesture(state: State<K, V>, who: Who, ask: Ask<K, V>, front: View, records: bool, down: bool) -> Answer<K> {
    let after = step(&state, who, ask, FRESH, &World::any(), &address_of);
    let (person, place) = (who.actor == Actor::PERSON, any_view());
    let landed = nothing_moves_unsaid(&state, &after, place);
    assert!(landed == (person && records && drafted_in(&state, place)) as usize);
    assert!(after.state.front == if person { front } else { state.front });
    assert!(after.state.draft.is_some() == if person { down } else { state.draft.is_some() });
    assert!(person || (after.state.draft == state.draft && after.record.events.is_empty()));
    assert!(after.state.rights == state.rights && after.record.ended.is_none() && after.record.started.is_none());
    after.answer
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn the_person_turns_the_screen() {
    let view = any_view();
    a_gesture(any_state(), any_who(), Ask::Show { view }, view, true, false);
}

/// What the hand asks is answered by the first reason against it. In a view whose work has ended that is always "closed",
/// so the app can drop the touch and turn the screen (`LandsWhereAsked`, L26).
fn expect_hand(state: &State<K, V>, who: Who, view: View, formed: bool, answer: &Answer<K>) {
    let ended = !open(state, view);
    let expected = first([!formed && !ended, who.actor != Actor::PERSON, ended, false, false]);
    assert!(reason(answer) == expected && (expected.is_some() || *answer == Answer::Done));
}

/// The hand lifts from the view that it named. A lift that names another view than the hand is on leaves it down.
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn the_person_lifts_the_hand() {
    let (state, who, view) = (any_state(), any_who(), any_view());
    let (front, elsewhere) = (state.front, state.draft.is_some() && !hand_in(&state, view));
    let records = hand_in(&state, view);
    let answer = a_gesture(state.clone(), who, Ask::Lift { view }, front, records, elsewhere);
    expect_hand(&state, who, view, !elsewhere, &answer);
}

/// A hand comes down in the view that the screen showed when it touched, only where the work goes on, and one at a time.
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn a_hand_comes_down_where_the_work_goes_on() {
    let (state, who, view) = (any_state(), any_who(), any_view());
    let formed = state.draft.is_none() && view == state.front;
    let (front, down) = (state.front, state.draft.is_some() || (formed && open(&state, view)));
    let mut registers = List::new();
    registers.push(crate::any_below(2) as K);
    let answer = a_gesture(state.clone(), who, Ask::Hold { view, registers }, front, false, down);
    expect_hand(&state, who, view, formed, &answer);
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::scene::apply, super::world::apply)]
fn a_moving_hand_records_nothing() {
    let (state, who, view, register) = (any_state(), any_who(), any_view(), crate::any_below(2) as K);
    let (front, down) = (state.front, state.draft.is_some());
    let ask = Ask::Move { view, register, value: kani::any() };
    let answer = a_gesture(state.clone(), who, ask, front, false, down);
    expect_hand(&state, who, view, hand_on(&state, view, register), &answer);
}

/// Whatever starts and stops agents changes the table and nothing else.
fn a_line(ask: Ask<K, V>, rights: impl Fn(&Rights) -> Rights) {
    let state = any_state();
    let after = step(&state, any_who(), ask, FRESH, &World::any(), &address_of);
    assert!(after.record.is_empty() && after.state.rights == rights(&state.rights));
    let view = any_view();
    assert!(nothing_moves_unsaid(&state, &after, view) == 0);
    assert!(after.state.front == state.front && after.state.draft == state.draft);
}

#[kani::proof]
#[kani::unwind(6)]
fn a_right_changes_the_table_alone() {
    let row = Row { actor: AGENT, right: any_right(), view: Some(any_view()), gives: kani::any() };
    a_line(Ask::Allow(row), |rights| set_right(rights, row));
}

#[kani::proof]
#[kani::unwind(6)]
fn an_end_changes_the_table_alone() {
    a_line(Ask::End(AGENT), |rights| end_actor(rights, AGENT));
}
