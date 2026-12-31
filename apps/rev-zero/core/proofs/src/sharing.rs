use crate::protocol::*;

/// No agent gets a part of a request that must stay on the device, and those at work are stopped then.
#[kani::proof]
fn sharing_keeps_a_private_request_from_every_agent() {
    let (stands_in, is_private, has_roles): (bool, bool, bool) = kani::any();
    let (has_team, is_solo, is_idle, has_threads): (bool, bool, bool, bool) = kani::any();
    let taker = request_taker(may_share(stands_in, is_private, has_roles), has_team, is_solo, is_idle, has_threads);
    if stands_in || is_private {
        assert!(taker != RequestTaker::Team);
        assert!((taker == RequestTaker::AssistantAlone) == has_team);
    }
    kani::cover!(taker == RequestTaker::Team);
}

/// Agents at work are never passed over: a request reaches them, or they stop. And without agents there is nobody to stop.
#[kani::proof]
fn sharing_passes_over_no_agent_at_work() {
    let (may, has_team, is_solo, is_idle, has_threads): (bool, bool, bool, bool, bool) = kani::any();
    let taker = request_taker(may, has_team, is_solo, is_idle, has_threads);
    if has_team && (!is_idle || has_threads) {
        assert!(taker != RequestTaker::Assistant);
    }
    assert!(has_team || taker == RequestTaker::Assistant);
}
