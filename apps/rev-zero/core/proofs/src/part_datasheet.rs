//! The check of what a part is given. Names and texts are letters here: the rules only ever compare them.
//!
//! That the check is right for any number of parameters is in `specs/warehouse-lean` (`check_names_exactly`,
//! `checkNested_accepts_iff`, `admitNested_iff`). Each harness says the bound it has.

use crate::protocol::units::ModelUnit;
use crate::protocol::{
    PartChoice, PartDatasheet, PartFault, PartFaultKind, PartKind, PartParameter, PartPiece, PartSet, PartUnsound, PartValue, part_admit,
    part_check, part_check_instance, part_combinations, part_designation, part_first_choice, part_model_agrees, part_nearest, part_next, part_parameter_ok,
    part_resolved, part_sets_sound, part_unsound, part_unsound_at,
};
use PartFaultKind::*;

type Value = PartValue<u8>;
type Parameter = PartParameter<u8>;
type Set = PartSet<u8>;

fn any_value() -> Value {
    match crate::any_below(4) {
        0 => PartValue::Number(i64::from(kani::any::<i8>())),
        1 => PartValue::Flag(kani::any()),
        2 => PartValue::Text(crate::any_below(3) as u8),
        _ => PartValue::Nothing,
    }
}

fn perhaps(value: i8) -> Option<i64> {
    kani::any::<bool>().then_some(i64::from(value))
}

/// Any declaration there can be, a senseless one among them. At most two numbers to choose from.
fn any_parameter(name: u8) -> Parameter {
    let kind = [PartKind::Number, PartKind::Flag, PartKind::Text][crate::any_below(3)];
    let among = match crate::any_below(3) {
        0 => None,
        1 => Some(vec![i64::from(kani::any::<i8>())]),
        _ => Some(vec![i64::from(kani::any::<i8>()), i64::from(kani::any::<i8>())]),
    };
    let (least, most, step) = (perhaps(kani::any()), perhaps(kani::any()), perhaps(kani::any()));
    PartParameter { name, kind, own: any_value(), free: kani::any(), least, most, step, among }
}

fn right_kind(of: &Parameter, value: &Value) -> bool {
    match value {
        PartValue::Number(_) => of.kind == PartKind::Number,
        PartValue::Flag(_) => of.kind == PartKind::Flag,
        PartValue::Text(_) => of.kind == PartKind::Text,
        PartValue::Nothing => false,
    }
}

/// `Fits` of `Warehouse.lean`, said again without the checker.
fn fits(of: &Parameter, value: &Value) -> bool {
    if !right_kind(of, value) {
        return false;
    }
    if !of.free {
        return *value == of.own;
    }
    let PartValue::Number(n) = *value else { return true };
    let too_low = matches!(of.least, Some(least) if n < least);
    let too_high = matches!(of.most, Some(most) if n > most);
    let outside = matches!(&of.among, Some(among) if among.iter().all(|one| *one != n));
    let off = matches!(of.step, Some(step) if step <= 0 || (n - of.least.unwrap_or(0)) % step != 0);
    !too_low && !too_high && !outside && !off
}

/// Whether this one fault is one that the value has.
fn is_wrong(of: &Parameter, value: &Value, kind: PartFaultKind) -> bool {
    let number = if let PartValue::Number(n) = *value { Some(n) } else { None };
    let has = right_kind(of, value);
    match kind {
        Unknown => false,
        WrongKind => !has,
        NotFree => has && !of.free && *value != of.own,
        Below => has && of.free && matches!((number, of.least), (Some(n), Some(least)) if n < least),
        Above => has && of.free && matches!((number, of.most), (Some(n), Some(most)) if n > most),
        NotAmong => has && of.free && matches!((number, &of.among), (Some(n), Some(among)) if !among.contains(&n)),
        OffStep => has && of.free && matches!((number, of.step), (Some(n), Some(step)) if step <= 0 || (n - of.least.unwrap_or(0)) % step != 0),
    }
}

/// For any declaration and any value: a fault is told exactly when it is one, once, and none is told exactly when the value
/// fits. Numbers are bytes with a sign.
#[kani::proof]
#[kani::unwind(9)]
fn a_value_has_the_faults_it_has() {
    let (one, value) = (any_parameter(0), any_value());
    let mut told = [0_u8; 7];
    part_check(std::slice::from_ref(&one), &[(0, value)], &mut |fault| told[fault.kind as usize] += 1);
    for kind in [Unknown, WrongKind, Below, Above, NotAmong, NotFree, OffStep] {
        assert!(told[kind as usize] == u8::from(is_wrong(&one, &value, kind)));
    }
    assert!((told == [0; 7]) == fits(&one, &value));
}

