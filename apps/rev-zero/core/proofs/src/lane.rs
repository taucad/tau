//! Proofs for who has the modelling kernel. Each starts from any lane that fits (`lane_fits`) and takes one step, and
//! fitting is proved to hold when the app starts and after every step. So each property holds in every lane there can be.
//!
//! They have the names of the properties of `specs/lane/KernelLane.tla`, which checks what the steps add up to.

use crate::protocol::lane::*;

fn any_job() -> Job {
    Job { key: kani::any(), budget: kani::any(), ran: kani::any(), wanted: kani::any(), ways: kani::any() }
}

fn any_lane() -> Lane {
    let (mut waits, mut queue) = ([None; HOLDERS], [None; HOLDERS]);
    let mut place = 0;
    while place < HOLDERS {
        if kani::any() {
            waits[place] = Some(Wait { key: kani::any(), allows: kani::any(), within: kani::any(), age: kani::any() });
        }
        if kani::any() {
            queue[place] = Some(any_job());
        }
        place += 1;
    }
    let lane = match kani::any::<u8>() {
        0 => InLane::Free,
        1 => InLane::Running(any_job()),
        _ => InLane::Stopping { job: any_job(), why: any_why(), since: kani::any() },
    };
    Lane { waits, queue, lane, run: kani::any(), left: kani::any(), gone: kani::any() }
}

fn any_why() -> Why {
    match kani::any::<u8>() {
        0 => Why::Nobody,
        1 => Why::Budget,
        _ => Why::Person,
    }
}

fn fitting_lane() -> Lane {
    let lane = any_lane();
    kani::assume(lane_fits(&lane));
    lane
}

fn any_holder() -> usize {
    let holder = usize::from(kani::any::<u8>());
    kani::assume(holder < HOLDERS);
    holder
}

fn any_ask() -> LaneEvent {
    LaneEvent::Ask { holder: any_holder(), key: kani::any(), allows: kani::any(), within: kani::any(), remembered: kani::any() }
}

fn any_event() -> LaneEvent {
    match kani::any::<u8>() {
        0 => any_ask(),
        1 => LaneEvent::Tick { passed: kani::any() },
        2 => LaneEvent::Ended { run: kani::any() },
        3 => LaneEvent::Heeded { run: kani::any() },
        _ => LaneEvent::Dropped { holder: kani::any() },
    }
}

/// The job in the lane, also while it is to stop.
fn in_lane(lane: &Lane) -> Option<Job> {
    match lane.lane {
        InLane::Free => None,
        InLane::Running(job) | InLane::Stopping { job, .. } => Some(job),
    }
}

/// What holds of every step, for any one holder and any one place of the queue.
fn every_step(lane: &Lane, event: LaneEvent, next: &Lane, did: &Did) {
    assert!(lane_fits(next), "the lane still fits");
    let holder = any_holder();
    let (was, is) = (lane.waits[holder], next.waits[holder]);
    let own = matches!(event, LaneEvent::Ask { holder: by, .. } | LaneEvent::Dropped { holder: by } if by == holder);

    // AnsweredInTime, EveryWaitHasAJob. The second is part of fitting.
    if let Some(was) = was {
        if !own {
            match is {
                None => assert!(did.told[holder].is_some(), "whoever waits no longer was told why"),
                Some(is) => {
                    let passed = if let LaneEvent::Tick { passed } = event { passed } else { 0 };
                    assert!(is.age == was.age.saturating_add(passed) && is.age < is.within, "nobody waits longer than they said");
                    assert!(is == Wait { age: is.age, ..was } && did.told[holder].is_none(), "whoever was not told waits for the same");
                }
            }
        }
    }
    // OneInKernel, GivenBack.
    if did.start.is_some() {
        let back = match event {
            LaneEvent::Ended { run } | LaneEvent::Heeded { run } => run == lane.run,
            _ => did.leave,
        };
        assert!(lane.lane == InLane::Free || back, "no job begins while the last is in the kernel, unless its thread was left behind");
        assert!(did.start.map(|(run, _)| run) == Some(next.run) && next.run != lane.run, "a job begins under a name of its own");
        assert!(did.stop.is_none(), "what begins is not told to stop at once");
    }
    if did.leave {
        assert!(matches!(lane.lane, InLane::Stopping { .. }) && matches!(event, LaneEvent::Tick { .. }), "a thread is left behind only when it was told to stop before");
    }
    // PersonFirst, PersonNeverBehind, WayOnce.
    let place = any_holder();
    let waits_for_person = next.queue[place].is_some_and(|job| job.wanted & 1 != 0);
    if let Some(job) = in_lane(next) {
        let is_persons = job.wanted & 1 != 0;
        assert!(did.start.is_none() || is_persons || !waits_for_person, "no other work begins while the person's waits");
        let runs = matches!(next.lane, InLane::Running(_));
        assert!(!runs || is_persons || job.ways >= MAXIMUM_WAYS || !waits_for_person, "the person's work waits for no other that can still make way");
        assert!(did.stop != Some(Why::Person) || job.ways < MAXIMUM_WAYS, "a job makes way for the person only so often");
        assert!(did.stop != Some(Why::Budget) || job.ran >= job.budget, "no job is stopped before its time for having taken too long");
        assert!(did.stop != Some(Why::Nobody) || job.wanted == 0, "no job is stopped that somebody wants");
    }
    // NotRunAgain: what is written down is so, and nothing of the kind waits to be begun with no more time.
    if let Some((key, ran)) = did.remember {
        let before = in_lane(lane).unwrap();
        let passed = if let LaneEvent::Tick { passed } = event { passed } else { 0 };
        assert!(before.key == key && ran == before.ran.saturating_add(passed), "what is written down is how long the work really ran");
    }
    if did.leave || (matches!(event, LaneEvent::Heeded { .. }) && did.remember.is_some()) {
        let (key, ran) = did.remember.unwrap();
        let spent = |job: Option<Job>| job.is_some_and(|job| job.key == key && job.budget <= ran);
        assert!(!spent(next.queue[place]) && !spent(in_lane(next)), "what ran for so long is not run again with no more time");
        assert!(!is.is_some_and(|wait| wait.key == key && wait.allows <= ran), "and nobody waits for that");
    }
    if did.stop == Some(Why::Budget) {
        assert!(did.remember.is_some(), "that a job took too long is written down before it is told to stop");
    }
    if lane.gone {
        assert!(next.gone && did.start.is_none(), "without a kernel nothing begins");
    }
}

