use crate::protocol::*;

/// Whoever owes something is not told that there is credit to spend, and nobody is told of less than nothing.
#[kani::proof]
fn nothing_is_left_while_something_is_owed() {
    let balance: CreditBalance = kani::any();
    let left = credit_left(balance);
    assert!(left >= 0);
    if balance.owed > 0 {
        assert!(left == 0);
    }
}

/// What is there is never written as nothing, and what is written is never off by more than half a credit. For any whole
/// number and rest, which is what dividing gives.
#[kani::proof]
fn a_little_is_never_shown_as_nothing() {
    let (whole, rest): (i64, i64) = (kani::any(), kani::any());
    kani::assume((0..i64::MAX / ATOMS).contains(&whole) && (0..ATOMS).contains(&rest));
    let is_nothing = whole == 0 && rest == 0;
    match credit_written(whole, rest) {
        CreditShown::Little => assert!(whole == 0 && !is_nothing),
        CreditShown::Whole { credits } => {
            assert!((credits == 0) == is_nothing);
            // Written as it is, the rest is left out. Written as one more, what the rest lacks is added.
            let off = if credits == whole { rest } else { ATOMS - rest };
            assert!((credits == whole || credits == whole + 1) && off <= ATOMS / 2);
        }
    }
}

/// Every amount can be written, whatever Tau sends.
#[kani::proof]
fn every_amount_can_be_written() {
    credit_shown(kani::any());
}

/// A bar is never longer than its row.
#[kani::proof]
#[kani::solver(kissat)]
fn a_share_is_within_the_whole() {
    assert!(credit_share(kani::any(), kani::any()) <= 1_000);
}