/// Stands for the rule of one value, which `a_value_has_the_faults_it_has` proves for any declaration: here a number that is under
/// `least` is wrong twice over, a value of another kind once, and nothing else is.
pub(crate) fn low_is_wrong<T>(of: &PartParameter<T>, value: &PartValue<T>) -> [Option<PartFaultKind>; 4] {
    match (value, of.kind, of.least) {
        (PartValue::Number(n), PartKind::Number, Some(least)) if *n < least => [Some(Below), None, Some(NotAmong), None],
        (PartValue::Number(_), PartKind::Number, _) | (PartValue::Text(_), PartKind::Text, _) => [None; 4],
        _ => [Some(WrongKind), None, None, None],
    }
}

/// For at most four declared parameters and four values over their names and one more: accepted exactly when every name is
/// declared and its value fits, which for a choice is the label in force, and every fault names a value that was supplied.
#[kani::proof]
#[kani::stub(crate::protocol::part_datasheet::misfits, low_is_wrong)]
#[kani::unwind(6)]
fn a_supply_is_accepted_when_all_of_it_fits() {
    let least: [i64; 4] = [0; 4].map(|_: i64| crate::any_below(4) as i64);
    let one = |name: u8| PartParameter { free: true, least: Some(least[usize::from(name)]), ..plain(name, number(0)) };
    // The first is a choice, with the label in force.
    let label = crate::any_below(4) as i64;
    let declared = [plain(0, number(label)), one(1), one(2), one(3)];
    let declared = &declared[..=crate::any_below(4)];
    let any_one = || (crate::any_below(5) as u8, number(crate::any_below(4) as i64));
    let values = [any_one(), any_one(), any_one(), any_one()];
    let values = &values[..=crate::any_below(4)];
    let (mut faults, which, mut one) = (0, kani::any::<u8>(), None);
    part_check(declared, values, &mut |fault| {
        if faults == which {
            one = Some(fault);
        }
        faults += 1;
    });
    // Whichever fault it is.
    if let Some(fault) = one {
        assert!(values.iter().any(|(name, _)| *name == fault.name));
        assert!((fault.kind == Unknown) == (usize::from(fault.name) >= declared.len()));
    }
    let is_good = |(name, value): &(u8, Value)| match (*name, value) {
        (0, _) => *value == number(label),
        (_, PartValue::Number(n)) => usize::from(*name) < declared.len() && *n >= least[usize::from(*name)],
        _ => false,
    };
    assert!((faults == 0) == values.iter().all(is_good));
}

fn plain(name: u8, own: Value) -> Parameter {
    let kind = if matches!(own, PartValue::Number(_)) { PartKind::Number } else { PartKind::Text };
    PartParameter { name, kind, own, free: false, least: None, most: None, step: None, among: None }
}

/// A set of at most three labels, 0 to 2, that may choose one that is not there.
fn any_set(name: u8) -> Set {
    let mut labels = vec![text(0), text(1), text(2)];
    labels.truncate(crate::any_below(4));
    PartSet { name, own: crate::any_below(4), labels }
}

/// The choices of what `warehouse-lean/Nested.lean` calls a datasheet: at most two outer sets, 0 and 1, and for each label of
/// the first of them at most one inner set, 2.
struct Sheet {
    outer: [Set; 2],
    outers: usize,
    inner: [[Set; 1]; 3],
    has_inner: [bool; 3],
}

impl Sheet {
    fn inner_of(&self, first: usize) -> &[Set] {
        if self.outers > 0 && first < 3 && self.has_inner[first] { &self.inner[first] } else { &[] }
    }
}

impl PartDatasheet<u8> for Sheet {
    fn outer(&self) -> &[Set] {
        &self.outer[..self.outers]
    }

    fn inner(&self, outer: &[usize]) -> &[Set] {
        if let Some(first) = outer.first() { self.inner_of(*first) } else { &[] }
    }

    fn declared(&self, _: &PartChoice) -> &[Parameter] {
        &[]
    }

    fn has_set(&self, _: &u8) -> bool {
        false
    }
}

/// The same datasheet, seen at one combination: `inner` is the set that comes with the label `at[0]`, if one does, and
/// `declared` what is declared there. Whoever asks for another combination is wrong. Beside the choices it has one size, 3, which
/// fits where it is not under 1.
struct Here {
    outer: [Set; 2],
    outers: usize,
    inner: [Set; 1],
    has_inner: bool,
    /// Whether the set 2 comes with another label of the first set.
    has_elsewhere: bool,
    at: [usize; 3],
    /// The choice 1, the choice 0, the size and the choice 2.
    declared: [Parameter; 4],
}

