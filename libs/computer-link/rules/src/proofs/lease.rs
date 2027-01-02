//! Proofs of `../lease.rs`: LC-I31 to LC-I35 and LC-I40.
//!
//! One step from any state that is `valid`, with any event at any time, so the promises hold over runs of any length.
//! The only bound is room for 2 used keys. The keys are looked at one by one, each alone, so more places are more turns
//! of the same loop. Times, numbers and seconds are any.

use crate::ids::Time;
use crate::lease::{
    Act, Call, Cloud, Copying, Event, Grant, Guard, Hold, LATE, LEASE, LONGEST_TURN, Lease, Parts, Record, Spent, TAKEN,
};
use core::sync::atomic::Ordering::Relaxed;

const ROOM: usize = 2;
type State = Cloud<ROOM>;

fn any_state() -> State {
    Cloud {
        person: kani::any(),
        machine: kani::any(),
        record: kani::any(),
        sent: kani::any(),
        since: kani::any(),
        lease: kani::any(),
        cap: kani::any(),
        charged: kani::any(),
        clock: kani::any(),
        spent: kani::any(),
    }
}

fn any_valid() -> State {
    let state = any_state();
    kani::assume(state.valid());
    state
}

/// The time that the step goes by: the shell's, unless that is behind what was seen before.
fn time_of(before: &State, now: Time) -> Time {
    if now > before.clock { now } else { before.clock }
}

#[kani::proof]
#[kani::unwind(18)]
fn a_new_computer_is_valid() {
    let state = State::new(kani::any(), kani::any(), kani::any());
    assert!(state.valid() && state.owed().is_none() && !state.is_removed());
}

fn stays_valid() {
    let (after, act) = any_valid().step(kani::any(), kani::any());
    kani::cover!(act == Act::Waking, "a wake is accepted");
    kani::cover!(after.lease.is_some_and(|lease| lease.hold.is_some()), "a lease is held");
    assert!(after.valid());
}

/// The induction that the other proofs rest on.
#[kani::proof]
#[kani::unwind(18)]
fn a_step_keeps_a_computer_valid() {
    stays_valid();
}

/// Without `valid` there is no promise, but there is no panic either.
#[kani::proof]
#[kani::unwind(18)]
fn no_state_makes_a_step_panic() {
    let state = any_state();
    let (after, _) = state.step(kani::any(), kani::any());
    let _ = (
        after.valid(),
        after.owed(),
        after.is_late(kani::any()),
        after.may_copy(kani::any(), kani::any()),
    );
}

fn nothing_without_grant() {
    let before = any_valid();
    let (event, now): (Event, Time) = (kani::any(), kani::any());
    let (after, act) = before.step(event, now);
    let accepted = matches!(act, Act::Waking | Act::Give { .. } | Act::Push) || after.machine != before.machine;
    if accepted {
        let (Event::Wake(grant) | Event::Give(_, grant) | Event::Push(grant) | Event::Anew(grant)) = event else {
            panic!("accepted without a request");
        };
        kani::cover!(act == Act::Push, "a notification");
        assert!(grant.is_some_and(|grant| grant.person == before.person && time_of(&before, now) < grant.ends));
    }
}

/// LC-I31. A wake, a turn, a sign-in view, a notification and a new computer each need a grant for this person that has
/// not ended.
#[kani::proof]
#[kani::unwind(18)]
fn nothing_is_accepted_without_a_grant() {
    nothing_without_grant();
}

/// Whether this grant can wake nothing any more: its key is kept as used, or its end is past.
fn is_spent(state: &State, grant: Grant) -> bool {
    let kept = |place: Option<Spent>| place.is_some_and(|spent| spent.key == grant.key && spent.ends == grant.ends);
    grant.ends <= state.clock || kept(state.spent[0]) || kept(state.spent[1])
}

fn a_key_wakes_once() {
    let before = any_valid();
    let (grant, event): (Grant, Event) = (kani::any(), kani::any());
    // The API never puts one key in two grants, so a grant with this key is this grant.
    if let Event::Wake(Some(other)) = event {
        kani::assume(other.key != grant.key || other == grant);
    }
    let (after, act) = before.step(event, kani::any());
    let wakes = event == Event::Wake(Some(grant)) && act == Act::Waking;
    if wakes {
        kani::cover!(true, "the first wake with a key");
        assert!(!is_spent(&before, grant));
        assert!(is_spent(&after, grant));
    }
    if is_spent(&before, grant) {
        kani::cover!(after.spent != before.spent, "another wake takes a place");
        assert!(is_spent(&after, grant));
    }
}

