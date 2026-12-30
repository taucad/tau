//! One model, built by two kernels that share no code, and the volumes of its parts beside each other.
//!
//! Only when somebody asks: it builds the model twice, and the second kernel can be slow. Nothing here decides:
//! `protocol::agree` says whether two volumes are the same.

use std::time::Duration;

use crate::protocol::agree::{Agreement, agreement, together};
use crate::protocol::Maker;

/// How long the second kernel may take. It looks between its steps, so one long step can take it past this.
pub(crate) const PATIENCE: Duration = Duration::from_secs(45);

/// The volume of one part in mm³, from the exact shape and not from its triangles.
#[derive(Clone, Debug)]
pub(crate) struct Volume {
    pub title: String,
    pub volume: f64,
}

/// One part, and what each kernel says its volume is, in mm³.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TwiceMade {
    pub title: String,
    pub first: f64,
    pub second: f64,
    pub agreement: Agreement,
}

/// A model as two kernels made it.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SecondOpinion {
    /// The kernel that builds the model on screen.
    pub first: Maker,
    pub second: Maker,
    /// In the order the model has them. Empty when the second kernel did not build it.
    pub parts: Vec<TwiceMade>,
    pub whole: Agreement,
    /// Why there is nothing to compare.
    pub gap: Option<String>,
}

/// The volumes beside each other. `second` is why there are none, when the second kernel could not build the model.
pub(crate) fn compare(makers: [Maker; 2], first: Vec<Volume>, second: Result<Vec<Volume>, String>) -> SecondOpinion {
    let [one, other] = makers;
    let none = |gap| SecondOpinion { first: one, second: other, parts: Vec::new(), whole: Agreement::NotKnown, gap: Some(gap) };
    let second = match second {
        Ok(second) => second,
        Err(gap) => return none(gap),
    };
    // Parts that do not stand for each other cannot be compared.
    let is_paired = first.len() == second.len() && first.iter().zip(&second).all(|(one, other)| one.title == other.title);
    if !is_paired {
        return none("The two kernels did not make the same parts".to_owned());
    }
    let pair = |(one, other): (Volume, Volume)| TwiceMade {
        title: one.title,
        first: one.volume,
        second: other.volume,
        agreement: agreement(one.volume, other.volume),
    };
    let parts: Vec<TwiceMade> = first.into_iter().zip(second).map(pair).collect();
    let whole = together(&parts.iter().map(|part| part.agreement).collect::<Vec<_>>());
    SecondOpinion { first: one, second: other, parts, whole, gap: None }
}
