//! One use of a part as JSON, and the same in USD.
//!
//! In JSON a use gives everything in one object, `set`. In USD some of it chooses a variant and the rest are values, because what
//! changes what else there may be is a choice (docs/decisions/warehouse.md, D711 and D719). The statements for any number of
//! parameters are in `specs/warehouse-lean/Json.lean`. `core/src/warehouse/json.rs` has the text of both.
#![allow(dead_code)] // Until the assistant places parts.

use super::{PartFault, PartFaultKind, PartSet, PartValue, part_ticks, part_variant_name};
use super::units::TICKS;

/// A name, a label or a formula. The app has strings, and the proofs have two bytes.
pub trait PartWord: Clone + PartialEq {
    /// What the variant is called that has this for its label.
    fn variant(&self) -> Self;
    /// What the variant of a switch is called.
    fn of_flag(flag: bool) -> Self;
}

impl PartWord for String {
    fn variant(&self) -> Self {
        part_variant_name(self)
    }

    fn of_flag(flag: bool) -> Self {
        flag.to_string()
    }
}

/// One thing that a prim says to its part.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PartWritten<T> {
    /// The variant that is chosen of a set.
    Selection { set: T, variant: T },
    /// An attribute, with the formula beside it. The number is a copy for other programs.
    Value { name: T, value: Option<PartValue<T>>, follows: Option<T> },
}

/// What a prim says, read back.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PartGiven<T> {
    /// A label or a value.
    Set(T, PartValue<T>),
    /// The formula of one that follows the project's values. Its number is in the set too where it is known.
    Follows(T, T),
}

/// The name of the variant that a label stands for. `None` for a number, which no variant is called by.
pub fn part_label_variant<T: PartWord>(label: &PartValue<T>) -> Option<T> {
    match label {
        PartValue::Text(label) => Some(label.variant()),
        PartValue::Flag(flag) => Some(T::of_flag(*flag)),
        PartValue::Number(_) | PartValue::Nothing => None,
    }
}

/// The label of a variant, among those of its set.
pub fn part_variant_label<'a, T: PartWord>(labels: &'a [PartValue<T>], variant: &T) -> Option<&'a PartValue<T>> {
    labels.iter().find(|label| part_label_variant(label).as_ref() == Some(variant))
}

fn named<'a, T: PartialEq, V>(all: &'a [(T, V)], name: &T) -> Option<&'a V> {
    all.iter().find(|(one, _)| one == name).map(|(_, value)| value)
}

/// What a prim has to say to give the part this, one by one, and why it cannot for each that is wrong. `sets` are all that the part
/// has under any choice, and neither `set` nor `follows` has a name twice, as no JSON object has. With one fault nothing is
/// written ([`part_whole`]).
///
/// Whether the values fit is asked before (`part_check_instance`). A choice is never written as a value too: USD would then show
/// the label that was written and build the variant that was not chosen.
pub fn part_to_usd<T: PartWord>(
    sets: &[PartSet<T>],
    set: &[(T, PartValue<T>)],
    follows: &[(T, T)],
    see: &mut impl FnMut(Result<PartWritten<T>, PartFault<T>>),
) {
    for (name, value) in set {
        see(match set_named(sets, name) {
            Some(set) => chosen(set, value),
            None if *value == PartValue::Nothing => Err(PartFault { kind: PartFaultKind::WrongKind, name: name.clone() }),
            None => Ok(PartWritten::Value { name: name.clone(), value: Some(value.clone()), follows: named(follows, name).cloned() }),
        });
    }
    for (name, formula) in follows {
        if set_named(sets, name).is_some() {
            see(Err(PartFault { kind: PartFaultKind::NotFree, name: name.clone() }));
        } else if named(set, name).is_none() {
            see(Ok(PartWritten::Value { name: name.clone(), value: None, follows: Some(formula.clone()) }));
        }
    }
}

/// The selection that a label makes, or the fault of what is no label of the set.
fn chosen<T: PartWord>(set: &PartSet<T>, value: &PartValue<T>) -> Result<PartWritten<T>, PartFault<T>> {
    let fault = |kind| PartFault { kind, name: set.name.clone() };
    let variant = part_label_variant(value).ok_or_else(|| fault(PartFaultKind::WrongKind))?;
    if set.labels.iter().any(|label| label == value) {
        Ok(PartWritten::Selection { set: set.name.clone(), variant })
    } else {
        Err(fault(PartFaultKind::NotAmong))
    }
}