/// LC-I31. A wake spends its key, no step brings a spent key back, and a spent key wakes nothing.
#[kani::proof]
#[kani::unwind(18)]
fn a_wake_key_works_once() {
    a_key_wakes_once();
}

fn lease_only_after_start() {
    let before = any_valid();
    let event = kani::any();
    let (after, _) = before.step(event, kani::any());
    if let Some(lease) = after.lease {
        match before.lease {
            Some(old) => assert!(lease.number == old.number),
            None => {
                kani::cover!(true, "a lease becomes live");
                assert!(before.owed() == Some((Call::Start, before.sent)));
                assert!(event == Event::Answered(before.sent) && lease.number == before.sent);
            }
        }
    }
}

/// LC-I32. A lease becomes live only by the answer to the newest start call. There is room for one lease, and a live one
/// is never replaced by another.
#[kani::proof]
#[kani::unwind(18)]
fn a_lease_is_live_only_after_an_answered_start() {
    lease_only_after_start();
}

fn no_stop_under_lease() {
    let (after, _) = any_valid().step(kani::any(), kani::any());
    kani::cover!(after.lease.is_some(), "a live lease");
    if let Some((Call::Stop | Call::DeleteMachine | Call::DeleteDisk, _)) = after.owed() {
        assert!(after.lease.is_none());
    }
}

/// LC-I32. No stop is asked for under a live lease, and no deletion.
#[kani::proof]
#[kani::unwind(18)]
fn no_stop_is_asked_under_a_lease() {
    no_stop_under_lease();
}

fn ended_lease_asks_for_stop() {
    let before = any_valid();
    let (after, act) = before.step(kani::any(), kani::any());
    if before.lease.is_some() && after.lease.is_none() {
        let (call, number) = after.owed().unwrap();
        kani::cover!(call == Call::Stop, "a stop");
        kani::cover!(call == Call::Start, "a new wake came first");
        assert!(number > before.sent);
        assert!(match call {
            Call::Stop | Call::DeleteMachine => true,
            Call::Start => act == Act::Waking,
            Call::DeleteDisk => false,
        });
    }
}

/// LC-I32. In the step that ends a lease we ask for a stop, unless a new wake or a removal asks for something newer.
#[kani::proof]
#[kani::unwind(18)]
fn an_ended_lease_asks_for_a_stop() {
    ended_lease_asks_for_stop();
}

/// LC-I32. A stop stays owed, with its number, until it is answered, a wake is accepted or the computer is removed. While
/// it is owed for too long, that is reported.
#[kani::proof]
#[kani::unwind(18)]
fn a_machine_that_does_not_stop_is_reported() {
    let before = any_valid();
    let (event, now): (Event, Time) = (kani::any(), kani::any());
    let (after, act) = before.step(event, now);
    if let Some((Call::Stop, number)) = before.owed()
        && event != Event::Answered(number)
        && act != Act::Waking
        && event != Event::Remove
    {
        assert!(after.owed() == before.owed() && after.since == before.since);
        let later: Time = kani::any();
        kani::cover!(after.is_late(later), "a late stop");
        assert!(after.is_late(later) == (later.0 >= before.since.0 && later.0 - before.since.0 >= LATE));
    }
}

/// LC-D24. The number of a call is higher than every one before it, and the answer to an older call changes nothing but
/// the time.
#[kani::proof]
#[kani::unwind(18)]
fn calls_are_numbered() {
    let before = any_valid();
    let (event, now): (Event, Time) = (kani::any(), kani::any());
    let (after, act) = before.step(event, now);
    if after.owed() != before.owed()
        && let Some((_, number)) = after.owed()
    {
        kani::cover!(
            before.owed().is_some(),
            "a newer call takes the place of one without an answer"
        );
        assert!(number > before.sent);
    }
    if let Event::Answered(number) = event
        && number != before.sent
    {
        assert!(act == Act::Nothing && after == before.step(Event::Tick, now).0);
    }
}

fn nothing_after_removal() {
    let before = any_valid();
    let event = kani::any();
    let (after, act) = before.step(event, kani::any());
    if event == Event::Remove {
        assert!(after.is_removed() && after.lease.is_none());
    }
    if before.is_removed() {
        kani::cover!(
            matches!(event, Event::Give(_, Some(_))),
            "a turn is asked for after the removal"
        );
        assert!(after.lease.is_none() && !matches!(act, Act::Waking | Act::Give { .. } | Act::Push));
        assert!(after.is_removed() || (before.record == Record::Deleted && after.machine == before.machine + 1));
        assert!(!matches!(after.owed(), Some((Call::Start | Call::Stop, _))));
    }
}

