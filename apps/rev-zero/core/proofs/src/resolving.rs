//! The switch between open and resolved, the one number of a thread, and the links from a thread to the one that took
//! over. The links are proved by induction for four threads with any numbers, however they point at each other; each more
//! repeats the step.

use crate::protocol::*;

const ALL: usize = 4;

fn any_shelf() -> [Shelved; ALL] {
    kani::any()
}

/// The numbers of the four threads, which differ, and a fifth that no thread has: a file may name anything.
fn numbered(shelf: &[Shelved; ALL]) {
    for one in 0..ALL {
        for other in 0..one {
            kani::assume(shelf[one].number == 0 || shelf[one].number != shelf[other].number);
        }
    }
}

/// Without the person's word an agent never resolves what the person has not seen, what rests on a question, what they
/// interrupted, or what is at work with their words. Time never does either. The person resolves those, with their hand
/// or by telling the agent to, and they always can. Work under way with none of that in the way is resolved at once.
#[kani::proof]
fn an_unseen_result_is_never_resolved_for_the_person() {
    let (by, of): (Resolver, Resolving) = kani::any();
    let meets = resolve_meets(by, of);
    let needs = of.asks || of.standing == (Stands::Open { status: Status::NeedsYou });
    let persons = matches!(by, Resolver::Person | Resolver::Agent { asked: true });
    if let ResolveMeets::Resolves { ends_work, drops_questions } = meets {
        if !persons {
            assert!(!of.has_news && !needs);
            assert!(by == Resolver::Time || (of.is_thread && !of.is_answering && !of.is_halted));
            // Time ends no work.
            assert!(by != Resolver::Time || (!ends_work && !of.works && of.unused >= UNUSED_SECONDS));
        }
        // Whatever ran is ended with it, so nothing resolved runs, and no question is left behind.
        assert!(ends_work == of.works || by == Resolver::Time);
        assert!(drops_questions || by == Resolver::Time);
    }
    // The person is never refused, and a second resolve changes nothing.
    assert!(by != Resolver::Person || !matches!(meets, ResolveMeets::Stays { .. }));
    assert!((meets == ResolveMeets::Already) == (of.standing == Stands::Resolved));
    // Their word through an agent is their own resolve of a thread: unseen news is no obstacle, and nothing else is.
    if by == (Resolver::Agent { asked: true }) && of.is_thread && of.standing != Stands::Resolved {
        assert!(meets == ResolveMeets::Resolves { ends_work: of.works, drops_questions: true });
    }
    // The reasons, in the order in which they are said.
    if by == (Resolver::Agent { asked: false }) && of.standing != Stands::Resolved {
        let expected = if !of.is_thread {
            ResolveMeets::Stays { why: Unresolved::NotAThread }
        } else if needs {
            ResolveMeets::Stays { why: Unresolved::Asks }
        } else if of.has_news {
            ResolveMeets::Stays { why: Unresolved::Unseen }
        } else if of.is_halted {
            ResolveMeets::Stays { why: Unresolved::Halted }
        } else if of.is_answering {
            ResolveMeets::Stays { why: Unresolved::Answering }
        } else {
            ResolveMeets::Resolves { ends_work: of.works, drops_questions: true }
        };
        assert!(meets == expected);
        // A thread in the middle of its work, with nothing of the person's in it and nothing unseen, goes at once.
        kani::cover!(matches!(meets, ResolveMeets::Resolves { ends_work: true, .. }));
    }
}

/// What the person has not seen is settled by how turns end, not by words on the way: every end of a turn out of their
/// sight is news, also a quiet one, and so are a question, a failure and a change that landed. Words in the middle of a
/// turn make none. Opening the thread or writing in it is having seen it.
#[kani::proof]
fn news_is_what_ended_out_of_sight() {
    let (had, event, is_in_front): (bool, NewsEvent, bool) = kani::any();
    let news = news_after(had, event, is_in_front);
    let ends = matches!(event, NewsEvent::TurnEnded | NewsEvent::Asked | NewsEvent::Failed | NewsEvent::Landed);
    assert!(!ends || news == !is_in_front);
    assert!(!matches!(event, NewsEvent::Opened | NewsEvent::Written) || !news);
    // Words on the way never make news, and they are seen if the thread is in front.
    assert!(event != NewsEvent::Spoke || (news == (had && !is_in_front)));
    assert!(!news || !is_in_front);
    // So a thread that is started and works on has nothing unseen, and an agent's resolve is not refused for that.
    assert!(!news_after(false, NewsEvent::Spoke, is_in_front));
}

/// A resolved thread has no seat and runs nothing, whatever it was doing, and it comes back as it was but for a question
/// that went with it.
#[kani::proof]
fn a_resolved_thread_runs_nothing() {
    let (place, is_thread, asks, still): (Place, bool, Asks, Standstill) = kani::any();
    let kept = resolved_place(place);
    assert!(matches!(kept, Place::Aside { is_resolved: true, .. }) && !is_at_work(kept));
    // Its questions were dropped with it. Should the person have one all the same, it is shown and not hidden.
    assert!(session_stands(is_thread, kept, asks, still) == if asks == Asks::Person { Stands::Open { status: Status::NeedsYou } } else { Stands::Resolved });
    let back = reopened_place(kept);
    assert!(matches!(back, Place::Aside { is_resolved: false, .. }) && !is_at_work(back));
    if is_thread && asks == Asks::Nobody {
        // No question is asked a second time, and work that was cut off says so.
        let stands = session_stands(true, back, asks, still);
        assert!(stands != (Stands::Open { status: Status::NeedsYou }) && stands != (Stands::Open { status: Status::Working }));
        if is_at_work(place) {
            assert!(status_says(true, back, asks, still, kani::any(), kani::any()) == StatusSays::Interrupted);
        }
    }
}

