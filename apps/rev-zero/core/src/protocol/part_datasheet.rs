//! What a part takes, as its datasheet `part.usda` declares it, and what is wrong with what one use of the part gives it.
//!
//! The statements for any size are in `specs/warehouse-lean/Warehouse.lean`, `Datasheet.lean` and `Nested.lean`; what is
//! here has the same cases in the same order (docs/decisions/warehouse.md, D710 to D717). `T` is a name or a text. The app
//! has strings there, and the proofs have letters.
#![allow(dead_code)] // Until parts are read on the stage.

use super::PartWay;
use super::units::{ModelUnit, converted, TICKS};

/// More combinations of choices than this are no part that a person can look over (D717).
pub const PART_MOST_COMBINATIONS: usize = 1_024;
/// As many sets as can be in force at once. With two choices each they already make that many combinations.
pub const PART_MOST_SETS: usize = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartValue<T> {
    /// In millionths of the parameter's unit, as every number of a model is held (`units.rs`).
    Number(i64),
    Flag(bool),
    Text(T),
    /// What no parameter takes: a list, a number that the app cannot hold, or a formula that comes to nothing.
    Nothing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartKind {
    Number,
    Flag,
    Text,
}

/// One size or property of a part, as it is declared once every choice is made.
#[derive(Clone, Debug, PartialEq)]
pub struct PartParameter<T> {
    pub name: T,
    pub kind: PartKind,
    /// What the part gives it itself.
    pub own: PartValue<T>,
    /// Whether an instance may give it another value. The head that goes with a thread is not free, and nor is a choice.
    pub free: bool,
    pub least: Option<i64>,
    pub most: Option<i64>,
    /// Counted from `least`, or from nought where there is none.
    pub step: Option<i64>,
    /// The numbers there are, where not every one between the ends is.
    pub among: Option<Vec<i64>>,
}

/// A choice: a variant set of the datasheet, by the labels that people see.
#[derive(Clone, Debug, PartialEq)]
pub struct PartSet<T> {
    pub name: T,
    pub labels: Vec<PartValue<T>>,
    /// Which of them the part chooses itself. As large as their number where it chooses one that is not there.
    pub own: usize,
}

/// One label of each set in force, by its place among the labels: of the outer sets first, and then of those that they bring.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartChoice {
    at: [usize; PART_MOST_SETS],
    outer: usize,
    all: usize,
}

impl PartChoice {
    pub fn outer(&self) -> &[usize] {
        &self.at[..self.outer]
    }

    pub fn inner(&self) -> &[usize] {
        &self.at[self.outer..self.all]
    }
}

#[cfg(kani)]
impl PartChoice {
    /// Any place under four for each of at most two outer sets, and for those that `inner` says come with the first one's.
    pub fn any(outer: usize, inner: impl Fn(usize) -> usize) -> Self {
        let any = || usize::from(kani::any::<u8>() % 4);
        let mut choice = Self { at: [0; PART_MOST_SETS], outer, all: outer };
        let at = [any(), any(), any()];
        if outer > 0 {
            choice.all += inner(at[0]);
            choice.at[0] = at[0];
        }
        if outer > 1 {
            choice.at[1] = at[1];
        }
        if choice.all > outer {
            choice.at[outer] = at[2];
        }
        choice
    }
}

/// A datasheet whose sets may lie one inside another, one deep.
pub trait PartDatasheet<T: Clone> {
    /// The sets that are there whatever is chosen.
    fn outer(&self) -> &[PartSet<T>];
    /// The sets that come with a label of each outer set, in their order. None for a label that is not there.
    fn inner(&self, outer: &[usize]) -> &[PartSet<T>];
    /// What the part declares once every choice is made. The choices are among it, with their labels. Nothing for a combination
    /// that is not there.
    fn declared(&self, choice: &PartChoice) -> &[PartParameter<T>];
    /// Whether it has this set under any choice.
    fn has_set(&self, name: &T) -> bool;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartFaultKind {
    Unknown,
    WrongKind,
    Below,
    Above,
    NotAmong,
    NotFree,
    OffStep,
}

impl PartFaultKind {
    /// As the assistant and the cases of a part have it.
    pub fn word(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::WrongKind => "wrongKind",
            Self::Below => "below",
            Self::Above => "above",
            Self::NotAmong => "notAmong",
            Self::NotFree => "notFree",
            Self::OffStep => "offStep",
        }
    }
}

