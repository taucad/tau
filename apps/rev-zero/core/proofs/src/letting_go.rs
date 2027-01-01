use crate::protocol::*;

/// The newest is never let go, nothing goes before there is too much, and what stays never grows beyond what one list has.
#[kani::proof]
fn only_the_oldest_go() {
    let (list, count): (GrowingList, u32) = kani::any();
    let gone = oldest_that_go(list, count);
    assert!(gone <= count && (count == 0 || gone < count));
    assert!(count - gone <= 120);
    // One more lets at most one more go, and it is let go again and again without losing more.
    assert!(oldest_that_go(list, count - gone) == 0);
    assert!(count == u32::MAX || oldest_that_go(list, count + 1) - gone <= 1);
}

/// An agent gives something, and no more than a person reads.
#[kani::proof]
fn what_an_agent_names_can_be_read() {
    let count: u32 = kani::any();
    assert!(!is_task_list(0) && !is_session_title(0));
    assert!(!is_task_list(count) || count <= most_tasks());
    assert!(!is_session_title(count) || count <= LONGEST_TITLE);
    assert!(is_task_list(1) && is_task_list(most_tasks()) && is_session_title(1));
}

/// All that a small model is told of the memory fits in its room, whatever the entries are. For five of them; each more
/// repeats the same step.
#[kani::proof]
#[kani::unwind(7)]
fn the_memory_in_short_fits() {
    let entries: [u32; 5] = kani::any();
    let (mut room, mut told) = (None, 0u64);
    for letters in entries {
        if let Some(left) = room_after_entry(room, letters) {
            told += u64::from(letters);
            room = Some(left);
        }
        assert!(told <= u64::from(SHORT_MEMORY));
        assert!(told + u64::from(room.unwrap_or(SHORT_MEMORY)) == u64::from(SHORT_MEMORY));
    }
}
