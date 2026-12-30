use crate::protocol::*;

/// Nothing goes to a company that has no name or was not allowed, and one that was allowed is never asked about again.
#[kani::proof]
fn nothing_goes_out_unasked() {
    let (is_named, is_allowed): (bool, bool) = kani::any();
    let going = request_goes(is_named, is_allowed);
    assert!((going == Going::Goes) == (is_named && is_allowed));
    assert!((going == Going::Asks) == (is_named && !is_allowed));
}

/// Once the person allowed a company, what Auto takes goes without a question. Before that it asks, and it never comes to a
/// model that cannot even be asked about.
#[kani::proof]
fn auto_never_asks_a_second_time() {
    let (is_named, is_allowed, allows_any): (bool, bool, bool) = kani::any();
    // Whoever allowed this one allowed one.
    kani::assume(!is_allowed || allows_any);
    let going = request_goes(is_named, is_allowed);
    if auto_takes(false, is_named, is_allowed, allows_any) {
        assert!(going == if allows_any { Going::Goes } else { Going::Asks });
    }
    assert!(going != Going::Goes || auto_takes(false, is_named, is_allowed, allows_any));
    assert!(auto_takes(true, is_named, is_allowed, allows_any));
}