/// Why an instance is not built, by the name it is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartFault<T> {
    pub kind: PartFaultKind,
    pub name: T,
}

/// The number a file writes, as the app holds it. `None` for one that is not finite, or larger than a person can type
/// (`typed.rs`).
pub fn part_ticks(value: f64) -> Option<i64> {
    const MOST: f64 = 10_000_000.0;
    (-MOST < value && value < MOST).then(|| (value * TICKS as f64).round() as i64)
}

fn is_of<T>(value: &PartValue<T>, kind: PartKind) -> bool {
    matches!(
        (value, kind),
        (PartValue::Number(_), PartKind::Number) | (PartValue::Flag(_), PartKind::Flag) | (PartValue::Text(_), PartKind::Text)
    )
}

/// Whether a number is a whole number of steps from where they are counted. A step has to be above nought.
fn is_on_step(number: i64, step: i64, from: i64) -> bool {
    step > 0 && number.checked_sub(from).is_some_and(|far| far % step == 0)
}

/// Not `contains`, which goes through whole numbers in blocks, and the proofs with it.
fn is_among(among: &[i64], number: i64) -> bool {
    let mut is_there = false;
    for one in among {
        is_there |= *one == number;
    }
    is_there
}

/// What is wrong with a value for a parameter whose value is free.
fn misfits<T>(of: &PartParameter<T>, value: &PartValue<T>) -> [Option<PartFaultKind>; 4] {
    if !is_of(value, of.kind) {
        return [Some(PartFaultKind::WrongKind), None, None, None];
    }
    let PartValue::Number(number) = *value else { return [None; 4] };
    [
        of.least.is_some_and(|least| number < least).then_some(PartFaultKind::Below),
        of.most.is_some_and(|most| most < number).then_some(PartFaultKind::Above),
        of.among.as_ref().is_some_and(|among| !is_among(among, number)).then_some(PartFaultKind::NotAmong),
        of.step.is_some_and(|step| !is_on_step(number, step, of.least.unwrap_or(0))).then_some(PartFaultKind::OffStep),
    ]
}

fn faults_of<T: PartialEq>(of: &PartParameter<T>, value: &PartValue<T>) -> [Option<PartFaultKind>; 4] {
    if of.free || !is_of(value, of.kind) {
        misfits(of, value)
    } else {
        [(*value != of.own).then_some(PartFaultKind::NotFree), None, None, None]
    }
}

fn tell([a, b, c, d]: [Option<PartFaultKind>; 4], see: &mut impl FnMut(PartFaultKind)) {
    let mut told = |kind: Option<PartFaultKind>| if let Some(kind) = kind { see(kind) };
    told(a);
    told(b);
    told(c);
    told(d);
}

/// Every fault of some values, in their order. None means that every name is declared and every value fits.
pub fn part_check<T: Clone + PartialEq>(declared: &[PartParameter<T>], values: &[(T, PartValue<T>)], see: &mut impl FnMut(PartFault<T>)) {
    for (name, value) in values {
        let mut told = |kind| see(PartFault { kind, name: name.clone() });
        let mut is_known = false;
        for one in declared {
            if !is_known && one.name == *name {
                is_known = true;
                tell(faults_of(one, value), &mut told);
            }
        }
        if !is_known {
            told(PartFaultKind::Unknown);
        }
    }
}

fn given<'a, T: PartialEq>(name: &T, among: &'a [(T, PartValue<T>)]) -> Option<&'a PartValue<T>> {
    among.iter().find(|(one, _)| one == name).map(|(_, value)| value)
}

/// The place of what is picked for each set, or else of the part's own. A label that is not there has the place after the last.
fn choose<T: PartialEq>(sets: &[PartSet<T>], picks: &[(T, PartValue<T>)], at: &mut [usize]) {
    for (set, at) in sets.iter().zip(at) {
        *at = match given(&set.name, picks) {
            Some(label) => set.labels.iter().position(|one| one == label).unwrap_or(set.labels.len()),
            None => set.own,
        };
    }
}

/// The choice of every set in force: what an instance picked, or else the part's own.
pub fn part_chosen<T: Clone + PartialEq>(sheet: &impl PartDatasheet<T>, picks: &[(T, PartValue<T>)]) -> PartChoice {
    let mut choice = outermost(sheet);
    choose(sheet.outer(), picks, &mut choice.at[..choice.outer]);
    bring(sheet, &mut choice);
    let inner = sheet.inner(choice.outer());
    choose(inner, picks, &mut choice.at[choice.outer..choice.all]);
    choice
}

