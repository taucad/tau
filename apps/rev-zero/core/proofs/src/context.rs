use crate::protocol::*;

fn any_need() -> ContextNeed {
    ContextNeed {
        fixed: kani::any(),
        request: kani::any(),
        last: kani::any(),
        history: kani::any(),
        screen: kani::any(),
        values: kani::any(),
        reply: kani::any(),
    }
}

fn any_cut() -> Cut {
    match kani::any::<u8>() % 4 {
        0 => Cut::Whole,
        1 => Cut::NoHistory,
        2 => Cut::ValuesOnly,
        _ => Cut::TooLong,
    }
}

#[kani::proof]
#[kani::unwind(5)]
fn the_plan_fits_the_window() {
    let (window, need): (u32, ContextNeed) = (kani::any(), any_need());
    let cut = context_plan(window, need);
    assert!(cut == Cut::TooLong || context_size(need, cut) <= u64::from(window));
}

#[kani::proof]
#[kani::unwind(5)]
fn the_plan_keeps_what_fits() {
    let (window, need, other): (u32, ContextNeed, Cut) = (kani::any(), any_need(), any_cut());
    // No richer level than the one picked would have fitted.
    if other < context_plan(window, need) {
        assert!(context_size(need, other) > u64::from(window));
    }
}

#[kani::proof]
fn shorter_ends() {
    let cut = any_cut();
    let next = context_shorter(cut);
    assert!(next > cut || cut == Cut::TooLong && next == Cut::TooLong);
    assert!(context_shorter(context_shorter(next)) == Cut::TooLong);
}

/// The size is the exact sum of what the level sends.
#[kani::proof]
fn sizes_never_overflow() {
    let (need, cut) = (any_need(), any_cut());
    let parts = match cut {
        Cut::Whole => [need.fixed, need.request, need.last, need.reply, need.screen, need.history],
        Cut::NoHistory => [need.fixed, need.request, need.last, need.reply, need.screen, 0],
        Cut::ValuesOnly => [need.fixed, need.request, need.last, need.reply, need.values, 0],
        Cut::TooLong => [0; 6],
    };
    let [a, b, c, d, e, f] = parts.map(u128::from);
    assert!(u128::from(context_size(need, cut)) == a + b + c + d + e + f);
    assert!(estimated_tokens(kani::any()) > 0);
}