impl Here {
    fn any(outers: usize, has_inner: bool) -> Self {
        let at = [crate::any_below(3), crate::any_below(3), crate::any_below(3)];
        let size = PartParameter { free: true, least: Some(1), most: Some(3), ..plain(3, number(crate::any_below(4) as i64)) };
        Self {
            outer: [any_set(0), any_set(1)],
            outers,
            inner: [any_set(2)],
            has_inner,
            has_elsewhere: kani::any(),
            at,
            declared: [plain(1, text(at[1] as u8)), plain(0, text(at[0] as u8)), size, plain(2, text(at[2] as u8))],
        }
    }

    fn inner_here(&self) -> &[Set] {
        if self.has_inner { &self.inner } else { &[] }
    }
}

impl PartDatasheet<u8> for Here {
    fn outer(&self) -> &[Set] {
        &self.outer[..self.outers]
    }

    fn inner(&self, outer: &[usize]) -> &[Set] {
        assert!(outer.first().is_none_or(|first| *first == self.at[0] || *first == self.outer[0].labels.len()));
        if outer.first() == Some(&self.at[0]) { self.inner_here() } else { &[] }
    }

    fn declared(&self, choice: &PartChoice) -> &[Parameter] {
        let is = |at: &[usize], n: usize, want: usize| at.get(n).is_none_or(|at| *at == want);
        assert!(is(choice.outer(), 0, self.at[0]) && is(choice.outer(), 1, self.at[1]) && is(choice.inner(), 0, self.at[2]));
        &self.declared[2 - self.outers..3 + choice.inner().len()]
    }

    fn has_set(&self, name: &u8) -> bool {
        usize::from(*name) < self.outers || *name == 2 && self.outers > 0 && (self.has_inner || self.has_elsewhere)
    }
}

/// Where a combination stands among all, and whether it is one: a place for each set in force, and each a label of it. The
/// places count like the digits of a number, so that two with one rank are the same.
fn rank(sheet: &Sheet, choice: &PartChoice) -> (usize, bool) {
    let (outer, inner) = (choice.outer(), choice.inner());
    let is_label = |set: &Set, at: usize| at == 0 || at < set.labels.len();
    let (mut rank, mut is_one) = (0, outer.len() == sheet.outers);
    if let [_, last] = outer {
        rank += 9 * last;
        is_one &= is_label(&sheet.outer[1], *last);
    }
    if let Some(first) = outer.first() {
        rank += 3 * first;
        is_one &= is_label(&sheet.outer[0], *first);
    }
    let sets = sheet.inner_of(outer.first().copied().unwrap_or(0));
    is_one &= inner.len() == sets.len();
    if let (Some(at), Some(set)) = (inner.first(), sets.first()) {
        rank += at;
        is_one &= is_label(set, *at);
    }
    (rank, is_one)
}

/// For at most two outer sets of at most three choices, and at most one inner set of at most three under each: every combination
/// that is there is seen once, and no other. By induction: the walk begins at the first, each step goes to one that is further
/// on with none between the two, and it ends only where none is further on.
#[kani::proof]
#[kani::unwind(5)]
fn every_combination_is_seen_once() {
    let sheet = Sheet {
        outer: [any_set(0), any_set(1)],
        outers: crate::any_below(3),
        inner: [[any_set(2)], [any_set(2)], [any_set(2)]],
        has_inner: kani::any(),
    };
    // Any combination there is, wherever the walk may be, and any other.
    let any_one = || PartChoice::any(sheet.outers, |first| sheet.inner_of(first).len());
    let (now, other) = (any_one(), any_one());
    let ((here, is_here), (there, is_there)) = (rank(&sheet, &now), rank(&sheet, &other));
    kani::assume(is_here && is_there);

    let first = part_first_choice(&sheet);
    assert!(rank(&sheet, &first) == (0, true));
    match part_next(&sheet, &now) {
        Some(next) => {
            let (further, is_one) = rank(&sheet, &next);
            assert!(is_one && here < further);
            assert!(there <= here || further <= there);
        }
        None => assert!(there <= here),
    }
}

/// Stands for the rule of the sets themselves, which `the_sets_are_sound` proves: where no two have a name or a label in common,
/// as in `Here`, a set is wrong only when it chooses what it does not have.
fn own_is_wrong<T: Clone + PartialEq>(_: &[PartSet<T>], sets: &[PartSet<T>], see: &mut impl FnMut(PartUnsound<T>)) {
    for set in sets {
        if set.own >= set.labels.len() {
            see(PartUnsound::NoSuchChoice(set.name.clone()));
        }
    }
}

