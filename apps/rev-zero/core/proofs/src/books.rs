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

/// A balance is told only when each part of it that counts was read, and as it was read. So nobody is told of credit while
/// a debt stands there that could not be read.
#[kani::proof]
fn a_balance_is_told_only_as_it_was_read() {
    let (monthly, bought, given, owed): (Stated, Stated, Stated, Stated) = kani::any();
    let told = balance_stated(monthly, bought, given, owed);
    let is_read = |part| matches!(part, Stated::Atoms(_));
    assert!(told.is_some() == (is_read(monthly) && is_read(bought) && owed != Stated::Unreadable));
    if let Some(told) = told {
        assert!(Stated::Atoms(told.monthly) == monthly && Stated::Atoms(told.bought) == bought);
        assert!(if is_read(given) { Stated::Atoms(told.given) == given } else { told.given == 0 });
        assert!(if is_read(owed) { Stated::Atoms(told.owed) == owed } else { told.owed == 0 });
    }
}

/// The same for the short form: what is left is never told beside a debt that could not be read, and a debt that was read
/// is always told.
#[kani::proof]
fn a_standing_is_told_only_as_it_was_read() {
    let (left, owed): (Stated, Stated) = kani::any();
    let (told, debt) = standing_stated(left, owed);
    assert!(told.is_some() == (matches!(left, Stated::Atoms(_)) && owed != Stated::Unreadable));
    assert!(told.is_none_or(|told| Stated::Atoms(told) == left));
    assert!(if let Stated::Atoms(owed) = owed { debt == owed } else { debt == 0 });
    let used = used_stated(left);
    assert!(used.is_none_or(|used| used > 0 && Stated::Atoms(used) == left));
    assert!(used.is_some() || !matches!(left, Stated::Atoms(1..)));
}

/// What is set aside is never less than any part of it that was read, and is not told when a part cannot be read.
#[kani::proof]
fn what_is_set_aside_is_told_whole() {
    let kinds: [Stated; 3] = kani::any();
    let told = held_stated(kinds);
    assert!(told.is_none() == kinds.iter().any(|kind| matches!(kind, Stated::Unreadable | Stated::Atoms(..=-1))));
    if let Some(told) = told {
        assert!(kinds.iter().all(|kind| if let Stated::Atoms(atoms) = kind { *atoms <= told } else { told >= 0 }));
    }
}