/// LC-I33. Once the removal is recorded, no turn is given and nothing starts that machine again.
#[kani::proof]
#[kani::unwind(18)]
fn nothing_is_given_after_a_removal() {
    nothing_after_removal();
}

fn told_after_both() {
    let before = any_valid();
    let event = kani::any();
    let (after, act) = before.step(event, kani::any());
    if after.record == Record::Wiping && before.record != Record::Wiping {
        kani::cover!(true, "the disk is next");
        assert!(before.owed() == Some((Call::DeleteMachine, before.sent)) && event == Event::Answered(before.sent));
    }
    let told = act == Act::TellRemoved;
    assert!(told == (after.record == Record::Deleted && before.record != Record::Deleted));
    if told {
        kani::cover!(true, "the person is told");
        assert!(before.owed() == Some((Call::DeleteDisk, before.sent)) && event == Event::Answered(before.sent));
    }
}

/// LC-I33. The disk is deleted only after the machine is confirmed gone, and "removed" is told only after the disk is.
#[kani::proof]
#[kani::unwind(18)]
fn removed_is_told_after_machine_and_disk() {
    told_after_both();
}

fn no_copy_of_a_sign_in() {
    let state = any_valid();
    let (what, parts): (Copying, Parts) = (kani::any(), kani::any());
    if state.may_copy(what, parts) {
        kani::cover!(parts.projects, "a copy of the projects");
        assert!(!parts.sign_in && !parts.disk && !parts.memory && what != Copying::Template);
    }
}

/// LC-I34. We ask for no copy that holds the folder of the sign-in, the disk it is on or saved memory, and for no template
/// of a person's computer. No call suspends the machine, so we never ask for its memory to be saved.
#[kani::proof]
#[kani::unwind(18)]
fn no_copy_holds_a_sign_in() {
    no_copy_of_a_sign_in();
}

/// The seconds of the live lease between the last step and this one. This is what ought to be charged.
fn seconds_under_lease(before: &State, now: Time) -> u64 {
    before.lease.map_or(0, |lease| {
        let to = time_of(before, now);
        (if to < lease.until { to } else { lease.until }).0 - before.clock.0
    })
}

fn charge_stays_below_cap() {
    let before = any_valid();
    let (after, _) = before.step(kani::any(), kani::any());
    kani::cover!(
        after.charged == after.cap && before.charged < before.cap,
        "the cap is reached"
    );
    let left = after.lease.map_or(0, |lease| lease.until.0 - after.clock.0);
    assert!(u64::from(after.charged) + left <= u64::from(after.cap));
    assert!(left <= LEASE && after.cap == before.cap);
}

/// LC-I35, one step of the sum: what is charged and what the live lease can still cost stay below the cap together. A
/// lease is never longer than what is left, also when it is renewed.
#[kani::proof]
#[kani::unwind(18)]
fn the_charge_never_passes_the_cap() {
    charge_stays_below_cap();
}

fn charged_once() {
    let before = any_valid();
    let now = kani::any();
    let (after, _) = before.step(kani::any(), now);
    kani::cover!(
        before.lease.is_some() && after.lease.is_none() && after.charged > before.charged,
        "a lease ends"
    );
    assert!(u64::from(after.charged) - u64::from(before.charged) == seconds_under_lease(&before, now));
    assert!(after.clock == time_of(&before, now));
}

/// LC-I35. Each step charges exactly the seconds of the lease since the step before it, and moves the clock past them. So
/// no second is charged twice, none outside a lease, and a new computer does not give the hours back.
#[kani::proof]
#[kani::unwind(18)]
fn each_second_of_a_lease_is_charged_once() {
    charged_once();
}

fn same_second_again() {
    let now = kani::any();
    let (once, _) = any_valid().step(kani::any(), now);
    let (twice, _) = once.step(kani::any(), now);
    kani::cover!(once.charged > 0 && once.lease.is_some(), "a lease that was charged");
    assert!(twice.charged == once.charged);
}

/// LC-I35. A second step at the same time, such as an event that is delivered again, charges nothing.
#[kani::proof]
#[kani::unwind(18)]
fn a_second_step_at_one_time_charges_nothing() {
    same_second_again();
}

fn hold_of(state: &State) -> Option<Hold> {
    state.lease.and_then(|lease: Lease| lease.hold)
}