/// For a set of at most three labels beside another and inside a third, each with any name: it is refused exactly when a name or
/// a label is there twice, or its own choice is not there.
#[kani::proof]
#[kani::unwind(5)]
fn the_sets_are_sound() {
    let any_one = || PartSet { name: crate::any_below(4) as u8, labels: vec![text(kani::any()), text(kani::any())], own: 0 };
    let (before, first) = ([any_one()], any_one());
    let labels: [u8; 3] = kani::any();
    let mut last = PartSet { name: crate::any_below(4) as u8, labels: labels.iter().map(|label| text(*label)).collect(), own: crate::any_below(4) };
    let count = crate::any_below(4);
    last.labels.truncate(count);
    let (named, own) = (last.name, last.own);
    let (mut is_sound, mut told) = (true, [false; 3]);
    let sets = [first, last];
    part_sets_sound(&before, &sets, &mut |what| {
        is_sound = false;
        match what {
            PartUnsound::NamedTwice(name) => told[0] |= name == named,
            PartUnsound::LabelledTwice(name) => told[1] |= name == named,
            PartUnsound::NoSuchChoice(name) => told[2] |= name == named,
            _ => assert!(false),
        }
    });
    let others = [&before[0], &sets[0]];
    let twice = |one: &Set| one.labels[0] == one.labels[1];
    let is_named = others[0].name == named || others[1].name == named;
    let is_labelled = count > 1 && labels[0] == labels[1] || count > 2 && (labels[2] == labels[0] || labels[2] == labels[1]);
    assert!(is_sound == !(is_named || is_labelled || own >= count || others[0].name == others[1].name || twice(others[1])));
    assert!(is_sound || told[0] || told[1] || told[2] || others[0].name == others[1].name || twice(others[1]));
    assert!(!is_named || told[0]);
    assert!(!is_labelled || told[1]);
    assert!(own < count || told[2]);
}

/// At the same bound, for any combination there is: it is refused exactly when the size does not fit there or, where it is the
/// first with a set, that set chooses what it does not have. [`part_admit`] takes what every combination takes.
fn a_datasheet_is_admitted_when_this_combination_is_sound(outers: usize, has_inner: bool) {
    let sheet = Here::any(outers, has_inner);
    let choice = PartChoice::any(sheet.outers, |_| sheet.inner_here().len());
    let is_label = |set: &Set, at: usize| at == 0 || at < set.labels.len();
    for (n, at) in choice.outer().iter().enumerate() {
        kani::assume(*at == sheet.at[n] && is_label(&sheet.outer[n], *at));
    }
    for at in choice.inner() {
        kani::assume(*at == sheet.at[2] && is_label(&sheet.inner[0], *at));
    }
    let mut is_sound = true;
    part_unsound_at(&sheet, &choice, &mut |_| is_sound = false);

    let has = |set: &Set, at: usize| at < set.labels.len();
    let mut good = matches!(sheet.declared[2].own, PartValue::Number(1..));
    let is_first = choice.outer().iter().all(|at| *at == 0);
    for (set, at) in sheet.outer().iter().zip(choice.outer()) {
        good &= has(set, *at) && (!is_first || choice.inner().iter().any(|at| *at != 0) || has(set, set.own));
    }
    for (set, at) in sheet.inner_here().iter().zip(choice.inner()) {
        good &= has(set, *at) && (*at != 0 || has(set, set.own));
    }
    assert!(is_sound == good);
}

/// The same with the picks of an instance. Any datasheet as above whose sets choose what they have, and at most two picks:
/// accepted exactly when each is a label of a set in force. `Here` sees to it that the values are then held against what is
/// declared under those very picks; that this is done right is `a_supply_is_accepted_when_all_of_it_fits`.
fn an_instance_is_accepted_when_it_is_good(outers: usize, has_inner: bool) {
    let sheet = Here::any(outers, has_inner);
    let any_one = || (crate::any_below(4) as u8, text(crate::any_below(4) as u8));
    let picks = [any_one(), any_one()];
    let picks = &picks[..crate::any_below(3)];
    // What is in force of a set: the first pick for it, or its own. It is a label that the set has, or 3.
    let place = |set: &Set| {
        kani::assume(set.own < set.labels.len());
        match picks.iter().find(|(name, _)| *name == set.name) {
            Some((_, PartValue::Text(label))) if usize::from(*label) < set.labels.len() => usize::from(*label),
            Some(_) => 3,
            None => set.own,
        }
    };
    let places = [place(&sheet.outer[0]), place(&sheet.outer[1]), place(&sheet.inner[0])];
    // The combination that is looked at is the one of this instance.
    for n in 0..3 {
        kani::assume(places[n] == sheet.at[n] || places[n] == 3);
    }
    let counts = [sheet.outer[0].labels.len(), sheet.outer[1].labels.len(), sheet.inner[0].labels.len()];
    let has_inner = places[0] < 3 && has_inner;
    let is_in_force = |name: u8| usize::from(name) < outers || name == 2 && has_inner;
    let is_label = |(name, label): &(u8, Value)| {
        is_in_force(*name) && matches!(label, PartValue::Text(at) if usize::from(*at) < counts[usize::from(*name)])
    };
    let mut faults = 0;
    part_check_instance(&sheet, picks, &[], &mut |fault| {
        faults += 1;
        // Of a choice that is made elsewhere it is said that there is nothing to choose from here.
        assert!((fault.kind == Unknown) == !sheet.has_set(&fault.name));
    });
    assert!((faults == 0) == picks.iter().all(is_label));
}

