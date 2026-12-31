//! A use of a part with at most three entries, of a part with two choices, a text and a switch. A word has two bytes, so that a
//! label can have a letter that no variant's name has. `specs/warehouse-lean/Json.lean` has it for any number.

use crate::any_below;
use crate::protocol::units::TICKS;
use crate::protocol::{
    PART_SUPPLIES, PartFault, PartFaultKind, PartGiven, PartSet, PartStands, PartValue, PartWord, PartWritten, part_from_usd, part_number,
    part_prim_name_ok, part_stands, part_supply, part_ticks, part_to_usd, part_variant_letter, part_variant_name_ok, part_whole,
};

#[derive(Clone, Copy, Debug, PartialEq)]
struct Word([u8; 2]);

impl PartWord for Word {
    fn variant(&self) -> Self {
        Self(self.0.map(|byte| part_variant_letter(char::from(byte)) as u8))
    }

    fn of_flag(flag: bool) -> Self {
        Self(if flag { *b"tr" } else { *b"fa" })
    }
}

type Value = PartValue<Word>;
type Given = PartGiven<Word>;
type Written = PartWritten<Word>;
type Fault = PartFault<Word>;

fn any_word() -> Word {
    let bytes: [u8; 2] = kani::any();
    kani::assume(bytes[0].is_ascii() && bytes[1].is_ascii());
    Word(bytes)
}

/// The names of the choices, and of two parameters that are none.
const THREAD: Word = Word(*b"th");
const RADIO: Word = Word(*b"ra");
const NAMES: [Word; 4] = [THREAD, RADIO, Word(*b"le"), Word(*b"wi")];
/// The most that a prim with three entries can say: each a number and a formula.
const ROOM: usize = 6;

/// Any two labels whose variants have two names, as the check of a datasheet asks (D717), and a switch.
fn any_labels() -> [Word; 2] {
    let labels = [any_word(), any_word()];
    kani::assume(labels[0].variant() != labels[1].variant());
    labels
}

fn sets_of([a, b]: [Word; 2]) -> [PartSet<Word>; 2] {
    [
        PartSet { name: THREAD, labels: vec![PartValue::Text(a), PartValue::Text(b)], own: any_below(2) },
        PartSet { name: RADIO, labels: vec![PartValue::Flag(false), PartValue::Flag(true)], own: any_below(2) },
    ]
}

fn any_number() -> Value {
    PartValue::Number(i64::from(kani::any::<i8>()))
}

fn any_value() -> Value {
    match any_below(4) {
        0 => any_number(),
        1 => PartValue::Flag(kani::any()),
        2 => PartValue::Text(any_word()),
        _ => PartValue::Nothing,
    }
}

/// The place of three different names among [`NAMES`].
fn any_three() -> [usize; 3] {
    let at = [any_below(4), any_below(4), any_below(4)];
    kani::assume(at[0] != at[1] && at[0] != at[2] && at[1] != at[2]);
    at
}

/// Everything that was told, in its order.
struct Told<V> {
    all: [Option<Result<V, Fault>>; ROOM],
    count: usize,
}

impl<V> Told<V> {
    fn new() -> Self {
        Self { all: [None, None, None, None, None, None], count: 0 }
    }

    fn add(&mut self, one: Result<V, Fault>) {
        self.all[self.count] = Some(one);
        self.count += 1;
    }
}

fn to_usd(sets: &[PartSet<Word>], set: &[(Word, Value)], follows: &[(Word, Word)]) -> Told<Written> {
    let mut told = Told::new();
    part_to_usd(sets, set, follows, &mut |one| told.add(one));
    told
}

fn from_usd(sets: &[PartSet<Word>], written: &[Written]) -> Told<Given> {
    let mut told = Told::new();
    part_from_usd(sets, written, &mut |one| told.add(one));
    told
}

