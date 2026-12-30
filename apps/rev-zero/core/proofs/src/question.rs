use crate::protocol::*;

fn any_holder() -> QuestionHolder {
    if kani::any() { QuestionHolder::Person } else { QuestionHolder::Agent { id: kani::any() } }
}

fn any_kind() -> QuestionKind {
    match kani::any::<u8>() % 4 {
        0 => QuestionKind::Preference,
        1 => QuestionKind::Permission,
        2 => QuestionKind::Fact,
        _ => QuestionKind::Approach,
    }
}

fn any_question() -> QuestionState {
    let phase = match kani::any::<u8>() % 5 {
        0 => QuestionPhase::Open,
        1 => QuestionPhase::ByPerson,
        2 => QuestionPhase::ForPerson { id: kani::any() },
        3 => QuestionPhase::ByAgent { id: kani::any() },
        _ => QuestionPhase::Withdrawn,
    };
    QuestionState { asker: kani::any(), kind: any_kind(), phase, holder: any_holder(), handed: kani::any(), passes: kani::any() }
}

fn any_question_event() -> QuestionEvent {
    match kani::any::<u8>() % 5 {
        0 => QuestionEvent::Passed { by: any_holder(), to: any_holder() },
        1 => QuestionEvent::Rested { id: kani::any() },
        2 => QuestionEvent::PersonAnswered,
        3 => QuestionEvent::AgentAnswered { id: kani::any(), quotes: kani::any() },
        _ => QuestionEvent::Dropped,
    }
}

/// An agent has it only when it may decide it, and never the one that asks. The same holds for whoever decided it.
fn question_holds(s: &QuestionState) -> bool {
    let is_free = !is_for_person(s.kind) || s.handed;
    let holder = match s.holder {
        QuestionHolder::Person => true,
        QuestionHolder::Agent { id } => is_free && id != s.asker,
    };
    let phase = match s.phase {
        QuestionPhase::ByAgent { id } => is_free && id != s.asker,
        QuestionPhase::ForPerson { id } => id != s.asker,
        _ => true,
    };
    holder && phase
}

#[kani::proof]
fn a_question_starts_open_and_its_invariant_is_inductive() {
    let first = question_asked(kani::any(), any_kind(), kani::any());
    assert!(question_holds(&first) && first.phase == QuestionPhase::Open && !first.handed);
    let state = any_question();
    kani::assume(question_holds(&state));
    assert!(question_holds(&question_step(state, any_question_event()).next));
}

/// What only the person can decide is before them from the start. It leaves them by their own hand alone, and an agent
/// settles it only with the person's words or once they gave it away.
#[kani::proof]
fn no_agent_decides_for_the_person() {
    let kind = any_kind();
    kani::assume(is_for_person(kind));
    assert!(question_asked(kani::any(), kind, kani::any()).holder == QuestionHolder::Person);
    let state = any_question();
    kani::assume(question_holds(&state) && is_for_person(state.kind) && !state.handed);
    let event = any_question_event();
    let next = question_step(state, event).next;
    if let QuestionHolder::Agent { .. } = next.holder {
        assert!(matches!(event, QuestionEvent::Passed { by: QuestionHolder::Person, .. }));
    }
    if next.phase != state.phase {
        match next.phase {
            QuestionPhase::ByAgent { .. } => unreachable!(),
            QuestionPhase::ForPerson { id } => assert!(event == QuestionEvent::AgentAnswered { id, quotes: true }),
            _ => {}
        }
    }
}

/// Whoever has it, the person's answer is taken, and also after an agent's.
#[kani::proof]
fn the_answer_of_the_person_always_counts() {
    let state = any_question();
    kani::assume(state.phase != QuestionPhase::Withdrawn);
    let step = question_step(state, QuestionEvent::PersonAnswered);
    assert!(step.next.phase == QuestionPhase::ByPerson);
    let expected = if state.phase == QuestionPhase::Open { QuestionEffect::Deliver } else { QuestionEffect::Correct };
    assert!(step.effect == expected);
}

/// How many steps of agents alone an open question is from the person, at most.
fn way(s: &QuestionState) -> u16 {
    if s.holder == QuestionHolder::Person { 0 } else { 1 + u16::from(s.passes) }
}