/// Every fault of one use of a part: of its `picks`, each a set and a label, and once those are good of its `values`. While
/// a choice is wrong, what the values are held against is not known.
///
/// A set that is there under another choice only is `NotAmong`, because there is nothing to choose from here. A choice is
/// never typed: it is declared with the label in force and is not free, so a value that is written for it has to be that label.
pub fn part_check_instance<T: Clone + PartialEq>(
    sheet: &impl PartDatasheet<T>,
    picks: &[(T, PartValue<T>)],
    values: &[(T, PartValue<T>)],
    see: &mut impl FnMut(PartFault<T>),
) {
    let choice = part_chosen(sheet, picks);
    let (outer, inner) = (sheet.outer(), sheet.inner(choice.outer()));
    let mut is_good = true;
    for (name, label) in picks {
        let kind = match outer.iter().chain(inner).find(|set| set.name == *name) {
            Some(set) if set.labels.contains(label) => continue,
            Some(_) => PartFaultKind::NotAmong,
            None if sheet.has_set(name) => PartFaultKind::NotAmong,
            None => PartFaultKind::Unknown,
        };
        is_good = false;
        see(PartFault { kind, name: name.clone() });
    }
    if !is_good {
        return;
    }
    part_check(sheet.declared(&choice), values, see);
}

/// The value that every parameter has in the end, which is all that a model, the list of parts and an order go by. `values`
/// have passed [`part_check_instance`].
pub fn part_resolved<T: Clone + PartialEq>(declared: &[PartParameter<T>], values: &[(T, PartValue<T>)], see: &mut impl FnMut(&T, &PartValue<T>)) {
    for one in declared {
        see(&one.name, given(&one.name, values).unwrap_or(&one.own));
    }
}

/// The numbers there are on both sides of one that is not among them, inside the ends that hold.
pub fn part_nearest<T>(of: &PartParameter<T>, number: i64) -> (Option<i64>, Option<i64>) {
    let (mut under, mut over) = (None, None);
    for one in of.among.iter().flatten().copied() {
        if of.least.is_some_and(|least| one < least) || of.most.is_some_and(|most| most < one) {
            continue;
        }
        if one <= number && under.is_none_or(|known| known < one) {
            under = Some(one);
        }
        if number <= one && over.is_none_or(|known| one < known) {
            over = Some(one);
        }
    }
    (under, over)
}

/// Why a datasheet does not get into a library.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartUnsound<T> {
    /// More combinations than [`PART_MOST_COMBINATIONS`].
    TooMany,
    /// Two sets or two parameters have this name.
    NamedTwice(T),
    /// Two choices of this set have one label.
    LabelledTwice(T),
    /// What this set chooses itself is not there.
    NoSuchChoice(T),
    /// The choice of this set is not declared as a parameter with the label in force.
    NotSaid(T),
    /// The value of the part's own does not fit.
    Misfit(T, PartFaultKind),
    /// One end without the other, or the least not under the most.
    Ends(T),
    /// The step is not above nought.
    Step(T),
    /// No number of the choices lies inside the ends.
    NoneInside(T),
}

fn outermost<T: Clone>(sheet: &impl PartDatasheet<T>) -> PartChoice {
    let outer = sheet.outer().len().min(PART_MOST_SETS);
    PartChoice { at: [0; PART_MOST_SETS], outer, all: outer }
}

/// Lets the sets in that come with the outer choices. The places after `all` are nought, which is the first label of each.
fn bring<T: Clone>(sheet: &impl PartDatasheet<T>, choice: &mut PartChoice) {
    choice.all = (choice.outer + sheet.inner(choice.outer()).len()).min(PART_MOST_SETS);
}

/// The first label of every set. A set without a label has a first one too, which is not there: so it is seen, and refused.
pub fn part_first_choice<T: Clone>(sheet: &impl PartDatasheet<T>) -> PartChoice {
    let mut choice = outermost(sheet);
    bring(sheet, &mut choice);
    choice
}

/// Goes on to the next label of the first set that has one, and back to the first label in those before it. `false` when all
/// had their last.
fn step<T>(sets: &[PartSet<T>], at: &mut [usize]) -> bool {
    for (set, at) in sets.iter().zip(at) {
        if *at + 1 < set.labels.len() {
            *at += 1;
            return true;
        }
        *at = 0;
    }
    false
}

