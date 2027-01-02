//! Proofs of `../counter.rs` (LC-I7). Every number of 64 bits is covered, and a session of any length: each proof is one
//! step from any state. `Past` is one record that was sent and one that was taken at some time before, whichever they are.

use crate::counter::{Counter, END, Event, Say, Step, step};

#[derive(Clone, Copy, kani::Arbitrary)]
struct Past {
    sent: Option<u64>,
    taken: Option<u64>,
}

/// What was used lies behind the counter.
fn holds(state: &Counter, past: &Past) -> bool {
    past.sent.is_none_or(|number| number < state.send) && past.taken.is_none_or(|number| number < state.take)
}

/// One step of any kind, after any past: no number is used twice, and nothing but the next one is taken.
fn check(rule: impl Fn(Counter, Event) -> Step) {
    let state: Counter = kani::any();
    let past: Past = kani::any();
    kani::assume(holds(&state, &past));
    let event = kani::any();
    let Step { next, say } = rule(state, event);

    let mut now = past;
    if let Say::Number(number) = say {
        assert!(state.is_open && number != END);
        assert!(past.sent != Some(number));
        if kani::any() {
            now.sent = Some(number);
        }
    }
    if say == Say::Taken {
        let Event::Take(number) = event else {
            panic!("something was taken and nothing came")
        };
        assert!(state.is_open && number != END);
        assert!(past.taken != Some(number));
        assert!(number == state.take);
        if kani::any() {
            now.taken = Some(number);
        }
    }
    assert!(holds(&next, &now));
    assert!(next.send >= state.send && next.take >= state.take);

    // A wrong record ends the session, and so does the end of the numbers. What is over stays over.
    if let Event::Take(number) = event {
        assert!((say == Say::Taken) == (state.is_open && number == state.take && number != END));
        assert!(say == Say::Taken || (say == Say::Close && !next.is_open));
    }
    if state.send == END && event == Event::Send {
        assert!(!next.is_open);
    }
    assert!(state.is_open || (!next.is_open && say == Say::Close));

    kani::cover!(
        matches!(say, Say::Number(_)) && past.sent.is_some(),
        "a later record is sent"
    );
    kani::cover!(say == Say::Taken && past.taken.is_some(), "a later record is taken");
    kani::cover!(
        matches!(event, Event::Take(number) if number < state.take) && state.is_open,
        "an old record"
    );
    kani::cover!(
        matches!(event, Event::Take(number) if number > state.take) && state.is_open,
        "one was left out"
    );
    kani::cover!(
        state.send == END && state.is_open && event == Event::Send,
        "the numbers are used up"
    );
}

#[kani::proof]
fn a_session_starts_with_nothing_used() {
    assert!(Counter::START.is_open);
    assert!(holds(
        &Counter::START,
        &Past {
            sent: None,
            taken: None
        }
    ));
    kani::cover!(step(Counter::START, Event::Take(0)).say == Say::Taken);
}

#[kani::proof]
fn no_number_is_used_twice() {
    check(step);
}

/// Without the guard `Strict`, a repeated record counts again.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_any_number_is_taken() {
    check(|state, event| match event {
        Event::Take(number) if state.is_open && number != END => Step {
            next: Counter {
                take: state.take.max(number + 1),
                ..state
            },
            say: Say::Taken,
        },
        _ => step(state, event),
    });
}

/// Without the end, the counter begins again at 0.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_the_counter_wraps() {
    check(|state, event| match event {
        Event::Send if state.is_open => Step {
            next: Counter {
                send: state.send.wrapping_add(1),
                ..state
            },
            say: Say::Number(state.send),
        },
        _ => step(state, event),
    });
}

/// A wrong record is passed over, and the session goes on.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_a_wrong_record_is_passed_over() {
    check(|state, event| match event {
        Event::Take(number) if state.is_open && number != state.take => Step {
            next: state,
            say: Say::Nothing,
        },
        _ => step(state, event),
    });
}