/// Every agent that gives it up brings it nearer to the person, so agents cannot send it round for ever.
#[kani::proof]
fn an_open_question_reaches_the_person() {
    let state = any_question();
    kani::assume(question_holds(&state) && state.phase == QuestionPhase::Open);
    let event = any_question_event();
    let is_person = matches!(event, QuestionEvent::Passed { by: QuestionHolder::Person, .. });
    let next = question_step(state, event).next;
    if !is_person && next.phase == QuestionPhase::Open {
        assert!(next == state || way(&next) < way(&state));
    }
    if let QuestionHolder::Agent { id } = state.holder {
        let rested = question_step(state, QuestionEvent::Rested { id });
        assert!(rested.next.holder == QuestionHolder::Person && rested.effect == QuestionEffect::Show);
        let to = QuestionHolder::Person;
        assert!(question_step(state, QuestionEvent::Passed { by: state.holder, to }).next.holder == to);
    }
}

/// The one that asked gets an answer exactly when the question is settled with one. After that only the person changes
/// anything, and nothing at all once it was withdrawn.
#[kani::proof]
fn a_question_is_answered_once() {
    let state = any_question();
    let event = any_question_event();
    let step = question_step(state, event);
    let was_open = state.phase == QuestionPhase::Open;
    let is_answered = !matches!(step.next.phase, QuestionPhase::Open | QuestionPhase::Withdrawn);
    assert!((step.effect == QuestionEffect::Deliver) == (was_open && is_answered));
    if !was_open && event != QuestionEvent::PersonAnswered {
        assert!(step.next == state && matches!(step.effect, QuestionEffect::None | QuestionEffect::Refuse));
    }
    if state.phase == QuestionPhase::Withdrawn {
        assert!(step.next == state);
    }
}

/// Whoever is shown it is new to it, and what is refused leaves everything as it was. Who asked and what kind it is stays.
#[kani::proof]
fn it_is_shown_to_whoever_has_it_now() {
    let state = any_question();
    kani::assume(question_holds(&state));
    let step = question_step(state, any_question_event());
    if step.effect == QuestionEffect::Show {
        assert!(step.next.phase == QuestionPhase::Open);
    } else {
        assert!(step.next.holder == state.holder);
    }
    if step.effect == QuestionEffect::Refuse {
        assert!(step.next == state);
    }
    assert!(step.next.asker == state.asker && step.next.kind == state.kind);
}

/// What is put to somebody has words, and no choices or two to four that differ, of which one at most is advised.
#[kani::proof]
fn only_a_whole_question_is_put() {
    let (has_words, given, read, differ, advised): (bool, usize, usize, bool, usize) = kani::any();
    let is_whole = has_words && given == read && differ && (given == 0 || (2..=4).contains(&given)) && advised <= 1;
    assert!(asked_flaw(has_words, given, read, differ, advised).is_none() == is_whole);
}

/// The advised choice comes first, none is lost, none takes another's place, and the others keep their order.
#[kani::proof]
fn the_advised_choice_comes_first() {
    let (one, other, count): (usize, usize, usize) = kani::any();
    let advised: Option<usize> = kani::any();
    kani::assume(count <= 4 && one < other && other < count && advised.is_none_or(|advised| advised < count));
    let (first, second) = (choice_place(one, advised), choice_place(other, advised));
    assert!(first < count && second < count && first != second);
    assert!(advised != Some(one) || first == 0);
    assert!(advised != Some(other) || second == 0);
    assert!(advised == Some(other) || first < second);
}

/// A question whose kind cannot be read is before the person, whoever started the one that asks. One that can be read
/// keeps its kind.
#[kani::proof]
fn an_unknown_kind_goes_to_the_person() {
    assert!(question_asked(kani::any(), kind_meant(None), kani::any()).holder == QuestionHolder::Person);
    let kind = any_kind();
    assert!(kind_meant(Some(kind)) == kind);
}

/// An agent never answers for the person with words that they did not write, nor with a single letter.
#[kani::proof]
fn no_quote_without_their_words() {
    let (letters, is_there): (usize, bool) = kani::any();
    let mut state = any_question();
    kani::assume(question_holds(&state));
    (state.phase, state.handed) = (QuestionPhase::Open, false);
    kani::assume(is_for_person(state.kind) && question_holds(&state));
    let answer = QuestionEvent::AgentAnswered { id: kani::any(), quotes: is_quote(letters, is_there) };
    let is_settled = question_step(state, answer).next.phase != QuestionPhase::Open;
    assert!(!is_settled || (is_there && letters > 1));
}

/// A choice without a title is never shown, and neither is one that does not fit.
#[kani::proof]
fn every_choice_has_a_title() {
    let characters: usize = kani::any();
    assert!(title_fits(characters) == (1..=60).contains(&characters));
}
