use crate::protocol::*;

#[kani::proof]
fn caches_leave_half_the_memory_free() {
    let available: u64 = kani::any();
    let plan = memory_plan(available);
    // No term can overflow: each is at most a quarter of a u64.
    assert!(plan.engine_cache_bytes + plan.gpu_bytes + plan.ready_bytes <= available / 2);
}

/// However many projects are left and however large they are, what is kept of them stays within its budget.
#[kani::proof]
fn ready_models_stay_within_their_budget() {
    let (count, kept, bytes, budget): (u32, u64, u64, u64) = (kani::any(), kani::any(), kani::any(), kani::any());
    // Nothing is kept at the start, which satisfies this.
    kani::assume(count <= MAXIMUM_READY && kept <= budget);
    if keeps_ready(count, kept, bytes, budget) {
        assert!(kept + bytes <= budget && count + 1 <= MAXIMUM_READY);
    }
    // The one that was left last is kept whenever it fits at all.
    assert!(keeps_ready(0, 0, bytes, budget) == (bytes <= budget));
}

/// Two engines that share what they keep stay within the room of both, whatever the checks found. `found` is held to the
/// sum of what each gives to it.
#[kani::proof]
fn engines_that_share_stay_within_their_rooms() {
    let (first, second, found): (usize, usize, usize) = (kani::any(), kani::any(), kani::any());
    kani::assume(first <= usize::MAX / 4 && second <= usize::MAX / 4);
    kani::assume(found <= found_share(first) + found_share(second));
    assert!(found + made_share(first, found) + made_share(second, found) <= first + second);
}
