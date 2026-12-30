use crate::lighter as rules;

fn any_share() -> f64 {
    let share: f64 = kani::any();
    kani::assume((0.0..=1.0).contains(&share));
    share
}

/// Whatever the sums say is best, even when it is no number, a cube never has less than nothing or more than it holds,
/// and one that has to stay is full.
#[kani::proof]
fn a_share_stays_a_share() {
    let (now, best): (f64, f64) = (any_share(), kani::any());
    let keeps = kani::any();
    let next = rules::next_share(now, best, keeps);
    assert!((0.0..=1.0).contains(&next));
    assert!(!keeps || next == 1.0);
}

/// No cube changes by more than a move in a round, and it goes towards what is best.
#[kani::proof]
fn a_share_moves_a_little_at_a_time() {
    let (now, best): (f64, f64) = (any_share(), any_share());
    let next = rules::next_share(now, best, false);
    assert!(next <= now + rules::MOVE && next >= now - rules::MOVE);
    assert!((now <= next && next <= best) || (best <= next && next <= now));
}

/// What is dearer never gets more. So a price at which the material is just used up can be found by halving.
#[kani::proof]
fn a_higher_price_never_buys_more() {
    let now = any_share();
    let (more, less): (f64, f64) = (kani::any(), kani::any());
    kani::assume(more >= less);
    assert!(rules::next_share(now, more, false) >= rules::next_share(now, less, false));
}

/// It always ends, and never before the full charge unless the rounds are used up.
#[kani::proof]
fn a_search_ends() {
    let (round, most, full, settled): (u32, u32, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let over = rules::is_over(round, most, full, settled);
    assert!(over || round < most);
    assert!(!over || round >= most || (full && settled));
}

/// A bar never turns inside out or runs away: whatever the sums say, even no number, it changes by a fifth at most, and a
/// better one never gets less than a worse one.
#[kani::proof]
fn a_bar_changes_a_little_at_a_time() {
    let (best, other): (f64, f64) = (kani::any(), kani::any());
    assert!((0.8..=1.2).contains(&rules::growth(best)));
    assert!(!(best >= other) || rules::growth(best) >= rules::growth(other));
}

/// A model never takes more steps than the app can draw, even without a single bar.
#[kani::proof]
fn a_model_is_never_drawn_too_finely() {
    let (thinnest, longest): (f64, f64) = kani::any();
    kani::assume(thinnest >= 0.0 && longest > 1e-9 && longest <= 1e6);
    let step = crate::lighter::drawn_in(thinnest, longest);
    assert!(step > 0.0 && step >= longest / 160.0);
}
