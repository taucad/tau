//! The switch between open and resolved, and the links from a thread to the one that took over. The links are proved by
//! induction for four threads, however they point at each other; each more repeats the step.

use crate::protocol::*;

const ALL: usize = 4;

fn any_kept() -> [Kept; ALL] {
    let kept: [Kept; ALL] = kani::any();
    for one in kept {
        if let Kept::Resolved { next: Some(next) } = one {
            // A place in the list, or one outside it: a file may say anything.
            kani::assume(next <= ALL);
        }
    }
    kept
}

fn a_place() -> usize {
    let place = kani::any();
    kani::assume(place < ALL);
    place
}

fn any_link_event() -> LinkEvent {
    let event: LinkEvent = kani::any();
    match event {
        LinkEvent::Resolve { one } | LinkEvent::Reopen { one } | LinkEvent::Forget { one } => kani::assume(one <= ALL),
        LinkEvent::Replace { one, by } => kani::assume(one <= ALL && by <= ALL),
    }
    event
}

/// An agent never resolves what the person has not seen, what asks them something, or what answers them. Time never
/// does either. Only the person resolves those, and they always can.
#[kani::proof]
fn an_unseen_result_is_never_resolved_for_the_person() {
    let (by, of): (Resolver, Resolving) = kani::any();
    let meets = resolve_meets(by, of);
    let needs = of.asks || of.standing == (Stands::Open { status: Status::NeedsYou });
    if let ResolveMeets::Resolves { ends_work, drops_question } = meets {
        if by != Resolver::Person {
            assert!(!of.has_news && !needs && !drops_question);
            assert!(by != Resolver::Agent || (of.is_thread && !of.is_answering));
            // Time ends no work.
            assert!(by != Resolver::Time || (!ends_work && !of.works && of.unused >= UNUSED_SECONDS));
        }
        // Whatever ran is ended with it, so nothing resolved runs.
        assert!(ends_work == of.works || by == Resolver::Time);
    }
    // The person is never refused, and a second resolve changes nothing.
    assert!(by != Resolver::Person || !matches!(meets, ResolveMeets::Stays { .. }));
    assert!((meets == ResolveMeets::Already) == (of.standing == Stands::Resolved));
    if by == Resolver::Agent && of.has_news && of.standing != Stands::Resolved {
        assert!(matches!(meets, ResolveMeets::Stays { .. }));
    }
}

/// What the person has seen is settled by what happened last: a turn that ends while they are elsewhere is news, and
/// opening the thread or writing in it is having seen it.
#[kani::proof]
fn news_is_what_ended_out_of_sight() {
    let (event, is_in_front): (NewsEvent, bool) = kani::any();
    let news = news_after(event, is_in_front);
    assert!(news == (event == NewsEvent::Said && !is_in_front));
}

/// A resolved thread has no seat and runs nothing, whatever it was doing, and it comes back as it was but for a question
/// that went with it.
#[kani::proof]
fn a_resolved_thread_runs_nothing() {
    let (place, is_thread, asks, still): (Place, bool, Asks, Standstill) = kani::any();
    let kept = resolved_place(place);
    assert!(matches!(kept, Place::Aside { is_resolved: true, .. }) && !is_at_work(kept));
    assert!(session_stands(is_thread, kept, asks, still) == Stands::Resolved);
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

/// The links are sound at the start, when every thread is open.
#[kani::proof]
#[kani::unwind(6)]
fn links_are_sound_at_the_start() {
    assert!(links_fit(&[Kept::Open; ALL]));
}

/// One step from any sound links gives sound links: every thread that points to another is still led to an open one.
/// So no chain of links ever closes to a circle, ends at a resolved thread or at one that is gone.
#[kani::proof]
#[kani::unwind(6)]
fn links_stay_sound() {
    let mut kept = any_kept();
    kani::assume(links_fit(&kept));
    let before = kept;
    let event = any_link_event();
    let changed = links_step(&mut kept, event);
    assert!(links_fit(&kept));
    assert!(changed || kept == before);
    let probe = a_place();
    match event {
        LinkEvent::Replace { one, by } if changed => {
            assert!(kept[one] == Kept::Resolved { next: Some(by) } && kept[by] == Kept::Open);
            assert!(taken_over_by(&kept, one) == Some(by));
        }
        LinkEvent::Reopen { one } if changed => assert!(kept[one] == Kept::Open && taken_over_by(&kept, one).is_none()),
        LinkEvent::Resolve { one } if changed => {
            assert!(kept[one] == Kept::Resolved { next: None });
            // Nothing is led to a thread that is resolved for good.
            assert!(taken_over_by(&kept, probe) != Some(one));
        }
        LinkEvent::Forget { one } if changed => assert!(kept[one] == Kept::Gone && taken_over_by(&kept, probe) != Some(one)),
        _ => {}
    }
    // A step never resolves or opens a thread that it does not name, and never brings back one that is gone.
    let named = match event {
        LinkEvent::Resolve { one } | LinkEvent::Reopen { one } | LinkEvent::Forget { one } | LinkEvent::Replace { one, .. } => one,
    };
    if probe != named {
        assert!((kept[probe] == Kept::Open) == (before[probe] == Kept::Open) && (kept[probe] == Kept::Gone) == (before[probe] == Kept::Gone));
    }
}

/// Where the links lead: always to an open thread other than the one asked about, and from a sound list of links every
/// link leads somewhere.
#[kani::proof]
#[kani::unwind(6)]
fn a_link_leads_to_an_open_thread() {
    let kept = any_kept();
    let one = a_place();
    if let Some(other) = taken_over_by(&kept, one) {
        assert!(other < ALL && other != one && kept[other] == Kept::Open);
        assert!(matches!(kept[one], Kept::Resolved { next: Some(_) }));
    }
}

/// Whatever a file says, mending the links makes them sound, takes away no link that led to an open thread, and neither
/// opens nor resolves anything.
#[kani::proof]
#[kani::unwind(6)]
fn links_from_any_file_are_mended() {
    let mut kept = any_kept();
    let before = kept;
    links_mend(&mut kept);
    assert!(links_fit(&kept));
    let probe = a_place();
    assert!((kept[probe] == Kept::Open) == (before[probe] == Kept::Open) && (kept[probe] == Kept::Gone) == (before[probe] == Kept::Gone));
    let led = taken_over_by(&before, probe);
    assert!(led.is_none() || (kept[probe] == before[probe] && taken_over_by(&kept, probe) == led));
    // Sound links are left as they are.
    assert!(!links_fit(&before) || kept == before);
}

/// Writing in a thread always goes on. There is no answer that refuses. An open thread takes the words, a resolved one is
/// opened again, and where another thread took over, the person is offered that one, which is open, or this one. Choosing
/// this one opens it, after which their words go on here.
#[kani::proof]
#[kani::unwind(6)]
fn writing_in_a_thread_always_goes_on() {
    let mut kept = any_kept();
    kani::assume(links_fit(&kept));
    let one = a_place();
    kani::assume(kept[one] != Kept::Gone);
    match words_meet(&kept, one) {
        WordsMeet::GoOn => assert!(kept[one] == Kept::Open),
        WordsMeet::Reopen => assert!(kept[one] == Kept::Resolved { next: None }),
        WordsMeet::Offer { other } => {
            assert!(other != one && kept[other] == Kept::Open && matches!(kept[one], Kept::Resolved { next: Some(_) }));
        }
    }
    // Either way, opening it leads to going on here.
    assert!(links_step(&mut kept, LinkEvent::Reopen { one }));
    assert!(words_meet(&kept, one) == WordsMeet::GoOn && links_fit(&kept));
}