/// The combination after this one: every one that there is comes once, from [`part_first_choice`] on.
pub fn part_next<T: Clone>(sheet: &impl PartDatasheet<T>, choice: &PartChoice) -> Option<PartChoice> {
    let mut next = *choice;
    if step(sheet.inner(choice.outer()), &mut next.at[choice.outer..choice.all]) {
        return Some(next);
    }
    if !step(sheet.outer(), &mut next.at[..choice.outer]) {
        return None;
    }
    bring(sheet, &mut next);
    Some(next)
}

/// Shows every combination of choices that is there. An answer of `false` means that there are too many, and some were not seen.
pub fn part_combinations<T: Clone>(sheet: &impl PartDatasheet<T>, see: &mut impl FnMut(&PartChoice)) -> bool {
    let mut choice = part_first_choice(sheet);
    for _ in 0..PART_MOST_COMBINATIONS {
        see(&choice);
        match part_next(sheet, &choice) {
            Some(next) => choice = next,
            None => return true,
        }
    }
    false
}

/// What is wrong with some sets that are in force together with those `before`.
pub fn part_sets_sound<T: Clone + PartialEq>(before: &[PartSet<T>], sets: &[PartSet<T>], see: &mut impl FnMut(PartUnsound<T>)) {
    for (at, set) in sets.iter().enumerate() {
        let is_same = |one: &PartSet<T>| one.name == set.name;
        if before.iter().any(is_same) || sets[..at].iter().any(is_same) {
            see(PartUnsound::NamedTwice(set.name.clone()));
        }
        if set.labels.iter().enumerate().any(|(at, label)| set.labels[..at].iter().any(|one| one == label)) {
            see(PartUnsound::LabelledTwice(set.name.clone()));
        }
        if set.own >= set.labels.len() {
            see(PartUnsound::NoSuchChoice(set.name.clone()));
        }
    }
}

/// What is wrong with what a part declares under one combination of its choices.
pub fn part_unsound<T: Clone + PartialEq>(declared: &[PartParameter<T>], see: &mut impl FnMut(PartUnsound<T>)) {
    for (at, one) in declared.iter().enumerate() {
        let name = || one.name.clone();
        if declared[..at].iter().any(|other| other.name == one.name) {
            see(PartUnsound::NamedTwice(name()));
        }
        tell(misfits(one, &one.own), &mut |kind| see(PartUnsound::Misfit(name(), kind)));
        match (one.least, one.most) {
            (None, None) => {}
            (Some(least), Some(most)) if least < most => {}
            _ => see(PartUnsound::Ends(name())),
        }
        if one.step.is_some_and(|step| step <= 0) {
            see(PartUnsound::Step(name()));
        }
        let is_inside = |number: &i64| one.least.is_none_or(|least| least <= *number) && one.most.is_none_or(|most| *number <= most);
        if one.among.as_ref().is_some_and(|among| !among.iter().any(is_inside)) {
            see(PartUnsound::NoneInside(name()));
        }
    }
}

/// What is wrong with a datasheet under one combination of its choices. What is so under others too is told under the first.
pub fn part_unsound_at<T: Clone + PartialEq>(sheet: &impl PartDatasheet<T>, choice: &PartChoice, see: &mut impl FnMut(PartUnsound<T>)) {
    let (outer, inner) = (sheet.outer(), sheet.inner(choice.outer()));
    let is_first = |at: &[usize]| at.iter().all(|at| *at == 0);
    if is_first(choice.inner()) {
        if is_first(choice.outer()) {
            part_sets_sound(&[], outer, see);
        }
        part_sets_sound(outer, inner, see);
    }
    if outer.len() + inner.len() > PART_MOST_SETS {
        see(PartUnsound::TooMany);
    }
    let declared = sheet.declared(choice);
    for (sets, at) in [(outer, choice.outer()), (inner, choice.inner())] {
        for (set, at) in sets.iter().zip(at) {
            let label = set.labels.get(*at);
            if !declared.iter().any(|one| one.name == set.name && !one.free && Some(&one.own) == label) {
                see(PartUnsound::NotSaid(set.name.clone()));
            }
        }
    }
    part_unsound(declared, see);
}

