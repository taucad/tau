use crate::protocol::*;

const ENTRIES: usize = 5;

fn any_said() -> SaidBefore {
    SaidBefore { is_person: kani::any(), is_fault: kani::any(), stays_here: kani::any() }
}

/// The person speaks first and a model last, nothing that stays on the device is told to Tau, and no more than so many
/// entries are read. For five entries, each more repeats the step.
#[kani::proof]
#[kani::unwind(7)]
fn recounting_begins_with_the_person_and_ends_with_an_answer() {
    let entries: [SaidBefore; ENTRIES] = [any_said(), any_said(), any_said(), any_said(), any_said()];
    let (to_tau, most): (bool, usize) = (kani::any(), kani::any());
    let (first, end) = recounted_range(&entries, to_tau, most);
    assert!(first <= end && end <= ENTRIES);
    if first < end {
        assert!(entries[first].is_person && is_recounted(entries[first], to_tau));
        assert!(!entries[end - 1].is_person && is_recounted(entries[end - 1], to_tau));
        let mut count = 0;
        for entry in &entries[first..end] {
            if is_recounted(*entry, to_tau) {
                assert!(!(to_tau && entry.stays_here) && !entry.is_fault);
                count += 1;
            }
        }
        assert!(count <= most);
        // An answer after that is never left out.
        for entry in &entries[end..] {
            assert!(entry.is_person || !is_recounted(*entry, to_tau));
        }
    }
    kani::cover!(first < end && first > 0 && end < ENTRIES);
}

/// What somebody asked and got an answer to is read whenever there is room for both.
#[kani::proof]
#[kani::unwind(7)]
fn recounting_leaves_out_no_answered_request() {
    let entries: [SaidBefore; ENTRIES] = [any_said(), any_said(), any_said(), any_said(), any_said()];
    let to_tau: bool = kani::any();
    let (asked, answered): (usize, usize) = (kani::any(), kani::any());
    kani::assume(asked < answered && answered < ENTRIES);
    kani::assume(entries[asked].is_person && !entries[answered].is_person);
    kani::assume(is_recounted(entries[asked], to_tau) && is_recounted(entries[answered], to_tau));
    let (first, end) = recounted_range(&entries, to_tau, ENTRIES);
    assert!(first <= asked && answered < end);
}

/// Every step writes something while letters wait, never more than there are, and leaves at most three quarters of many.
#[kani::proof]
fn recounting_writes_until_nothing_waits() {
    let waiting: u32 = kani::any();
    let written = letters_written(waiting);
    assert!(written <= waiting && (written > 0) == (waiting > 0));
    assert!(waiting <= 4 || written >= 4);
    assert!(written as u64 * 4 + 3 >= waiting as u64);
}
