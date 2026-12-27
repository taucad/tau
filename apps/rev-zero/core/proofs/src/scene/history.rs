use super::line::*;
use crate::protocol::scene::*;

fn any_register() -> usize {
    crate::any_below(REGISTERS)
}

/// The proofs' own ground: an event is found again under its name, with everything it has.
#[kani::proof]
#[kani::unwind(5)]
fn a_place_holds_one_thing() {
    let line = Line::any(N);
    let (event, register, change) = (crate::any_below(N), any_register(), crate::any_below(N));
    let again = place(name(event));
    assert!(again == event && line.change[again] == line.change[event]);
    assert!(line.writes[again][register] == line.writes[event][register]);
    assert!(line.reads[again][register] == line.reads[event][register]);
    assert!(line.marks[again][change] == line.marks[event][change]);
    assert!(line.step[again] == line.step[event] && line.request[again] == line.request[event]);
    let written = line.written(name(event), 0) == Some(register as K) || line.written(name(event), 1) == Some(register as K);
    assert!(written == line.writes[event][register].is_some());
    let behind = line.behind(name(event), 0) == Some(register as K) || line.behind(name(event), 1) == Some(register as K);
    assert!(behind == line.reads[event][register]);
}

/// An index may stand in for reading the line: both say the same.
#[kani::proof]
#[kani::unwind(5)]
fn the_line_itself_says_who_wrote_and_how_often_it_was_undone() {
    let line = Line::any(N);
    let (register, change) = (any_register() as K, crate::any_below(N));
    let at = version(line.count);
    assert!(find_writer(&line, at, &register) == line.writer(at, &register));
    if change < line.count {
        assert!(count_undone(&line, at, name(change)) == Past::undone(&line, at, name(change)));
    }
}

/// A register reads as what the newest change that counts gave it (H1, `winner`, `read`).
#[kani::proof]
#[kani::unwind(5)]
fn a_register_reads_as_its_newest_change_that_counts() {
    let line = Line::any(N);
    let register = any_register();
    let at = version(line.count);
    assert!(winner(&line, at, &(register as K)) == line.winner(line.count, register).map(name));
    assert!(read(&line, at, &(register as K)) == line.read(line.count, register));
}

/// Working one event in gives what working everything out from nothing gives (S1 to S4).
#[kani::proof]
#[kani::unwind(5)]
fn one_event_worked_in_is_the_same_as_all_of_them() {
    let line = Line::any(N);
    kani::assume(line.count > 0);
    let mut winners = line.winners(line.count - 1);
    apply(&line, &mut winners, name(line.count - 1));
    let register = any_register();
    assert!(winning(&winners, &(register as K)) == line.winner(line.count, register).map(name));
}

/// The registers touched since a version are those that an event after it writes, or that a change marked after it
/// writes. No register that reads differently is missed (H34). A version the line never had gives no answer.
#[kani::proof]
#[kani::unwind(5)]
fn what_was_touched_since_a_version_is_told() {
    let line = Line::any(N);
    let (base, register) = (crate::any_below(N + 1), any_register());
    let told = touched_since(&line, version(line.count), version(base));
    assert!(told.is_some() == (base <= line.count));
    if let Some(touched) = told {
        let named = touched.iter().any(|named| *named == register as K);
        assert!(named == (base..line.count).any(|event| line.touches(event, register)));
        assert!(named || line.read(line.count, register) == line.read(base, register));
    }
}

/// Undo names the changes that count of the newest step that has one, each with the next number, and never the change
/// that opened the project (H23, H24).
#[kani::proof]
#[kani::unwind(5)]
fn undo_takes_back_the_newest_step_that_counts() {
    let line = Line::any(N);
    let marks = undo_plan(&line, version(line.count));
    let newest = (1..line.count).rev().find(|&change| line.counts(line.count, change));
    let change = crate::any_below(N);
    let expected = newest.is_some_and(|newest| {
        change > 0 && line.counts(line.count, change) && line.step[change] == line.step[newest]
    });
    let named = marks.iter().find(|(named, _)| *named == name(change)).map(|(_, times)| *times);
    assert!(named == if expected { Some(line.undone(line.count, change) + 1) } else { None });
    assert!(marks.is_empty() == newest.is_none());
}

/// Redo names what the newest press that still hides something hides, when that press had seen every change that counts
/// now (H25, H41).
#[kani::proof]
#[kani::unwind(5)]
fn redo_brings_back_what_the_newest_press_hides() {
    let line = Line::any(N);
    let count = line.count;
    let marks = redo_plan(&line, version(count));
    let hides = |mark: usize, change: usize| {
        let times = line.marks[mark][change];
        times % 2 == 1 && times == line.undone(count, change)
    };
    let press = (0..count).rev().find(|&mark| {
        (0..mark).any(|change| hides(mark, change)) && (1..count).all(|change| !line.counts(count, change) || change < mark)
    });
    let change = crate::any_below(N);
    let expected = press.is_some_and(|mark| change < mark && hides(mark, change));
    let named = marks.iter().find(|(named, _)| *named == name(change)).map(|(_, times)| *times);
    assert!(named == if expected { Some(line.undone(count, change) + 1) } else { None });
}

/// Going back writes exactly the registers that read differently, with what they read as then, and keeps what those
/// values were worked out from (H15, H20, H36). It is told the registers touched since, which are all that can differ, as
/// the proof above has it.
#[kani::proof]
#[kani::unwind(5)]
fn going_back_gives_exactly_the_earlier_scene() {
    let line = Line::any(N);
    let to = crate::any_below(N + 1);
    kani::assume(to <= line.count);
    let mut touched = List::new();
    for register in 0..REGISTERS {
        if kani::any() {
            touched.push(register as K);
        } else {
            kani::assume(line.read(line.count, register) == line.read(to, register));
        }
    }
    let plan = restore_plan(&line, &line.winners(line.count), &touched, version(to));
    let register = any_register();
    let (now, then) = (line.read(line.count, register), line.read(to, register));
    let written = plan.writes.iter().find(|(written, _)| *written == register as K).map(|(_, value)| *value);
    assert!(written == if now != then { Some(then) } else { None });
    if let (true, Some(change)) = (now != then, line.winner(to, register)) {
        let behind = any_register();
        assert!(!line.reads[change][behind] || plan.reads.iter().any(|read| *read == behind as K));
    }
}

/// A change joins the step of the event it lands on when that is a change of its request, and starts one otherwise (H39).
#[kani::proof]
fn a_step_is_named_after_the_event_it_lands_on() {
    let origin = Origin { actor: Actor(kani::any()), request: Request(kani::any()), task: None, step: Step(kani::any()) };
    let newest = Head { follows: None, depth: 1, view: View::MAIN, origin, change: kani::any() };
    let (request, fresh) = (Request(kani::any()), Step(kani::any()));
    let joins = newest.change && request == origin.request;
    assert!(step_for(Some(newest), request, fresh) == if joins { origin.step } else { fresh });
    assert!(step_for(None, request, fresh) == fresh);
}