/// The two rules above for each number of sets there can be, one after the other, so that a proof knows where each set lies.
macro_rules! with_sets {
    ($($name:ident: $outers:literal, $has_inner:literal;)*) => {$(
        mod $name {
            #[kani::proof]
            #[kani::stub(crate::protocol::part_datasheet::misfits, super::low_is_wrong)]
            #[kani::stub(crate::protocol::part_datasheet::part_sets_sound, super::own_is_wrong)]
            #[kani::unwind(5)]
            fn a_datasheet_is_admitted() {
                super::a_datasheet_is_admitted_when_this_combination_is_sound($outers, $has_inner);
            }

            #[kani::proof]
            #[kani::stub(crate::protocol::part_datasheet::misfits, super::low_is_wrong)]
            #[kani::unwind(5)]
            fn an_instance_is_accepted() {
                super::an_instance_is_accepted_when_it_is_good($outers, $has_inner);
            }
        }
    )*};
}
with_sets! {
    without_a_set: 0, false;
    with_one_set: 1, false;
    with_one_set_and_one_inside: 1, true;
    with_two_sets: 2, false;
    with_two_sets_and_one_inside: 2, true;
}

const fn number(n: i64) -> Value {
    PartValue::Number(n)
}

const fn text(n: u8) -> Value {
    PartValue::Text(n)
}

const THREAD: u8 = 10;
const LENGTH: u8 = 11;
const HEAD: u8 = 12;
/// A label for `M3`, for `M4`, and so on. A word that is none has another number.
const M3: u8 = 3;
const M4: u8 = 4;

/// The bolt of `Datasheet.lean`, in thousandths of a millimetre.
struct Bolt([Set; 1], [[Parameter; 3]; 2]);

fn bolt() -> Bolt {
    let declared = |thread, least, most, head| {
        let series = vec![5_000, 6_000, 8_000, 10_000, 12_000, 16_000, 20_000, 25_000, 30_000, 35_000, 40_000];
        let length = PartParameter { free: true, least: Some(least), most: Some(most), among: Some(series), ..plain(LENGTH, number(12_000)) };
        [plain(THREAD, text(thread)), length, plain(HEAD, number(head))]
    };
    let sets = [PartSet { name: THREAD, labels: vec![text(M3), text(M4)], own: 0 }];
    Bolt(sets, [declared(M3, 5_000, 30_000, 5_500), declared(M4, 6_000, 40_000, 7_000)])
}

impl PartDatasheet<u8> for Bolt {
    fn outer(&self) -> &[Set] {
        &self.0
    }

    fn inner(&self, _: &[usize]) -> &[Set] {
        &[]
    }

    fn declared(&self, choice: &PartChoice) -> &[Parameter] {
        &self.1[choice.outer()[0]]
    }

    fn has_set(&self, name: &u8) -> bool {
        *name == THREAD
    }
}

/// The faults are these, in this order, and no more.
fn says(sheet: &impl PartDatasheet<u8>, picks: &[(u8, Value)], values: &[(u8, Value)], faults: &[(PartFaultKind, u8)]) -> bool {
    let (mut at, mut same) = (0, true);
    part_check_instance(sheet, picks, values, &mut |PartFault { kind, name }| {
        same &= faults.get(at) == Some(&(kind, name));
        at += 1;
    });
    same && at == faults.len()
}

/// The worked lines of `Datasheet.lean`, by their names there.
#[kani::proof]
#[kani::unwind(13)]
fn the_bolt_of_the_datasheet() {
    let bolt = bolt();
    let (m3, m4) = ((THREAD, text(M3)), (THREAD, text(M4)));
    assert!(part_admit(&bolt, &mut |_, _| {})); // bolt_admitted
    assert!(says(&bolt, &[], &[], &[])); // bolt_as_it_is
    assert!(says(&bolt, &[m4], &[(LENGTH, number(16_000))], &[])); // bolt_m4_by_16
    assert!(says(&bolt, &[m4], &[(LENGTH, number(35_000))], &[])); // bolt_m4_by_35
    assert!(says(&bolt, &[m3], &[(LENGTH, number(35_000))], &[(Above, LENGTH)])); // bolt_m3_by_35
    assert!(says(&bolt, &[(THREAD, text(7))], &[], &[(NotAmong, THREAD)])); // bolt_no_such_thread
    assert!(says(&bolt, &[(20, text(M3))], &[], &[(Unknown, 20)])); // bolt_no_such_set
    assert!(says(&bolt, &[], &[(21, number(12_000))], &[(Unknown, 21)])); // bolt_no_such_name
    assert!(says(&bolt, &[], &[(LENGTH, text(0))], &[(WrongKind, LENGTH)])); // bolt_wrong_kind
    assert!(says(&bolt, &[], &[(LENGTH, number(13_000))], &[(NotAmong, LENGTH)])); // bolt_not_in_series
}

