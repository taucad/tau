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

/// An amount as it stands in an answer of Tau's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Stated {
    Missing,
    /// Something stands there that is no amount.
    Unreadable,
    Atoms(i64),
}

/// What is owed. An answer that does not speak of it means nothing, and `None` is that nobody can say.
fn owed_stated(owed: Stated) -> Option<i64> {
    match owed {
        Stated::Missing => Some(0),
        Stated::Unreadable => None,
        Stated::Atoms(atoms) => Some(atoms),
    }
}

/// The balance that an answer states. `None` when a part of it that has to be there cannot be read, or when something may
/// be owed and nobody can say how much.
pub fn balance_stated(monthly: Stated, bought: Stated, given: Stated, owed: Stated) -> Option<CreditBalance> {
    let (Stated::Atoms(monthly), Stated::Atoms(bought)) = (monthly, bought) else { return None };
    let given = if let Stated::Atoms(given) = given { given } else { 0 };
    Some(CreditBalance { monthly, bought, given, owed: owed_stated(owed)? })
}

/// What is left to spend by an answer, `None` when nobody can say, and what is owed.
pub fn standing_stated(left: Stated, owed: Stated) -> (Option<i64>, i64) {
    match (left, owed_stated(owed)) {
        (Stated::Atoms(left), Some(owed)) => (Some(left), owed),
        (_, owed) => (None, owed.unwrap_or(0)),
    }
}

/// What Tau has set aside for requests that are not over, all kinds of credit together. `None` when nobody can say.
pub fn held_stated(kinds: [Stated; 3]) -> Option<i64> {
    let mut all: i64 = 0;
    for kind in kinds {
        match kind {
            Stated::Atoms(atoms) if atoms >= 0 => all = all.saturating_add(atoms),
            Stated::Missing => {}
            _ => return None,
        }
    }
    Some(all)
}

/// What a model used, when it is listed among those that were used at all.
pub fn used_stated(atoms: Stated) -> Option<i64> {
    if let Stated::Atoms(atoms) = atoms { Some(atoms).filter(|atoms| *atoms > 0) } else { None }
}
