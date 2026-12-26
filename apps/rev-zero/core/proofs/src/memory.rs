use crate::protocol::*;

#[kani::proof]
fn caches_leave_half_the_memory_free() {
    let available: u64 = kani::any();
    let plan = memory_plan(available);
    // Neither term can overflow: both are at most a quarter of a u64.
    assert!(plan.engine_cache_bytes + plan.gpu_bytes <= available / 2);
}
