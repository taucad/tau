//! What Tau's books say of an account, in words a person can use. Tau counts in atoms, ten thousand to a credit.

pub const ATOMS: i64 = 10_000;

/// What an account has, each in atoms.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct CreditBalance {
    pub monthly: i64,
    pub bought: i64,
    pub given: i64,
    pub owed: i64,
}

/// A number of credits as it is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CreditShown {
    /// Less than one, and more than nothing.
    Little,
    Whole {
        credits: i64,
    },
}

/// What can be spent now. Nothing can while something is owed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn credit_left(balance: CreditBalance) -> i64 {
    if balance.owed > 0 { 0 } else { balance.monthly.saturating_add(balance.bought).saturating_add(balance.given).max(0) }
}

/// Whole credits, the nearest, as Tau's website writes them. A little is never shown as nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn credit_shown(atoms: i64) -> CreditShown {
    credit_written(atoms / ATOMS, atoms % ATOMS)
}

/// The same for so many credits and a rest in atoms.
pub fn credit_written(whole: i64, rest: i64) -> CreditShown {
    if whole == 0 && rest > 0 {
        return CreditShown::Little;
    }
    CreditShown::Whole { credits: whole + i64::from(rest >= ATOMS / 2) }
}

/// How much of a whole a part is, in thousandths, for a bar.
#[cfg_attr(not(kani), uniffi::export)]
pub fn credit_share(part: i64, whole: i64) -> u32 {
    if part <= 0 || whole <= 0 {
        return 0;
    }
    if part >= whole {
        return 1_000;
    }
    // Both as small as they have to be for the product to fit. A bar shows no more than that.
    let shift = (64 - whole.leading_zeros()).saturating_sub(53);
    ((part >> shift) * 1_000 / (whole >> shift)) as u32
}