/// Whether a datasheet may be in a library: every combination of its choices that is there is sound. Says what is wrong
/// under which. What it does not look at is what one combination cannot show (`warehouse/datasheet.rs`).
pub fn part_admit<T: Clone + PartialEq>(sheet: &impl PartDatasheet<T>, see: &mut impl FnMut(&PartChoice, PartUnsound<T>)) -> bool {
    let mut is_sound = true;
    let all = part_combinations(sheet, &mut |choice| {
        part_unsound_at(sheet, choice, &mut |what| {
            is_sound = false;
            see(choice, what);
        });
    });
    if !all {
        see(&part_first_choice(sheet), PartUnsound::TooMany);
    }
    is_sound && all
}

/// The pieces of a text such as `ISO 4762 - {thread} x {length}`, in order: as it stands, or the name of a place. The
/// answer is whether every brace has its other one and `is_place` knows every name.
pub fn part_designation<'a>(text: &'a [u8], is_place: impl Fn(&[u8]) -> bool, see: &mut impl FnMut(PartPiece<'a>)) -> bool {
    // Where the words begin that were not told yet, and where the name begins between the braces.
    let (mut from, mut open) = (0, None);
    for (at, byte) in text.iter().enumerate() {
        match (byte, open) {
            (b'{', None) => {
                if from < at {
                    see(PartPiece::Words(&text[from..at]));
                }
                open = Some(at + 1);
            }
            (b'}', Some(name)) => {
                if !is_place(&text[name..at]) {
                    return false;
                }
                see(PartPiece::Place(&text[name..at]));
                (from, open) = (at + 1, None);
            }
            (b'{' | b'}', _) => return false,
            _ => {}
        }
    }
    if open.is_none() && from < text.len() {
        see(PartPiece::Words(&text[from..]));
    }
    open.is_none()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartPiece<'a> {
    Words(&'a [u8]),
    Place(&'a [u8]),
}

/// Whether a parameter may be called this: a name in TypeScript and in OpenSCAD, and a word of neither.
pub fn part_parameter_ok(name: &[u8]) -> bool {
    name.first().is_some_and(u8::is_ascii_alphabetic)
        && name.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
        && !is_reserved(name)
}

/// The words of JavaScript that no variable can have, and those of OpenSCAD.
fn is_reserved(name: &[u8]) -> bool {
    matches!(
        name,
        b"arguments" | b"assert" | b"await" | b"break" | b"case" | b"catch" | b"class" | b"const" | b"continue"
            | b"debugger" | b"default" | b"delete" | b"do" | b"each" | b"echo" | b"else" | b"enum" | b"eval" | b"export"
            | b"extends" | b"false" | b"finally" | b"for" | b"function" | b"if" | b"implements" | b"import" | b"in"
            | b"include" | b"instanceof" | b"interface" | b"let" | b"module" | b"new" | b"null" | b"package" | b"private"
            | b"protected" | b"public" | b"return" | b"static" | b"super" | b"switch" | b"this" | b"throw" | b"true"
            | b"try" | b"typeof" | b"undef" | b"undefined" | b"use" | b"var" | b"void" | b"while" | b"with" | b"yield"
            | b"NaN" | b"Infinity"
    )
}

/// Whether a datasheet may say this of how the part is made: a way of the app, or `code` for a package without a shape (D730).
pub fn part_made_ok(word: &str) -> bool {
    word == PART_CODE || PartWay::named(word).is_some()
}

/// A package that only others read.
pub const PART_CODE: &str = "code";

/// Whether what a model says of one of its values is what the datasheet says: the same unit and the same first value
/// (D715). `written` is the unit that stands round the value in the model, whose number is in `inside` already: a model
/// counts in millimetres, however a length is written (D473).
pub fn part_model_agrees<T: Clone + PartialEq>(
    (unit, own): (Option<ModelUnit>, &PartValue<T>),
    (written, inside, first): (Option<ModelUnit>, Option<ModelUnit>, &PartValue<T>),
) -> bool {
    unit == written && part_for_model(unit, inside, own).is_some_and(|value| value == *first)
}

/// A value of the datasheet as the model counts it. `None` where it cannot be: an angle for a length, or too large a number.
pub fn part_for_model<T: Clone>(unit: Option<ModelUnit>, inside: Option<ModelUnit>, value: &PartValue<T>) -> Option<PartValue<T>> {
    Some(match (value, unit, inside) {
        (PartValue::Number(ticks), Some(from), Some(to)) => PartValue::Number(converted(*ticks, TICKS, from, to)?),
        (other, ..) => other.clone(),
    })
}