/// What a prim gives its part, one by one, and why nobody can say it for each that is wrong. `sets` are those that are there under
/// the choices made, each with the label that the part chooses itself.
///
/// A choice is read from the selection alone. A value that repeats its label adds nothing, and any other value for it is refused.
pub fn part_from_usd<T: PartWord>(
    sets: &[PartSet<T>],
    written: &[PartWritten<T>],
    see: &mut impl FnMut(Result<PartGiven<T>, PartFault<T>>),
) {
    for one in written {
        match one {
            PartWritten::Selection { set: name, variant } => {
                let label = set_named(sets, name).map(|set| part_variant_label(&set.labels, variant));
                see(match label {
                    Some(Some(label)) => Ok(PartGiven::Set(name.clone(), label.clone())),
                    Some(None) => Err(PartFault { kind: PartFaultKind::NotAmong, name: name.clone() }),
                    None => Err(PartFault { kind: PartFaultKind::Unknown, name: name.clone() }),
                });
            }
            PartWritten::Value { name, value, follows } => match set_named(sets, name) {
                Some(set) => {
                    if follows.is_some() || value.as_ref() != in_force(set, written) {
                        see(Err(PartFault { kind: PartFaultKind::NotFree, name: name.clone() }));
                    }
                }
                None => {
                    if let Some(value) = value {
                        see(Ok(PartGiven::Set(name.clone(), value.clone())));
                    }
                    if let Some(formula) = follows {
                        see(Ok(PartGiven::Follows(name.clone(), formula.clone())));
                    }
                }
            },
        }
    }
}

fn set_named<'a, T: PartialEq>(sets: &'a [PartSet<T>], name: &T) -> Option<&'a PartSet<T>> {
    sets.iter().find(|set| set.name == *name)
}

/// The label of a set that is chosen: by the prim, or else by the part.
fn in_force<'a, T: PartWord>(set: &'a PartSet<T>, written: &[PartWritten<T>]) -> Option<&'a PartValue<T>> {
    let chosen = written.iter().find_map(|one| match one {
        PartWritten::Selection { set: name, variant } if *name == set.name => Some(variant),
        _ => None,
    });
    match chosen {
        Some(variant) => part_variant_label(&set.labels, variant),
        None => set.labels.get(set.own),
    }
}

/// All of it, or every fault that there is and nothing else.
pub fn part_whole<V, F>(all: Vec<Result<V, F>>) -> Result<Vec<V>, Vec<F>> {
    let (mut good, mut faults) = (Vec::with_capacity(all.len()), Vec::new());
    for one in all {
        match one {
            Ok(one) => good.push(one),
            Err(fault) => faults.push(fault),
        }
    }
    if faults.is_empty() { Ok(good) } else { Err(faults) }
}

/// Whether a prim may be called this. Any other name is refused before the file is touched.
pub fn part_prim_name_ok(name: &[u8]) -> bool {
    name.first().is_some_and(|first| first.is_ascii_alphabetic() || *first == b'_')
        && name.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
}

/// Whether a variant may be called this.
pub fn part_variant_name_ok(name: &[u8]) -> bool {
    !name.is_empty() && name.iter().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// Where a use stands: moved in millimetres and turned in degrees about X, then Y, then Z. In millionths, as every number of
/// a model is held.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PartStands {
    pub moved: [i64; 3],
    pub turned: [i64; 3],
}

/// The place that these numbers say, to the millionth. `None` when one is no number that the app holds.
pub fn part_stands(moved: [f64; 3], turned: [f64; 3]) -> Option<PartStands> {
    let ticks = |[x, y, z]: [f64; 3]| Some([part_ticks(x)?, part_ticks(y)?, part_ticks(z)?]);
    Some(PartStands { moved: ticks(moved)?, turned: ticks(turned)? })
}

/// The number that is written for so many ticks.
pub fn part_number(ticks: i64) -> f64 {
    ticks as f64 / TICKS as f64
}

/// What a line of a supplier says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartSupply {
    Name,
    Sku,
    Url,
    /// How many are in a pack.
    Pack,
}

pub const PART_SUPPLIES: [PartSupply; 4] = [PartSupply::Name, PartSupply::Sku, PartSupply::Url, PartSupply::Pack];

impl PartSupply {
    pub fn word(self) -> &'static str {
        match self {
            Self::Name => "name",
            Self::Sku => "sku",
            Self::Url => "url",
            Self::Pack => "pack",
        }
    }
}

/// The supplier and the field of an attribute, as in `bossard:sku` after `tau:supply:`. `None` for what is no line of a supplier.
/// JSON has one object for each supplier, by its name in USD.
pub fn part_supply(attribute: &[u8]) -> Option<(&[u8], PartSupply)> {
    let at = attribute.iter().position(|byte| *byte == b':')?;
    let (supplier, field) = (&attribute[..at], &attribute[at + 1..]);
    let field = PART_SUPPLIES.into_iter().find(|one| one.word().as_bytes() == field)?;
    part_prim_name_ok(supplier).then_some((supplier, field))
}
