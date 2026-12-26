use crate::protocol::*;

/// What is offered is an example, and likelier than all the other answers together. Being surer never withdraws it.
#[kani::proof]
fn an_offer_is_likely() {
    let (is_example, likelihood): (bool, u32) = (kani::any(), kani::any());
    if may_offer(is_example, likelihood) {
        assert!(is_example && likelihood > 500);
        let more: u32 = kani::any();
        kani::assume(more >= likelihood);
        assert!(may_offer(is_example, more));
    }
}

/// An offer never outlives its request, whichever request comes next.
#[kani::proof]
fn an_offer_ends_with_its_request() {
    let (request, next): (u64, u64) = (kani::any(), kani::any());
    assert!(offer_stands(request, request, true));
    assert!(!offer_stands(request, request, false));
    kani::assume(next != request);
    assert!(!offer_stands(request, next, kani::any()));
}