/// `refusals` of `Json.lean`, and what the part does not have a variant for.
fn fault_of(labels: &[Word; 2], at: usize, value: &Value) -> Option<PartFaultKind> {
    let is_word = matches!(value, PartValue::Text(_) | PartValue::Flag(_));
    let is_there = match (at, value) {
        (0, PartValue::Text(label)) => labels[0] == *label || labels[1] == *label,
        (1, PartValue::Flag(_)) => true,
        _ => false,
    };
    match at {
        0 | 1 if !is_word => Some(PartFaultKind::WrongKind),
        0 | 1 => (!is_there).then_some(PartFaultKind::NotAmong),
        _ => (*value == PartValue::Nothing).then_some(PartFaultKind::WrongKind),
    }
}

/// Each entry of a `set` of three becomes one selection or one value, in its place, or is refused by its name (`nothing_dropped`,
/// `number_for_a_variant_set_is_refused`). What is chosen is a name that USD takes, and the entry comes back from it as it was
/// (`json_usd_json`).
#[kani::proof]
#[kani::unwind(4)]
fn a_set_goes_to_usd_and_back() {
    let labels = any_labels();
    let (sets, at) = (sets_of(labels), any_three());
    let set = at.map(|at| (NAMES[at], any_value()));
    let written = to_usd(&sets, &set, &[]);
    assert!(written.count == 3);
    let one = any_below(3);
    let (name, value) = set[one];
    match written.all[one].unwrap() {
        Ok(entry) => {
            assert!(fault_of(&labels, at[one], &value).is_none());
            match entry {
                PartWritten::Selection { set, variant } => assert!(at[one] < 2 && set == name && part_variant_name_ok(&variant.0)),
                PartWritten::Value { name: other, .. } => assert!(at[one] >= 2 && other == name),
            }
            let back = from_usd(&sets, &[entry]);
            assert!(back.count == 1 && back.all[0] == Some(Ok(PartGiven::Set(name, value))));
        }
        Err(fault) => assert!(fault.name == name && Some(fault.kind) == fault_of(&labels, at[one], &value)),
    }
}

/// Each entry of a prim with three comes back in its place, as it was (`usd_json_usd`), or is a variant that is not there.
#[kani::proof]
#[kani::unwind(4)]
fn a_prim_goes_to_json_and_back() {
    let labels = any_labels();
    let (sets, at) = (sets_of(labels), any_three());
    let written = at.map(|at| match at {
        0 => PartWritten::Selection { set: THREAD, variant: any_word() },
        1 => PartWritten::Selection { set: RADIO, variant: Word::of_flag(kani::any()) },
        _ => PartWritten::Value { name: NAMES[at], value: Some(any_number()), follows: None },
    });
    let given = from_usd(&sets, &written);
    assert!(given.count == 3);
    let one = any_below(3);
    match given.all[one].unwrap() {
        Ok(PartGiven::Set(name, value)) => {
            let back = to_usd(&sets, &[(name, value)], &[]);
            assert!(back.count == 1 && back.all[0] == Some(Ok(written[one])));
        }
        Ok(PartGiven::Follows(..)) => assert!(false),
        Err(fault) => {
            assert!(fault == PartFault { kind: PartFaultKind::NotAmong, name: THREAD });
            assert!(matches!(written[one], PartWritten::Selection { variant, .. } if variant != labels[0].variant() && variant != labels[1].variant()));
        }
    }
}

/// A formula is kept, with its number or without one, and a choice follows nothing.
#[kani::proof]
#[kani::unwind(4)]
fn a_formula_is_kept() {
    let sets = sets_of(any_labels());
    let (name, formula, number) = (any_below(4), any_word(), any_number());
    let has_number = kani::any::<bool>();
    let entry = [(NAMES[name], number)];
    let written = to_usd(&sets, if has_number && name >= 2 { &entry } else { &[] }, &[(NAMES[name], formula)]);
    assert!(written.count == 1);
    match written.all[0].unwrap() {
        Ok(one) => {
            assert!(name >= 2);
            let back = from_usd(&sets, &[one]);
            assert!(back.count == 1 + usize::from(has_number));
            assert!(back.all[back.count - 1] == Some(Ok(PartGiven::Follows(NAMES[name], formula))));
            assert!(!has_number || back.all[0] == Some(Ok(PartGiven::Set(NAMES[name], number))));
        }
        Err(fault) => assert!(name < 2 && fault == PartFault { kind: PartFaultKind::NotFree, name: NAMES[name] }),
    }
}

