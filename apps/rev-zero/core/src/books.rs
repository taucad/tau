//! Reading what Tau's books answer. Amounts come as text, because they can outgrow a number of JavaScript's.
//!
//! Nothing here decides: what an amount means that is missing or cannot be read is in `protocol/books.rs`. This only finds
//! each in its place.

use serde_json::Value;

use crate::protocol::{CreditBalance, Stated, balance_stated, held_stated, standing_stated, used_stated};

/// What the assistant has used, and what is left.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct Usage {
    /// `None` when Tau could not say, which is not the same as nothing.
    pub used: Option<i64>,
    pub requests: u32,
    /// The most used first.
    pub models: Vec<UsageShare>,
    /// For the whole account only.
    pub balance: Option<CreditBalance>,
    pub plan: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct UsageShare {
    pub id: String,
    /// Missing for a model Tau has no name for any more.
    pub name: Option<String>,
    pub atoms: i64,
}

/// What there is to spend, and what is owed.
#[derive(Clone, Copy, Debug, Default, PartialEq, uniffi::Record)]
pub struct CreditStanding {
    pub left: Option<i64>,
    pub owed: i64,
    /// Set aside for requests that are not over. What they do not use comes back.
    pub held: Option<i64>,
}

/// What Tau sells through Apple, and whom a purchase is for.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct CreditOffers {
    pub owner: Option<String>,
    pub packs: Vec<CreditPack>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct CreditPack {
    pub product: String,
    pub atoms: i64,
}

fn read(answer: &str) -> Value {
    serde_json::from_str(answer).unwrap_or(Value::Null)
}

pub(crate) fn atoms(value: &Value) -> Option<i64> {
    value.as_str()?.parse().ok()
}

fn stated(value: &Value) -> Stated {
    if value.is_null() { Stated::Missing } else { atoms(value).map_or(Stated::Unreadable, Stated::Atoms) }
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

/// The three answers about an account. One that is missing takes only its own lines away.
#[uniffi::export]
pub fn read_usage(usage: String, credits: Option<String>, rights: Option<String>) -> Usage {
    let answer = read(&usage);
    let Some(used) = atoms(&answer["totals"]["netUsedCreditAtoms"]) else {
        return Usage { balance: credits.as_deref().and_then(balance), plan: rights.as_deref().and_then(plan), ..Usage::default() };
    };
    let mut models: Vec<UsageShare> = answer["models"]["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let atoms = used_stated(stated(&item["netUsedCreditAtoms"]))?;
            Some(UsageShare { id: text(&item["modelId"])?, name: text(&item["modelDisplayName"]), atoms })
        })
        .collect();
    models.sort_by_key(|model| std::cmp::Reverse(model.atoms));
    Usage {
        used: Some(used),
        requests: answer["totals"]["eventCount"].as_str().and_then(|count| count.parse().ok()).unwrap_or(0),
        models,
        balance: credits.as_deref().and_then(balance),
        plan: rights.as_deref().and_then(plan),
    }
}

fn balance(answer: &str) -> Option<CreditBalance> {
    let answer = read(answer);
    let balance = &answer["balance"];
    let stated = |name: &str| stated(&balance[name]);
    balance_stated(stated("planGrantCreditAtoms"), stated("purchasedCreditAtoms"), stated("promoGrantCreditAtoms"), stated("debtCreditAtoms"))
}

fn plan(answer: &str) -> Option<String> {
    let tier = text(&read(answer)["tier"])?;
    let words = tier.split(' ').map(|word| {
        let mut letters = word.chars();
        letters.next().map_or(String::new(), |first| first.to_uppercase().chain(letters.flat_map(char::to_lowercase)).collect())
    });
    Some(words.collect::<Vec<String>>().join(" "))
}

#[uniffi::export]
pub fn read_credit_standing(answer: String) -> CreditStanding {
    let answer = read(&answer);
    let balance = &answer["balance"];
    let (left, owed) = standing_stated(stated(&balance["eligibleAvailableCreditAtoms"]), stated(&balance["debtCreditAtoms"]));
    let held = held_stated(["promoHeldCreditAtoms", "planHeldCreditAtoms", "purchasedHeldCreditAtoms"].map(|name| stated(&balance[name])));
    CreditStanding { left, owed, held }
}

/// The credit that a purchase brought. `None` when Tau has not added it.
#[uniffi::export]
pub fn read_credit_added(answer: String) -> Option<i64> {
    atoms(&read(&answer)["netCreditAtoms"])
}

/// What a request that was refused for want of credit would have set aside.
#[uniffi::export]
pub fn read_credit_needed(answer: String) -> Option<i64> {
    atoms(&read(&answer)["error"]["details"]["requiredCreditAtoms"])
}

#[uniffi::export]
pub fn read_credit_offers(answer: String) -> CreditOffers {
    let answer = read(&answer);
    let packs = answer["products"].as_array().into_iter().flatten();
    CreditOffers {
        owner: text(&answer["accountToken"]),
        packs: packs.filter_map(|pack| Some(CreditPack { product: text(&pack["productId"])?, atoms: atoms(&pack["creditAtoms"])? })).collect(),
    }
}