/// A thread has one number for good. Seating it again, under whatever number the tree gives next, leaves its first
/// number, the first numbers of all others, and what every first number names. A number that an older app showed, the
/// one of the seat, still names its thread. No two threads ever answer to one number.
#[kani::proof]
#[kani::unwind(6)]
fn a_thread_keeps_its_number() {
    let before: [Numbered; ALL] = kani::any();
    kani::assume(numbers_fit(&before));
    let (place, id, number): (usize, u32, u32) = kani::any();
    kani::assume(place < ALL);
    // The tree gives a number that nobody had (`births` only grows), or none when the thread leaves its seat.
    kani::assume(id == 0 || before.iter().all(|one| one.first != id && one.now != id));
    let mut after = before;
    after[place] = reseated(before[place], id);
    assert!(numbers_fit(&after));
    assert!(after[place].first == before[place].first);
    // What a first number names is the same thread before and after.
    let named = thread_named(&after, number);
    if before.iter().any(|one| one.first == number) {
        assert!(named == thread_named(&before, number));
        assert!(named.is_some_and(|found| after[found].first == number));
    }
    // The new number of the seat names the thread too, for a call that an older conversation still makes.
    assert!(id == 0 || thread_named(&after, id) == Some(place));
    assert!(thread_named(&after, 0).is_none());
    // No number names two threads: whatever is found has it as its first number or sits under it.
    assert!(named.is_none_or(|found| after[found].first == number || after[found].now == number));
}

/// The links are sound at the start, when every thread is open.
#[kani::proof]
#[kani::unwind(6)]
fn links_are_sound_at_the_start() {
    let mut shelf = any_shelf();
    for one in &mut shelf {
        one.is_resolved = false;
        one.replaced_by = None;
    }
    assert!(shelf_fits(&shelf));
    assert!((0..ALL).all(|one| taken_over_by(&shelf, shelf[one].number).is_none()));
}

/// Every change keeps the links sound, whatever the event names: a thread that is not there, itself, or one that is
/// resolved. So a link never leads in a circle, to a thread that is gone, or to one that is not open. A thread that was
/// resolved first and is said to be replaced afterwards gets its link, and a change that does nothing says so.
#[kani::proof]
#[kani::unwind(6)]
fn links_stay_sound() {
    let before = any_shelf();
    numbered(&before);
    kani::assume(shelf_fits(&before));
    let event: ShelfEvent = kani::any();
    let mut after = before;
    let done = shelf_step(&mut after, event);
    assert!(shelf_fits(&after));
    assert!(done || after == before);
    if let ShelfEvent::Replace { number, by } = event {
        let (one, other) = ((0..ALL).find(|&at| number != 0 && before[at].number == number), (0..ALL).find(|&at| by != 0 && before[at].number == by));
        // Taken exactly when both are there, the other is open, and nobody was said to have taken over yet.
        let expected = match (one, other) {
            (Some(one), Some(other)) => one != other && !before[other].is_resolved && before[one].replaced_by.is_none(),
            _ => false,
        };
        assert!(done == expected);
        if done {
            assert!(taken_over_by(&after, number) == Some(by) && words_meet(&after, number) == WordsMeet::Offer { other: by });
        }
        // "Resolve, then say who goes on" is the same as saying it at once.
        kani::cover!(done && one.is_some_and(|one| before[one].is_resolved));
    }
    if let (true, ShelfEvent::Reopen { number }) = (done, event) {
        assert!(words_meet(&after, number) == WordsMeet::GoOn && taken_over_by(&after, number).is_none());
    }
}

/// Whatever a file says, mending leaves sound links, and changes nothing where they were sound.
#[kani::proof]
#[kani::unwind(6)]
fn links_from_any_file_are_mended() {
    let before = any_shelf();
    let mut after = before;
    shelf_mend(&mut after);
    assert!(shelf_fits(&after));
    for one in 0..ALL {
        assert!(after[one].number == before[one].number && after[one].is_resolved == before[one].is_resolved);
        assert!(after[one].replaced_by.is_none() || after[one].replaced_by == before[one].replaced_by);
    }
    if shelf_fits(&before) {
        assert!(after == before);
    }
}

/// Writing in a thread always leads to work going on: in the thread, in the thread after it is opened again, or by the
/// person's choice between it and the open thread that took over. No answer refuses, and "resume" is words like any.
#[kani::proof]
#[kani::unwind(6)]
fn writing_in_a_thread_always_goes_on() {
    let shelf = any_shelf();
    numbered(&shelf);
    kani::assume(shelf_fits(&shelf));
    let number: u32 = kani::any();
    let place = (0..ALL).find(|&at| number != 0 && shelf[at].number == number);
    match words_meet(&shelf, number) {
        WordsMeet::GoOn => assert!(place.is_none_or(|at| !shelf[at].is_resolved)),
        WordsMeet::Reopen => {
            assert!(place.is_some_and(|at| shelf[at].is_resolved));
            let mut after = shelf;
            assert!(shelf_step(&mut after, ShelfEvent::Reopen { number }) && words_meet(&after, number) == WordsMeet::GoOn);
        }
        WordsMeet::Offer { other } => {
            // The other is open, so words to it go on, and choosing this one opens it again.
            assert!(other != number && words_meet(&shelf, other) == WordsMeet::GoOn);
            assert!((0..ALL).any(|at| shelf[at].number == other && !shelf[at].is_resolved));
            let mut after = shelf;
            assert!(shelf_step(&mut after, ShelfEvent::Reopen { number }) && words_meet(&after, number) == WordsMeet::GoOn);
            assert!(shelf_fits(&after));
        }
    }
}