#[kani::proof]
#[kani::unwind(13)]
fn the_bolt_of_the_datasheet_with_more_faults() {
    let bolt = bolt();
    let (m3, m4) = ((THREAD, text(M3)), (THREAD, text(M4)));
    assert!(says(&bolt, &[], &[(LENGTH, number(4_000))], &[(Below, LENGTH), (NotAmong, LENGTH)])); // bolt_too_short
    assert!(says(&bolt, &[], &[(HEAD, number(9_000))], &[(NotFree, HEAD)])); // bolt_head_is_fixed
    assert!(says(&bolt, &[], &[(21, number(12_000)), (HEAD, number(9_000))], &[(Unknown, 21), (NotFree, HEAD)])); // bolt_two_faults
    assert!(says(&bolt, &[m3], &[m4], &[(NotFree, THREAD)])); // label_against_selection
    assert!(says(&bolt, &[], &[m4], &[(NotFree, THREAD)])); // label_without_selection
    assert!(says(&bolt, &[m4], &[m4, (LENGTH, number(16_000))], &[])); // label_restated
    // The numbers on both sides of 14 are named with it, and those the ends leave out are not.
    let declared = &bolt.1[0];
    assert!(part_nearest(&declared[1], 14_000) == (Some(12_000), Some(16_000)));
    assert!(part_nearest(&declared[1], 35_000) == (Some(30_000), None));
}

/// The insert of `Nested.lean`: 0 is short, 1 standard and 2 long. And a switch, as in `switch_restated`.
struct Insert {
    thread: [Set; 1],
    length: [[Set; 1]; 2],
    declared: [[[Parameter; 3]; 2]; 2],
}

const M2: u8 = 2;

impl PartDatasheet<u8> for Insert {
    fn outer(&self) -> &[Set] {
        &self.thread
    }

    fn inner(&self, outer: &[usize]) -> &[Set] {
        if let [at @ (0 | 1)] = outer { &self.length[*at] } else { &[] }
    }

    fn declared(&self, choice: &PartChoice) -> &[Parameter] {
        &self.declared[choice.outer()[0]][choice.inner()[0]]
    }

    fn has_set(&self, name: &u8) -> bool {
        matches!(*name, THREAD | LENGTH)
    }
}

fn insert() -> Insert {
    let declared = |thread, length, long| [plain(THREAD, text(thread)), plain(LENGTH, text(length)), plain(HEAD, number(long))];
    Insert {
        thread: [PartSet { name: THREAD, labels: vec![text(M2), text(M3)], own: 1 }],
        length: [
            [PartSet { name: LENGTH, labels: vec![text(0), text(1)], own: 1 }],
            [PartSet { name: LENGTH, labels: vec![text(1), text(2)], own: 0 }],
        ],
        declared: [[declared(M2, 0, 3_000), declared(M2, 1, 4_000)], [declared(M3, 1, 5_700), declared(M3, 2, 8_000)]],
    }
}

/// The worked line `insert_admitted` of `Nested.lean`, a combination at a time. Its four are counted below.
fn a_combination_of_the_insert_is_sound(at: usize) {
    let insert = insert();
    let mut choice = part_first_choice(&insert);
    for _ in 0..at {
        choice = part_next(&insert, &choice).unwrap();
    }
    let mut is_sound = true;
    part_unsound_at(&insert, &choice, &mut |_| is_sound = false);
    assert!(is_sound);
    std::mem::forget(insert);
}

macro_rules! of_the_insert {
    ($($name:ident: $at:literal;)*) => {$(
        #[kani::proof]
        #[kani::stub(crate::protocol::part_datasheet::misfits, low_is_wrong)]
        #[kani::unwind(5)]
        fn $name() {
            a_combination_of_the_insert_is_sound($at);
        }
    )*};
}
of_the_insert! {
    the_insert_is_sound_at_first: 0;
    the_insert_is_sound_at_the_second: 1;
    the_insert_is_sound_at_the_third: 2;
    the_insert_is_sound_at_the_last: 3;
}