fn step(event: LaneEvent) -> (Lane, Lane, Did) {
    let lane = fitting_lane();
    let mut next = lane;
    let did = lane_step(&mut next, event);
    every_step(&lane, event, &next, &did);
    (lane, next, did)
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn a_new_lane_fits() {
    assert!(lane_fits(&lane_initial()), "the lane fits when the app starts");
}

/// Also for a lane that no app can have: a step returns, without an overflow or a place outside the lists.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn the_lane_never_fails() {
    let mut lane = any_lane();
    let _ = lane_fits(&lane);
    let _ = lane_step(&mut lane, any_event());
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn an_ask() {
    let event = any_ask();
    let (lane, next, did) = step(event);
    let LaneEvent::Ask { holder, key, allows, remembered, .. } = event else { unreachable!() };
    let is_refused = lane.gone || remembered >= allows;
    assert!(did.told[holder].is_some() == is_refused, "an ask is refused at once, or waits");
    if is_refused {
        // TriedAgain.
        let ran = if lane.gone { 0 } else { remembered };
        let why = if lane.gone { Unfinished::Gone } else { Unfinished::Remembered };
        assert!(did.told[holder] == Some(Told::Unfinished { why, ran }), "only what was tried for so long is refused");
    } else {
        assert!(next.waits[holder].is_some_and(|wait| wait.key == key), "whoever asks waits for what they asked for");
    }
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn a_tick_of_the_lane() {
    let _ = step(LaneEvent::Tick { passed: kani::any() });
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn an_end() {
    let run = kani::any();
    let (lane, next, did) = step(LaneEvent::Ended { run });
    let holder = any_holder();
    match in_lane(&lane).filter(|_| run == lane.run) {
        Some(job) => {
            let waited = lane.waits[holder].is_some_and(|wait| wait.key == job.key);
            assert!(did.told[holder] == waited.then_some(Told::Done), "the end of a job answers everybody who waits for it, and nobody else");
        }
        None => assert!(did.told[holder].is_none() && (next == lane), "what the kernel says too late changes nothing"),
    }
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn a_stop_is_heeded() {
    step(LaneEvent::Heeded { run: kani::any() });
}

/// Without what `step` asserts, which `a_stop_is_heeded` has: both in one took more than 40 minutes.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn a_job_that_made_way_begins_again() {
    let mut lane = fitting_lane();
    let run = lane.run;
    if let InLane::Stopping { job, why: Why::Person, .. } = lane.lane {
        lane_step(&mut lane, LaneEvent::Heeded { run });
        if job.wanted != 0 && job.ran < job.budget {
            let again = Some(Job { ran: 0, ways: job.ways.saturating_add(1), ..job });
            assert!(lane.queue[0] == again || in_lane(&lane) == again, "a job that made way is first in the queue or begins, and it is counted");
        }
    }
}

/// SharedSurvives, NobodyNothing.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(10)]
fn a_holder_leaves() {
    let holder = any_holder();
    let (lane, next, did) = step(LaneEvent::Dropped { holder });
    assert!(next.waits[holder].is_none() && in_lane(&next).is_none_or(|job| job.wanted >> holder & 1 == 0), "whoever leaves wants nothing");
    let other = any_holder();
    if other != holder {
        assert!(next.waits[other] == lane.waits[other], "the others wait as before");
        if let InLane::Running(job) = lane.lane {
            if job.wanted >> other & 1 == 1 {
                assert!(in_lane(&next).is_some_and(|now| now.key == job.key) && did.stop != Some(Why::Nobody), "a job that somebody else wants is not ended");
            }
        }
    }
}
