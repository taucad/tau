use crate::protocol::*;

/// What a landing changes is refused to everybody who read it before, whichever landing they read, also when it was not there
/// yet. Whoever read it afterwards can write it.
#[kani::proof]
fn nobody_writes_over_what_they_have_not_read() {
    let (last, seen): (u64, Option<u64>) = (kani::any(), kani::any());
    kani::assume(seen.map_or(true, |seen| seen <= last));
    let Some(next) = landing_next(last) else { return };
    assert!(!landing_takes(&[(seen, Some(next))]));
    assert!(landing_takes(&[(Some(next), Some(next))]));
}

/// A change lands whole or not at all: one thing that somebody else has changed refuses it, wherever it stands, and what is as
/// it was read never does.
#[kani::proof]
#[kani::unwind(6)]
fn one_thing_changed_refuses_them_all() {
    let things: [(Option<u64>, Option<u64>); 4] = kani::any();
    // Landings count from 1.
    kani::assume(things.iter().all(|(seen, now)| *seen != Some(0) && *now != Some(0)));
    let length = kani::any();
    kani::assume(length <= things.len());
    assert!(landing_takes(&things[..length]) == things[..length].iter().all(|(seen, now)| seen == now));
}

/// No number comes twice.
#[kani::proof]
fn every_landing_has_a_number_of_its_own() {
    let last: u64 = kani::any();
    assert!(landing_next(last).map_or(last == u64::MAX, |next| next > last));
}

/// There are never more than are kept, and none is forgotten while there is room. The newest one always stays.
#[kani::proof]
fn only_the_oldest_are_forgotten() {
    let known: usize = kani::any();
    kani::assume(known <= LANDINGS_KNOWN);
    let forgotten = landings_forgotten(known);
    assert!(forgotten <= known && known - forgotten + 1 <= LANDINGS_KNOWN);
    assert!((forgotten == 0) == (known < LANDINGS_KNOWN));
}

/// Closing the app takes nothing away from an agent and gives it nothing: afterwards it can write a thing exactly when what
/// is there is what it had read, whatever number that has now.
#[kani::proof]
fn what_was_read_is_known_after_the_app_was_closed() {
    let (kept, stamp, now): (Option<u64>, Option<u64>, Option<u64>) = (kani::any(), kani::any(), kani::any());
    assert!(landing_takes(&[(landing_seen_again(kept, stamp, now), now)]) == (kept == stamp));
}