/// The worked lines of `Nested.lean`, by their names there.
#[kani::proof]
#[kani::unwind(12)]
fn the_insert_of_the_nested_datasheet() {
    let insert = insert();
    let mut count = 0;
    assert!(part_combinations(&insert, &mut |_| count += 1) && count == 4); // insert_has_four
    let m2 = (THREAD, text(M2));
    assert!(says(&insert, &[], &[], &[])); // insert_as_it_is
    assert!(says(&insert, &[m2, (LENGTH, text(0))], &[], &[])); // insert_m2_short
    assert!(says(&insert, &[m2, (LENGTH, text(2))], &[], &[(NotAmong, LENGTH)])); // insert_m2_long
    assert!(says(&insert, &[(LENGTH, text(0))], &[], &[(NotAmong, LENGTH)])); // insert_m3_short
    assert!(says(&insert, &[(LENGTH, text(99))], &[], &[(NotAmong, LENGTH)])); // insert_empty_choice
}

#[kani::proof]
#[kani::unwind(12)]
fn the_teeth_of_the_nested_datasheet() {
    let teeth = [PartParameter { free: true, least: Some(12_000_000), most: Some(80_000_000), step: Some(1_000_000), ..plain(0, number(20_000_000)) }];
    let mut told = None;
    part_check(&teeth, &[(0, number(36_000_000))], &mut |fault| told = Some(fault)); // teeth_whole
    assert!(told.is_none());
    part_check(&teeth, &[(0, number(20_500_000))], &mut |fault| told = Some(fault)); // teeth_and_a_half
    assert!(told == Some(PartFault { kind: OffStep, name: 0 }));
}

/// The worked line `switch_restated` of `Datasheet.lean`: a switch says its label as a flag.
#[kani::proof]
#[kani::unwind(12)]
fn a_switch_is_restated_as_its_flag() {
    struct Board([Set; 1], [[Parameter; 1]; 2]);
    impl PartDatasheet<u8> for Board {
        fn outer(&self) -> &[Set] {
            &self.0
        }
        fn inner(&self, _: &[usize]) -> &[Set] {
            &[]
        }
        fn declared(&self, choice: &PartChoice) -> &[Parameter] {
            &self.1[choice.outer()[0]]
        }
        fn has_set(&self, name: &u8) -> bool {
            *name == 0
        }
    }
    let declared = |is_on| [PartParameter { kind: PartKind::Flag, ..plain(0, PartValue::Flag(is_on)) }];
    let labels = vec![PartValue::Flag(false), PartValue::Flag(true)];
    let board = Board([PartSet { name: 0, labels, own: 0 }], [declared(false), declared(true)]);
    assert!(part_admit(&board, &mut |_, _| {}));
    let (on, off) = ((0, PartValue::Flag(true)), (0, PartValue::Flag(false)));
    assert!(says(&board, &[on], &[on], &[]));
    assert!(says(&board, &[on], &[off], &[(NotFree, 0)]));
    assert!(says(&board, &[], &[off], &[]));
}

/// What a parameter is in the end is what was supplied, or else the part's own, in whatever order it was supplied and also when
/// what is so anyway is written out. For two parameters and any values.
#[kani::proof]
#[kani::unwind(5)]
fn the_order_of_values_changes_nothing() {
    let declared = [plain(0, any_value()), plain(1, any_value())];
    let (a, b) = ((0, any_value()), (1, any_value()));
    let resolved = |values: &[(u8, Value)]| {
        let (mut all, mut at) = ([PartValue::Nothing; 2], 0);
        part_resolved(&declared, values, &mut |_, value| {
            all[at] = *value;
            at += 1;
        });
        all
    };
    assert!(resolved(&[a, b]) == [a.1, b.1]);
    assert!(resolved(&[a, b]) == resolved(&[b, a]));
    assert!(resolved(&[a]) == resolved(&[a, (1, declared[1].own)]));
    assert!(resolved(&[a]) == [a.1, declared[1].own]);
}

/// What the instance leaves to an admitted part fits too, because its own value does (`accepted_values_fit`).
#[kani::proof]
#[kani::unwind(6)]
fn what_an_admitted_part_gives_itself_fits() {
    let one = any_parameter(0);
    let mut is_sound = true;
    part_unsound(std::slice::from_ref(&one), &mut |_| is_sound = false);
    let free = PartParameter { free: true, ..one.clone() };
    if is_sound {
        assert!(fits(&one, &one.own) && fits(&free, &one.own));
        assert!(one.least.is_some() == one.most.is_some());
    } else {
        let ends = one.least.is_some() != one.most.is_some() || matches!((one.least, one.most), (Some(least), Some(most)) if least >= most);
        let within = |n: &i64| one.least.is_none_or(|least| least <= *n) && one.most.is_none_or(|most| *n <= most);
        let none = one.among.as_ref().is_some_and(|all| !all.iter().any(within));
        assert!(ends || none || one.step.is_some_and(|step| step <= 0) || !fits(&free, &one.own));
    }
}