/// A value for a choice says nothing beside the selection: it repeats the label in force, or the prim is refused. Without a
/// selection the label in force is the part's own.
#[kani::proof]
#[kani::unwind(4)]
fn a_choice_is_read_from_the_selection_alone() {
    let labels = any_labels();
    let sets = sets_of(labels);
    let typed = any_value();
    let value = PartWritten::Value { name: THREAD, value: Some(typed), follows: None };
    let is_picked = kani::any::<bool>();
    let at = if is_picked { any_below(2) } else { sets[0].own };
    let selection = PartWritten::Selection { set: THREAD, variant: labels[at].variant() };
    let given = if is_picked { from_usd(&sets, &[value, selection]) } else { from_usd(&sets, &[value]) };
    let label = PartValue::Text(labels[at]);
    let is_repeated = typed == label;
    assert!(given.count == usize::from(is_picked) + usize::from(!is_repeated));
    if !is_repeated {
        assert!(given.all[0] == Some(Err(PartFault { kind: PartFaultKind::NotFree, name: THREAD })));
    }
    if is_picked {
        assert!(given.all[given.count - 1] == Some(Ok(PartGiven::Set(THREAD, label))));
    }
}

/// With one fault nothing is written, and without one everything is.
#[kani::proof]
#[kani::unwind(5)]
fn it_is_whole_or_refused() {
    let all: [Result<u8, u8>; 3] = kani::any();
    let wrong = all.iter().filter(|one| one.is_err()).count();
    match part_whole(all.to_vec()) {
        Ok(good) => assert!(wrong == 0 && good.len() == 3 && all.iter().zip(&good).all(|(one, good)| *one == Ok(*good))),
        Err(faults) => assert!(wrong > 0 && faults.len() == wrong),
    }
}

/// Where a use stands is kept to the millionth: every whole millimetre or degree up to 127 each way, and what is next to it by
/// a millionth, a third, a tenth and a half. A division of any number is too much for the solver.
#[kani::proof]
#[kani::solver(kissat)]
fn a_place_is_kept() {
    const NEAR: [i64; 6] = [0, 1, -1, 333_333, 100_000, 500_000];
    let far = i64::from(kani::any::<i8>()) * TICKS + NEAR[any_below(6)];
    assert!(part_ticks(part_number(far)) == Some(far));
    let near = PartStands { moved: [far, 0, 0], turned: [0, 0, far] };
    assert!(part_stands(near.moved.map(part_number), near.turned.map(part_number)) == Some(near));
}

/// A supplier's line is read as the supplier and the field that it was written from, and as nothing else.
#[kani::proof]
#[kani::unwind(10)]
fn a_line_of_a_supplier_is_kept() {
    let field = PART_SUPPLIES[any_below(4)];
    let supplier: [u8; 3] = kani::any();
    let length = any_below(4);
    let supplier = &supplier[..length];
    let mut line = [0; 8];
    line[..length].copy_from_slice(supplier);
    line[length] = b':';
    let word = field.word().as_bytes();
    line[length + 1..length + 1 + word.len()].copy_from_slice(word);
    let read = part_supply(&line[..length + 1 + word.len()]);
    if part_prim_name_ok(supplier) {
        assert!(read == Some((supplier, field)));
    } else {
        assert!(read.is_none());
    }
}

/// Every name that is let through is one of USD's grammar: letters, digits and `_`, and no digit first.
#[kani::proof]
#[kani::unwind(11)]
fn a_prim_has_a_name_that_usd_takes() {
    let bytes: [u8; 4] = kani::any();
    let name = &bytes[..any_below(5)];
    let at = any_below(4);
    if part_prim_name_ok(name) {
        assert!(!name.is_empty() && !name[0].is_ascii_digit());
        assert!(at >= name.len() || matches!(name[at], b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_'));
    }
    assert!(part_prim_name_ok(b"Bolt_1") && !part_prim_name_ok(b"Lid screw") && !part_prim_name_ok(b"M2.5"));
}