fn turn_has_an_end() {
    let before = any_valid();
    let now = kani::any();
    let (after, act) = before.step(kani::any(), now);
    let now = time_of(&before, now);
    match (hold_of(&before), hold_of(&after)) {
        (Some(old), Some(new)) => assert!(old == new),
        (None, Some(new)) => {
            kani::cover!(true, "a turn is given");
            assert!(new.ends.0 - now.0 <= LONGEST_TURN);
            assert!(matches!(act, Act::Give { holder, ends, .. } if holder == new.holder && ends == new.ends));
        }
        _ => {}
    }
    if let (Some(lease), Some(hold)) = (after.lease, hold_of(&after)) {
        assert!(now < lease.until && lease.until <= hold.ends);
    }
}

/// LC-I40. A turn gets its end when it is given, at most the longest turn away. Nothing moves that end, and no lease under
/// the turn goes past it. With `an_ended_lease_asks_for_a_stop`, the machine is asked to stop then, whatever it says.
#[kani::proof]
#[kani::unwind(18)]
fn no_turn_is_longer_than_the_longest() {
    turn_has_an_end();
}

fn one_machine() {
    let before = any_valid();
    let event = kani::any();
    let (after, _) = before.step(event, kani::any());
    assert!(after.person == before.person);
    if after.machine != before.machine {
        kani::cover!(true, "a second machine after the first");
        assert!(before.record == Record::Deleted && after.record == Record::Absent);
        assert!(after.charged == before.charged && matches!(event, Event::Anew(Some(_))));
    }
}

/// LC-I40. A person's state names one machine, and the next one comes only when the last is confirmed gone with its disk.
#[kani::proof]
#[kani::unwind(18)]
fn a_person_has_one_machine() {
    one_machine();
}

fn take(guard: Guard) {
    TAKEN.store(guard as u8, Relaxed);
}

macro_rules! mistakes {
    ($($(#[$doc:meta])* $name:ident: $guard:ident breaks $proof:ident;)*) => {$(
        $(#[$doc])*
        #[kani::proof]
        #[kani::unwind(18)]
        #[kani::should_panic]
        fn $name() {
            take(Guard::$guard);
            $proof();
        }
    )*};
}

mistakes! {
    /// Another person's grant passes.
    a_mistake_other_person: Person breaks nothing_without_grant;
    /// A grant that has ended passes.
    a_mistake_ended_grant: GrantEnds breaks nothing_without_grant;
    /// The relay repeats a wake and it counts again.
    a_mistake_wake_key_twice: KeyOnce breaks a_key_wakes_once;
    /// A wake under a live lease starts again.
    a_mistake_two_leases: OneLease breaks stays_valid;
    /// A wake believes the record and gives the lease at once.
    a_mistake_lease_before_answer: AskFirst breaks lease_only_after_start;
    /// The answer to an old call counts for the newest.
    a_mistake_old_answer_counts: NewestAnswer breaks lease_only_after_start;
    /// A stop is asked for while the lease is live.
    a_mistake_stop_under_lease: StopWaits breaks no_stop_under_lease;
    /// Nobody asks for a stop when the lease has ended.
    a_mistake_no_stop_sent: StopAfterLease breaks ended_lease_asks_for_stop;
    /// The cap is looked at only when a wake comes.
    a_mistake_cap_at_wake_only: ClipToCap breaks charge_stays_below_cap;
    /// The seconds after the lease are charged too.
    a_mistake_charged_tail: TailIsOurs breaks charged_once;
    /// The clock stays, so the next step charges the same seconds again.
    a_mistake_counted_twice: CountOnce breaks same_second_again;
    /// The lease lives on after the removal.
    a_mistake_turn_after_removal: RemovalEndsLease breaks nothing_after_removal;
    /// A wake that was on its way brings a removed machine back.
    a_mistake_removed_wakes: RemovalIsFinal breaks nothing_after_removal;
    /// "Removed" is told when the machine is gone and its disk is not.
    a_mistake_told_too_early: MachineFirst breaks told_after_both;
    /// A copy of the whole disk takes the folder of the sign-in with it.
    a_mistake_copy_of_the_whole_disk: WholeDisk breaks no_copy_of_a_sign_in;
    /// A turn renews its lease past its own end.
    a_mistake_endless_turn: LongestTurn breaks turn_has_an_end;
    /// A new machine is made while the old one is still being deleted.
    a_mistake_second_machine: GoneBeforeNew breaks one_machine;
}