/// Two of one name are refused, and a set without its parameter is. Labels are held in `the_sets_are_sound`.
#[kani::proof]
#[kani::unwind(13)]
fn what_is_said_twice_is_refused() {
    let pair = [plain(7, number(1)), plain(7, number(1))];
    let mut told = 0;
    part_unsound(&pair, &mut |what| told += u8::from(what == PartUnsound::NamedTwice(7)));
    assert!(told == 1);
}

#[kani::proof]
#[kani::unwind(13)]
fn a_set_without_its_parameter_is_refused() {
    let mut other = bolt();
    other.0[0].name = 9;
    let mut told = false;
    part_unsound_at(&other, &part_first_choice(&other), &mut |what| told |= what == PartUnsound::NotSaid(9));
    assert!(told);
}

/// For a text of at most 16 bytes: it is taken exactly when every brace belongs to a name that is known. Then the pieces are the
/// whole text in its order, and no brace is among the words, so that no `{p}` is ever read by a person. It never stops the app,
/// whatever the text.
#[kani::proof]
#[kani::unwind(18)]
fn a_designation_is_taken_when_every_place_has_a_name() {
    let bytes: [u8; 16] = kani::any();
    let text = &bytes[..crate::any_below(17)];
    let is_place = |name: &[u8]| matches!(name, [b'd'] | [b'd', b'k']);
    // Whichever byte it is.
    let one = crate::any_below(16);
    let is_brace = |at: usize| matches!(bytes[at], b'{' | b'}');
    let mut told = 0;
    let taken = part_designation(text, is_place, &mut |piece| match piece {
        PartPiece::Words(words) => {
            assert!(!words.is_empty() && std::ptr::eq(words.as_ptr(), &raw const bytes[told]));
            assert!(!(told <= one && one < told + words.len() && is_brace(one)));
            told += words.len();
        }
        PartPiece::Place(name) => {
            assert!(is_place(name) && bytes[told] == b'{' && std::ptr::eq(name.as_ptr(), &raw const bytes[told + 1]));
            told += name.len() + 2;
            assert!(bytes[told - 1] == b'}');
        }
    });
    assert!(!taken || told == text.len());
    let mut good = true;
    for at in 0..text.len() {
        good &= match text[at] {
            b'{' => matches!(text[at + 1..], [b'd', b'}', ..] | [b'd', b'k', b'}', ..]),
            b'}' => matches!(text[..at], [.., b'{', b'd'] | [.., b'{', b'd', b'k']),
            _ => true,
        };
    }
    assert!(taken == good);
}

/// What may be a parameter is a name of both languages: letters, digits and `_`, with a letter first, and none of their words. For
/// names of at most four bytes.
#[kani::proof]
#[kani::unwind(6)]
fn a_parameter_is_never_a_word_of_the_language() {
    let bytes: [u8; 4] = kani::any();
    let name = &bytes[..crate::any_below(5)];
    let plain = name.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_');
    let word = matches!(
        name,
        [b'd', b'o'] | [b'i', b'f' | b'n'] | [b'f', b'o', b'r'] | [b'l', b'e', b't'] | [b'n', b'e', b'w'] | [b't', b'r', b'y']
            | [b'u', b's', b'e'] | [b'v', b'a', b'r'] | [b'N', b'a', b'N'] | [b'c' , b'a', b's', b'e'] | [b'e', b'a', b'c', b'h']
            | [b'e', b'c', b'h', b'o'] | [b'e', b'l', b's', b'e'] | [b'e', b'n', b'u', b'm'] | [b'e', b'v', b'a', b'l']
            | [b'n', b'u', b'l', b'l'] | [b't', b'h', b'i', b's'] | [b't', b'r', b'u', b'e'] | [b'v', b'o', b'i', b'd']
            | [b'w', b'i', b't', b'h']
    );
    assert!(part_parameter_ok(name) == (plain && name.first().is_some_and(u8::is_ascii_alphabetic) && !word));
}

/// A model says a size as the datasheet does only with the same unit and the same number, also for one in inches, which the model
/// counts in millimetres.
#[kani::proof]
#[kani::unwind(70)]
fn an_inch_in_the_model_is_an_inch_in_the_datasheet() {
    let (inch, mm) = (Some(ModelUnit::Inch), Some(ModelUnit::Millimetre));
    let half = number(500_000);
    assert!(part_model_agrees((inch, &half), (inch, mm, &number(12_700_000))));
    assert!(!part_model_agrees((mm, &half), (inch, mm, &number(12_700_000))));
    assert!(!part_model_agrees((inch, &half), (inch, mm, &number(12_800_000))));
    let (own, first) = (any_value(), any_value());
    assert!(part_model_agrees((mm, &own), (mm, mm, &first)) == (own == first));
    assert!(part_model_agrees((None, &own), (None, None, &first)) == (own == first));
}
