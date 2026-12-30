use crate::protocol::*;

fn any_reading() -> ReadingState {
    ReadingState { epoch: kani::any(), reading: kani::any(), shown: kani::any() }
}

fn any_reading_event() -> ReadingEvent {
    match kani::any::<u8>() % 4 {
        0 => ReadingEvent::Asked,
        1 => ReadingEvent::Arrived { epoch: kani::any(), is_last: kani::any() },
        2 => ReadingEvent::Failed { epoch: kani::any() },
        _ => ReadingEvent::Cleared,
    }
}

/// Only a page of the reading in progress reaches the screen.
#[kani::proof]
fn only_the_present_reading_is_shown() {
    let state = any_reading();
    let event = any_reading_event();
    let step = reading_step(state, event);
    if matches!(step.effect, ReadingEffect::Replace | ReadingEffect::Add) {
        assert!(state.reading);
        assert!(matches!(event, ReadingEvent::Arrived { epoch, .. } if epoch == state.epoch));
    }
}

/// Asking again makes every page that is still on its way a stranger, and the first new one replaces the old list.
#[kani::proof]
fn asking_again_starts_over() {
    let state = any_reading();
    let step = reading_step(state, ReadingEvent::Asked);
    assert!(step.effect == ReadingEffect::Fetch { epoch: step.next.epoch } && step.next.epoch != state.epoch);

    let is_last = kani::any();
    let late = reading_step(step.next, ReadingEvent::Arrived { epoch: state.epoch, is_last });
    assert!(late.next == step.next && late.effect == ReadingEffect::None);

    let first = reading_step(step.next, ReadingEvent::Arrived { epoch: step.next.epoch, is_last });
    assert!(first.effect == ReadingEffect::Replace && first.next.reading != is_last);
    if !is_last {
        let second = reading_step(first.next, ReadingEvent::Arrived { epoch: first.next.epoch, is_last: kani::any() });
        assert!(second.effect == ReadingEffect::Add);
    }
}

/// After signing out nothing that was still on its way appears or is reported, until somebody asks again.
#[kani::proof]
fn nothing_appears_after_signing_out() {
    let out = reading_step(any_reading(), ReadingEvent::Cleared);
    assert!(out.effect == ReadingEffect::Forget && !out.next.reading);
    let event = any_reading_event();
    kani::assume(event != ReadingEvent::Asked && event != ReadingEvent::Cleared);
    let step = reading_step(out.next, event);
    assert!(step.next == out.next && step.effect == ReadingEffect::None);
}

/// A connection is completed only by an answer to this attempt that carries the proof.
#[kani::proof]
fn only_our_own_answer_connects() {
    let (is_ours, has_proof, has_error) = (kani::any(), kani::any(), kani::any());
    let answer = connect_answer(is_ours, has_proof, has_error);
    assert!((answer == ConnectAnswer::Complete) == (is_ours && has_proof && !has_error));
    assert!((answer == ConnectAnswer::Foreign) == !is_ours);
}

/// A change is offered exactly where GitHub would take it, and nothing where it would not even show the files.
#[kani::proof]
fn a_change_is_offered_only_where_github_takes_it() {
    let access = match kani::any::<u8>() % 3 {
        0 => RepositoryAccess::Unknown,
        1 => RepositoryAccess::Read,
        _ => RepositoryAccess::Write,
    };
    let (is_archived, is_disabled) = (kani::any(), kani::any());
    let offer = repository_offer(access, is_archived, is_disabled);
    assert!((offer == RepositoryOffer::Change) == (access == RepositoryAccess::Write && !is_archived && !is_disabled));
    assert!((offer == RepositoryOffer::Nothing) == (access == RepositoryAccess::Unknown || is_disabled));
}

/// Only a whole answer is read, and one of unknown size never fills the memory.
#[kani::proof]
fn only_a_whole_answer_is_read() {
    let (status, size): (Option<i64>, Option<i64>) = kani::any();
    assert!((github_answer(status) == GitHubAnswer::Whole) == (status == Some(200)));
    assert!(packed_version_fits(size) == matches!(size, Some(0..=67_108_864)));
}
