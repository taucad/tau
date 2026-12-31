//! The link between the app and a board, and the table that a board runs (`core/link`, here `crate::bench`). `link.rs` is about
//! links to repositories.
//!
//! SHA-256 is not proved here. Where the code asks for a proof or a sum, a harness gives [`Free`], which may answer anything, or
//! [`Watch`], which holds what it is asked over. That the real one cannot be forged is an assumption.
//!
//! A table can be 1,492 bytes long with 8 values of 16 steps, so what goes over all of it is proved piece by piece: one step of a
//! formula from any stack, one value, one channel, one piece of a program from any state of its taker.

use crate::bench::app::{self, AGAIN, App, Open, Say, agrees};
use crate::bench::board::{self, Board, Event, LEASE_TICKS, Link, PICO_W, State, What, fits, takes};
use crate::bench::frame::{self, CONTENT, HEAD, Kind, LONGEST, Mode, Offer, PROOF, Told};
use crate::bench::hmac::{Cipher, Key, Sum, cut, is_same};
use crate::bench::session;
use crate::bench::table::{self, *};
use crate::bench::take::{Refused, Taker};
use crate::bench::uf2::{self, BLOCK, KEY_PAGE, PAGE, SECTOR};
use core::cell::Cell;

/// Answers the first question with `first` and every other with anything.
struct Free {
    first: [u8; 32],
    sum: Sum,
    is_asked: Cell<bool>,
}

impl Free {
    fn any() -> Free {
        Free { first: kani::any(), sum: kani::any(), is_asked: Cell::new(false) }
    }
}

impl Cipher for Free {
    fn hmac(&self, _: &Key, _: &[&[u8]]) -> [u8; 32] {
        if self.is_asked.replace(true) { kani::any() } else { self.first }
    }

    fn sum(&self, _: &[u8]) -> Sum {
        self.sum
    }
}

/// Holds that it is asked over one run of bytes, `length` long, and hands back the byte at a place that may be any.
struct Watch {
    key: Key,
    length: usize,
    place: usize,
    saw: Cell<u8>,
}

impl Cipher for Watch {
    fn hmac(&self, key: &Key, parts: &[&[u8]]) -> [u8; 32] {
        assert!(*key == self.key && parts.len() == 1 && parts[0].len() == self.length);
        self.saw.set(parts[0][self.place]);
        [7; 32]
    }

    fn sum(&self, bytes: &[u8]) -> Sum {
        assert!(bytes.len() == self.length);
        self.saw.set(bytes[self.place]);
        [7; 16]
    }
}

fn below(end: usize) -> usize {
    let number: usize = kani::any();
    kani::assume(number < end);
    number
}

// ---- Frames

fn any_frame() -> frame::Frame {
    let (kind, length, content): (Kind, usize, [u8; CONTENT]) = (kani::any(), kani::any(), kani::any());
    kani::assume(length <= CONTENT && kind.has(length));
    frame::frame(kind, kani::any(), kani::any(), kani::any(), &content[..length])
}

/// Every frame with any proof comes back as it was, in at most 53 bytes. So two frames never have the same bytes.
#[kani::proof]
#[kani::unwind(26)]
fn a_frame_comes_back() {
    let (frame, proof): (_, Sum) = (any_frame(), kani::any());
    let packet = frame::with_proof(&frame, &proof);
    assert!(packet.bytes().len() == HEAD + frame.length + PROOF && packet.bytes().len() <= LONGEST);
    assert!(frame::read(packet.bytes()) == Some((frame, proof)));
}

/// ELC-I12, the reader. Whatever bytes come, up to one more than the longest frame, nothing is read unless its proof is the one
/// that the key gives and its session is this one.
#[kani::proof]
#[kani::unwind(56)]
fn nothing_is_read_without_its_proof() {
    let (bytes, length): ([u8; LONGEST + 1], usize) = (kani::any(), kani::any());
    kani::assume(length <= LONGEST + 1);
    let (cipher, session) = (Free::any(), kani::any());
    let got = frame::read_proved(&cipher, &kani::any(), session, &bytes[..length]);
    kani::cover!(got.is_some());
    if let Some(got) = got {
        let at = below(PROOF);
        assert!(bytes[length - PROOF + at] == cipher.first[at]);
        assert!(got.session == session && got.kind as u8 == bytes[0] && got.kind.has(got.length));
        assert!(length == HEAD + got.length + PROOF);
    }
}

/// The proof is over every byte before it, both where it is made and where it is held.
#[kani::proof]
#[kani::unwind(56)]
fn a_proof_is_over_every_byte_before_it() {
    let (frame, key) = (any_frame(), kani::any());
    let length = HEAD + frame.length;
    let watch = Watch { key, length, place: below(length), saw: Cell::new(0) };
    let packet = frame::write(&watch, &key, &frame);
    assert!(watch.saw.get() == packet.bytes()[watch.place]);
    let again = Watch { saw: Cell::new(0), ..watch };
    assert!(frame::read_proved(&again, &key, frame.session, packet.bytes()) == Some(frame));
    assert!(again.saw.get() == packet.bytes()[again.place]);
}

/// What a board says and what a slider asks arrive as they were sent.
#[kani::proof]
#[kani::unwind(26)]
fn what_a_frame_says_comes_back() {
    let told: Told = kani::any();
    kani::assume(told.holds != Some([0; 16]));
    let sent = told.write();
    assert!(Kind::Tick.has(sent.len()) && Told::read(&frame::part(&sent, 0)) == Some(told));
    let offer = Offer { version: kani::any(), kind: kani::any(), firmware: kani::any(), challenge: kani::any() };
    let sent = offer.write();
    assert!(Kind::Offer.has(sent.len()) && Offer::read(&frame::part(&sent, 0)) == offer);
    let (value, number) = (kani::any(), kani::any());
    let sent = frame::write_set(value, number);
    assert!(Kind::Set.has(sent.len()) && frame::read_set(&frame::part(&sent, 0)) == (value, number));
}

// ---- The number of a session

/// What a copy may hold when writing `to` over `from` was cut: while the sector is erased some noughts are ones already, and
/// while it is written some are ones still.
fn cut_off(from: session::Copy, to: session::Copy) -> session::Copy {
    let (left, is_erased): (session::Copy, bool) = (kani::any(), kani::any());
    let mut at = 0;
    while at < 8 {
        let meant = if is_erased { to[at] } else { from[at] };
        kani::assume(left[at] & meant == meant);
        at += 1;
    }
    left
}

/// A sector that is erased, was written by this firmware, or was cut in either: no bit is nought in both halves.
fn is_ours(copy: &session::Copy) -> bool {
    let at = below(4);
    copy[at] | copy[at + 4] == 0xFF
}

fn is_all_ours(copy: &session::Copy) -> bool {
    u32::from_le_bytes([copy[0], copy[1], copy[2], copy[3]]) | u32::from_le_bytes([copy[4], copy[5], copy[6], copy[7]]) == u32::MAX
}

/// ELC-I11. The number is one above every number before it, and whatever write is cut, it never goes back: so no session has a
/// number that one before had. That holds whatever the sectors held. In sectors that held only what this firmware writes, a
/// write that is cut at any point is even either whole or as if it had not begun.
#[kani::proof]
#[kani::unwind(9)]
fn a_cut_write_never_takes_the_number_back() {
    let copies: [session::Copy; 2] = kani::any();
    let before = session::newest(&copies);
    let Some(next) = session::next(&copies) else {
        assert!(before == Some(u32::MAX));
        return;
    };
    assert!(next.place < 2 && next.number == before.map_or(1, |number| number + 1));
    let mut after = copies;
    after[next.place] = cut_off(copies[next.place], next.copy);
    let left = session::newest(&after);
    kani::cover!(before.is_some() && left == before);
    kani::cover!(before.is_some() && left == Some(next.number));
    assert!(left >= before);
    if is_all_ours(&copies[0]) && is_all_ours(&copies[1]) {
        assert!(left == before || left == Some(next.number));
        assert!(is_ours(&after[0]) && is_ours(&after[1]));
    }
    after[next.place] = next.copy;
    assert!(session::newest(&after) == Some(next.number));
}

// ---- The table

/// One tick is 20 ms, which is what a value's speed is cut into.
const _: () = assert!(STEP_MILLIS == 20 && SLOWEST == 50);

fn is_near(number: i64) -> bool {
    number >= -BOUND && number <= BOUND
}

/// ELC-I22. Two numbers of the table give one inside the bound for every operation, and nothing only when dividing by nought.
#[kani::proof]
fn two_numbers_give_one_inside_the_bound() {
    let (step, a, b): (Step, i64, i64) = (kani::any(), kani::any(), kani::any());
    kani::assume(is_near(a) && is_near(b));
    match join(step, a, b) {
        Some(number) => assert!(is_near(number)),
        None => assert!(b == 0 && step == Step::Divide),
    }
}

/// `join`, by what is proved of it above.
fn some_join(step: Step, a: i64, b: i64) -> Option<i64> {
    assert!(is_near(a) && is_near(b));
    let number: i64 = kani::any();
    kani::assume(is_near(number));
    if step == Step::Divide && kani::any() { None } else { Some(number) }
}

fn is_near_below(stack: &[i64; DEEP], deep: usize) -> bool {
    let at = below(DEEP);
    at >= deep || is_near(stack[at])
}

/// ELC-I22. One step of a formula, from any stack whose numbers are inside the bound, for any numbers of the values. It reaches
/// outside nothing, leaves the stack inside the bound, and stops only where the look at a table says so or when it divides by
/// nought. A formula of any length is a run of such steps from an empty stack.
#[kani::proof]
#[kani::stub(crate::bench::table::join, some_join)]
#[kani::unwind(18)]
fn one_step_of_a_formula_stays_inside() {
    let (mut stack, now): ([i64; DEEP], [i64; VALUES]) = (kani::any(), kani::any());
    let (deep, step, own): (usize, Step, usize) = (kani::any(), kani::any(), kani::any());
    let mut at = 0;
    while at < DEEP {
        kani::assume(at >= deep || is_near(stack[at]));
        at += 1;
    }
    let may = depth(step, own, deep);
    match work(&mut stack, deep, step, own, &now) {
        Some(after) => assert!(may == Some(after) && after >= 1 && after <= DEEP && is_near_below(&stack, after)),
        None => assert!(may.is_none() || step == Step::Divide),
    }
    if let (Step::Value(which), Some(_)) = (step, may) {
        assert!((which as usize) < own && (which as usize) < VALUES);
    }
}

/// ELC-I22. Whole formulas of up to 16 steps, any at all: the answer is inside the bound, and a formula that the taker lets by
/// gives nothing only when it divides.
#[kani::proof]
#[kani::stub(crate::bench::table::join, some_join)]
#[kani::unwind(18)]
fn a_whole_formula_gives_a_number() {
    let (formula, length, own): ([Step; STEPS], usize, usize) = (kani::any(), kani::any(), kani::any());
    kani::assume(length <= STEPS);
    let steps = &formula[..length];
    let is_sound = is_formula(steps, own);
    match work_out(steps, own, &kani::any()) {
        Some(number) => assert!(is_near(number) && is_sound),
        None if is_sound => {
            let mut divides = false;
            let mut one = 0;
            while one < length {
                divides |= formula[one] == Step::Divide;
                one += 1;
            }
            assert!(divides);
        }
        None => {}
    }
}

/// How far a value may go in one tick.
fn far(value: &Value) -> i64 {
    value.per_second.map_or(2 * BOUND, |per_second| per_second / 50)
}

/// Any table whose formulas are not read by what the harness proves.
fn any_table() -> Table {
    let mut table = Table { values: kani::any(), channels: kani::any(), channel: kani::any(), ..Table::EMPTY };
    let mut at = 0;
    while at < VALUES {
        table.value[at] = Value {
            least: kani::any(),
            most: kani::any(),
            per_second: kani::any(),
            start: kani::any(),
            is_live: kani::any(),
            steps: kani::any(),
            formula: [Step::Add; STEPS],
        };
        at += 1;
    }
    table
}

fn is_inside(value: &Value, number: i64) -> bool {
    number >= value.least && number <= value.most
}

/// What `look_at_value` holds of a value's numbers.
fn is_kept(value: &Value) -> bool {
    is_near(value.least)
        && is_near(value.most)
        && is_inside(value, value.start)
        && value.per_second.map_or(true, |per_second| per_second >= SLOWEST && per_second <= BOUND)
}

/// ELC-I15. One value in one tick, whatever is asked of it: inside its least and most, no faster than it may, never away from
/// what is asked, and it does move while it is not there.
#[kani::proof]
fn a_value_keeps_its_limits() {
    let (value, from, wanted): (Value, i64, i64) = (kani::any(), kani::any(), kani::any());
    kani::assume(is_kept(&value) && is_inside(&value, from));
    let to = toward(&value, from, wanted, true);
    assert!(is_inside(&value, to) && (to - from).abs() <= far(&value));
    assert!(if wanted >= from { to >= from } else { to <= from });
    if is_inside(&value, wanted) && wanted != from {
        assert!(to != from);
        assert!(if wanted > from { to <= wanted } else { to >= wanted });
    }
}

/// Any numbers at all, also of a table that nobody looked at, stop nothing and overflow nothing.
#[kani::proof]
fn a_value_that_nobody_looked_at_stops_nothing() {
    let value: Value = kani::any();
    let to = toward(&value, kani::any(), kani::any(), kani::any());
    assert!(is_near(to));
}

/// `toward`, by what is proved of it above: it keeps the limits of a value that has them, and nothing is known of another.
fn some_toward(value: &Value, from: i64, _: i64, passes: bool) -> i64 {
    let to: i64 = kani::any();
    if is_kept(value) {
        kani::assume(is_inside(value, to));
        if is_inside(value, from) {
            kani::assume((to - from).abs() <= if !passes && value.per_second.is_some() { 0 } else { far(value) });
        }
    }
    to
}

fn some_work_out(formula: &[Step], own: usize, _: &[i64; VALUES]) -> Option<i64> {
    assert!(formula.len() <= STEPS && own < VALUES);
    kani::any()
}

/// ELC-I15. A whole tick of every table, for any value that passed the taker's look and stands inside its limits, whatever the
/// others are and whatever frames asked: it is inside its limits and went no faster than it may. What stands beyond the count is
/// left alone.
#[kani::proof]
#[kani::stub(crate::bench::table::toward, some_toward)]
#[kani::stub(crate::bench::table::work_out, some_work_out)]
#[kani::unwind(18)]
fn a_tick_keeps_every_limit() {
    let (table, before, which): (Table, [i64; VALUES], usize) = (any_table(), kani::any(), below(VALUES));
    let (value, mut now) = (&table.value[which], before);
    kani::assume(is_kept(value) && is_inside(value, before[which]));
    tick(&table, &mut now, &kani::any());
    assert!(is_inside(value, now[which]) && (now[which] - before[which]).abs() <= far(value));
    assert!(which < table.values as usize || now[which] == before[which]);
}

/// The same before the first tick. A value whose speed is stated begins at its start.
#[kani::proof]
#[kani::stub(crate::bench::table::toward, some_toward)]
#[kani::stub(crate::bench::table::work_out, some_work_out)]
#[kani::unwind(18)]
fn a_program_begins_inside_every_limit() {
    let (table, which): (Table, usize) = (any_table(), below(VALUES));
    let value = &table.value[which];
    kani::assume(is_kept(value));
    let now = begin(&table);
    assert!(is_inside(value, now[which]));
    assert!(value.per_second.is_none() || now[which] == value.start);
}

/// Before any frame a live value stands at its start, and so does what is asked of it.
#[kani::proof]
#[kani::stub(crate::bench::table::work_out, some_work_out)]
#[kani::unwind(18)]
fn a_live_value_begins_at_its_start() {
    let mut table = Table { values: 2, ..Table::EMPTY };
    table.value[1] = any_table().value[1];
    kani::assume(is_kept(&table.value[1]) && table.value[1].is_live);
    let mut now = begin(&table);
    assert!(now[1] == table.value[1].start);
    let asked = now;
    tick(&table, &mut now, &asked);
    assert!(is_same_row(&now, &asked));
}

/// A board that is not armed gives what `unarmed` says, whatever the values are, and a wave is never high for longer than it is
/// long.
#[kani::proof]
fn a_pin_gives_what_its_channel_says() {
    let (channel, now, is_armed): (Channel, [i64; VALUES], bool) = (kani::any(), kani::any(), kani::any());
    match out(&channel, &now, is_armed) {
        Out::Open => assert!(!is_armed && channel.unarmed == Unarmed::Open),
        Out::Level(is_high) if !is_armed => {
            assert!(channel.unarmed != Unarmed::Open && is_high == (channel.unarmed == Unarmed::High));
        }
        Out::Level(_) => assert!(channel.kind == table::Kind::Level),
        Out::Wave { period, high } => {
            assert!(is_armed && channel.kind == table::Kind::Pwm && period == channel.period && high <= period);
        }
    }
}

/// The look at a value lets by only what the tick needs.
#[kani::proof]
#[kani::unwind(18)]
fn the_look_at_a_value_holds_its_limits() {
    let (value, own): (Value, usize) = (kani::any(), kani::any());
    kani::assume(own < VALUES);
    if look_at_value(&value, own).is_ok() {
        assert!(is_kept(&value) && value.steps as usize <= STEPS && !(value.is_live && value.steps > 0));
        assert!(value.steps == 0 || is_formula(&value.formula[..value.steps as usize], own));
    }
}

fn some_look(value: &Value, _: usize) -> Result<(), Fault> {
    if value.is_live { Ok(()) } else { Err(Fault::Range) }
}

/// The look at a table looks at every value and every channel: each follows a value that there is, and no two are on one pin. In
/// `some_look` being live stands for being sound.
#[kani::proof]
#[kani::stub(crate::bench::table::look_at_value, some_look)]
#[kani::unwind(18)]
fn the_look_at_a_table_leaves_nothing_out() {
    let table = any_table();
    if look_at(&table).is_err() {
        return;
    }
    let (values, channels) = (table.values as usize, table.channels as usize);
    assert!(values <= VALUES && channels <= CHANNELS);
    let (value, one, two) = (below(VALUES), below(CHANNELS), below(CHANNELS));
    assert!(value >= values || table.value[value].is_live);
    if one < channels {
        assert!((table.channel[one].value as usize) < values);
        assert!(table.channel[one].kind == table::Kind::Level || table.channel[one].period > 0);
        assert!(two >= one || table.channel[one].pin != table.channel[two].pin);
    }
}

/// A Pico W keeps its radio's pins, and no two waves that its chip cannot tell apart are asked of it.
#[kani::proof]
#[kani::unwind(18)]
fn a_board_is_asked_only_for_what_it_can_give() {
    let kind = kani::any();
    let table = Table { values: kani::any(), channels: kani::any(), channel: kani::any(), ..Table::EMPTY };
    if !fits(kind, &table) {
        return;
    }
    assert!(kind == PICO_W);
    let (one, two) = (below(CHANNELS), below(CHANNELS));
    if one >= table.channels as usize || two >= one {
        return;
    }
    let (a, b) = (&table.channel[one], &table.channel[two]);
    assert!(a.pin <= 28 && !(23..=25).contains(&a.pin));
    if a.kind == table::Kind::Pwm {
        assert!(a.period <= 65_535);
        if b.kind == table::Kind::Pwm && (a.pin >> 1) & 7 == (b.pin >> 1) & 7 {
            assert!(a.period == b.period && a.pin & 1 != b.pin & 1);
        }
    }
}

/// One step, one value and one channel come back from their bytes, wherever they stand, and bytes that are read are those that
/// would be written. So a table has one row of bytes and one sum.
#[kani::proof]
#[kani::unwind(10)]
fn a_step_comes_back() {
    let (step, mut bytes): (Step, [u8; 9]) = (kani::any(), [0; 9]);
    let mut pen = Pen { to: &mut bytes, at: 0 };
    write_step(&mut pen, step);
    let end = pen.at;
    let mut finger = Finger { from: &bytes, at: 0 };
    assert!(read_step(&mut finger) == Some(step) && finger.at == end);
}

#[kani::proof]
#[kani::unwind(10)]
fn a_step_that_is_read_is_the_one_that_was_written() {
    let (bytes, length): ([u8; 9], usize) = (kani::any(), kani::any());
    kani::assume(length <= 9);
    let mut finger = Finger { from: &bytes[..length], at: 0 };
    let Some(step) = read_step(&mut finger) else { return };
    let mut again = [0; 9];
    let mut pen = Pen { to: &mut again, at: 0 };
    write_step(&mut pen, step);
    let at = below(9);
    assert!(pen.at == finger.at && finger.at <= length && (at >= finger.at || again[at] == bytes[at]));
}

const VALUE: usize = 34;

#[kani::proof]
#[kani::unwind(18)]
fn a_value_comes_back() {
    let (value, mut bytes): (Value, [u8; VALUE]) = (kani::any(), [0; VALUE]);
    kani::assume(value.steps as usize <= STEPS);
    let mut pen = Pen { to: &mut bytes, at: 0 };
    write_value(&mut pen, &value);
    assert!(pen.at == VALUE);
    let read = read_value(&mut Finger { from: &bytes, at: 0 });
    assert!(read == Some(Value { formula: [Step::Add; STEPS], ..value }));
}

#[kani::proof]
#[kani::unwind(18)]
fn a_value_that_is_read_is_the_one_that_was_written() {
    let (bytes, length): ([u8; VALUE], usize) = (kani::any(), kani::any());
    kani::assume(length <= VALUE);
    let mut finger = Finger { from: &bytes[..length], at: 0 };
    let Some(value) = read_value(&mut finger) else { return };
    let mut again = [0; VALUE];
    write_value(&mut Pen { to: &mut again, at: 0 }, &value);
    let at = below(VALUE);
    assert!(length == VALUE && finger.at == VALUE && again[at] == bytes[at]);
}

#[kani::proof]
#[kani::unwind(10)]
fn a_channel_comes_back() {
    let (channel, mut bytes): (Channel, [u8; 8]) = (kani::any(), [0; 8]);
    let mut pen = Pen { to: &mut bytes, at: 0 };
    write_channel(&mut pen, &channel);
    assert!(pen.at == 8 && read_channel(&mut Finger { from: &bytes, at: 0 }) == Some(channel));
    let given: [u8; 8] = kani::any();
    if let Some(channel) = read_channel(&mut Finger { from: &given, at: 0 }) {
        let mut again = [0; 8];
        write_channel(&mut Pen { to: &mut again, at: 0 }, &channel);
        assert!(again == given);
    }
}

/// The longest table fits: 8 values of 16 numbers and 8 channels are 1,492 bytes, and none is left out.
#[kani::proof]
#[kani::unwind(18)]
fn the_longest_table_fits() {
    let value = Value { steps: STEPS as u8, formula: [Step::Number(-1); STEPS], ..Table::EMPTY.value[0] };
    let table = Table { values: 8, value: [value; VALUES], channels: 8, ..Table::EMPTY };
    let mut bytes = [9; BYTES];
    assert!(write(&table, &mut bytes) == BYTES && bytes[BYTES - 1] == 0);
}

fn example() -> Table {
    let mut table = Table { values: 2, channels: 1, ..Table::EMPTY };
    let none = table.value[0];
    table.value[0] =
        Value { most: 180 * ONE, per_second: Some(240 * ONE), start: 90 * ONE, is_live: true, ..none };
    let mut formula = none.formula;
    formula[0] = Step::Number(500);
    formula[1] = Step::Value(0);
    formula[2] = Step::Number(180 * ONE);
    formula[3] = Step::Divide;
    formula[4] = Step::Number(1900);
    formula[5] = Step::Multiply;
    table.value[1] = Value { least: 500, most: 2400, start: 1450, steps: 7, formula, ..none };
    table.channel[0] =
        Channel { pin: 15, kind: table::Kind::Pwm, period: 20_000, value: 1, unarmed: Unarmed::Low };
    table
}

/// The bytes of the worked example. Their sum, the first 16 bytes of SHA-256, is b591d34c86afb1958e78fa05578236f9.
const EXAMPLE: [u8; 112] = {
    let digits = b"543102010300000000000000000095ba0a00000000001c4e0e00000000804a5d05000000000000f401000000000000\
        60090000000000000000000000000000aa050000000000000700f4010000000000000100000095ba0a0000000005006c07\
        00000000000004020f01204e00000100";
    let mut out = [0; 112];
    let mut at = 0;
    while at < 224 {
        let digit = digits[at];
        out[at / 2] = out[at / 2] << 4 | if digit <= b'9' { digit - b'0' } else { digit - b'a' + 10 };
        at += 1;
    }
    out
};

/// The worked example of the charter is these 112 bytes, and a Pico W takes it.
#[kani::proof]
#[kani::unwind(114)]
fn the_worked_example_has_its_bytes() {
    let table = example();
    let mut bytes = [0; BYTES];
    assert!(write(&table, &mut bytes) == 112);
    let mut at = 0;
    while at < 112 {
        assert!(bytes[at] == EXAMPLE[at]);
        at += 1;
    }
    assert!(look_at(&table) == Ok(()) && fits(PICO_W, &table));
}

#[kani::proof]
#[kani::unwind(18)]
fn the_worked_example_comes_back() {
    assert!(read(&EXAMPLE) == Ok(example()));
}

/// The worked example gives 1,450 microseconds at 90 degrees and goes 4.8 degrees in a tick. Whatever is asked, it is never above
/// 2,400.
#[kani::proof]
#[kani::unwind(10)]
fn the_worked_example_moves_as_the_charter_says() {
    let mut table = example();
    // A start that does not fit its formula gives way to it before the first tick.
    table.value[1].start = 600;
    let mut now = begin(&table);
    assert!(out(&table.channel[0], &now, true) == Out::Wave { period: 20_000, high: 1450 });
    let mut asked = now;
    asked[0] = 500 * ONE;
    tick(&table, &mut now, &asked);
    assert!(now[0] == 94_800_000);
    now[0] = 179 * ONE;
    tick(&table, &mut now, &asked);
    assert!(now[0] == 180 * ONE && now[1] == 2400);
}

fn some_take(finger: &mut Finger, bytes: usize) -> Option<()> {
    if finger.from.len() - finger.at < bytes {
        return None;
    }
    finger.at += bytes;
    Some(())
}

fn some_value(finger: &mut Finger) -> Option<Value> {
    some_take(finger, VALUE)?;
    let steps: u8 = kani::any();
    kani::assume(steps <= 3);
    Some(Value { steps, ..Table::EMPTY.value[0] })
}

fn some_step(finger: &mut Finger) -> Option<Step> {
    let bytes = if kani::any() { 1 } else if kani::any() { 2 } else { 9 };
    some_take(finger, bytes).map(|_| Step::Add)
}

fn some_channel(finger: &mut Finger) -> Option<Channel> {
    some_take(finger, 8).map(|_| Table::EMPTY.channel[0])
}

/// Too short for a value.
fn no_value(finger: &mut Finger) -> Option<Value> {
    assert!(finger.from.len() - finger.at < VALUE);
    None
}

/// Bytes that do not begin with a table's mark, its schema and counts that fit are no table, whatever comes after them.
#[kani::proof]
#[kani::stub(crate::bench::table::read_value, no_value)]
#[kani::stub(crate::bench::table::read_channel, some_channel)]
#[kani::unwind(10)]
fn only_a_table_begins_like_one() {
    let (bytes, length): ([u8; 12], usize) = (kani::any(), kani::any());
    // Shorter than any value, so what is read is a head and at most one channel.
    kani::assume(length <= 12);
    let got = read(&bytes[..length]);
    kani::cover!(got.is_ok());
    if length > 1 && bytes[0] == b'T' && bytes[1] != b'1' {
        assert!(got == Err(Unread::Schema));
    }
    if let Ok(table) = got {
        assert!(bytes[0] == b'T' && bytes[1] == b'1' && bytes[2] == table.values && bytes[3] == table.channels);
        assert!(table.values == 0 && length == 4 + 8 * table.channels as usize);
    }
}

/// A table is read only from bytes that end where it ends, and bytes of any length stop nothing. How a value, a step and a
/// channel are read is proved above; here each takes as many bytes as it may, or finds that they are not there. Two values of
/// up to 3 steps and two channels; more are more of the same.
#[kani::proof]
#[kani::stub(crate::bench::table::read_value, some_value)]
#[kani::stub(crate::bench::table::read_step, some_step)]
#[kani::stub(crate::bench::table::read_channel, some_channel)]
#[kani::unwind(6)]
fn bytes_that_are_no_table_stop_nothing() {
    let mut bytes = [0; 160];
    [bytes[0], bytes[1], bytes[2], bytes[3]] = [b'T', b'1', 2, 2];
    let length: usize = kani::any();
    kani::assume(length <= 160);
    let got = read(&bytes[..length]);
    kani::cover!(got.is_ok());
    if let Ok(table) = got {
        let steps = table.value[0].steps as usize + table.value[1].steps as usize;
        assert!(length >= 4 + 2 * VALUE + steps + 2 * 8 && length <= 4 + 2 * VALUE + 9 * steps + 2 * 8);
    }
}

// ---- Taking a program

/// The longest program of a taker in these proofs, in place of 1,492 bytes. The code meets the number only where it compares with it.
const ROOM: usize = 60;

fn any_taker() -> Taker<ROOM> {
    let taker = Taker { bytes: kani::any(), taken: kani::any() };
    kani::assume(taker.taken <= ROOM);
    taker
}

/// ELC-I12, from any state of the taker. A piece is put exactly where it says, only right after the one before it, and changes
/// no byte that is there. After a gap nothing is left. So the bytes that are taken are the pieces since the one at nought.
#[kani::proof]
#[kani::unwind(26)]
fn a_piece_goes_where_it_says() {
    let mut taker = any_taker();
    let before = taker;
    let (at, piece, length): (u32, [u8; CONTENT], usize) = (kani::any(), kani::any(), kani::any());
    kani::assume(length >= 1 && length <= CONTENT);
    let was = if at == 0 { 0 } else { before.taken };
    let place = below(ROOM);
    match taker.piece(at, &piece[..length]) {
        Ok(()) => {
            assert!(at as usize == was && taker.taken == was + length && taker.taken <= ROOM);
            if place < was {
                assert!(taker.bytes[place] == before.bytes[place]);
            } else if place < was + length {
                assert!(taker.bytes[place] == piece[place - was]);
            }
        }
        Err(why) => assert!(why == Refused::Piece && taker.taken == 0),
    }
}

fn some_read(bytes: &[u8]) -> Result<Table, Unread> {
    assert!(bytes.len() <= BYTES);
    if kani::any() { Ok(Table { values: kani::any(), ..Table::EMPTY }) } else { Err(kani::any()) }
}

impl kani::Arbitrary for Unread {
    fn any() -> Unread {
        if kani::any() { Unread::Schema } else { Unread::Form }
    }
}

/// Being without values stands for passing.
fn some_look_at(table: &Table) -> Result<(), Fault> {
    if table.values == 0 { Ok(()) } else { Err(kani::any()) }
}

/// ELC-I11 and I12. A program is held only when all of it has come, the sum over just those bytes is the one in the last frame,
/// and the look at it found nothing. Whatever comes of it, the next begins anew.
#[kani::proof]
#[kani::stub(crate::bench::table::read, some_read)]
#[kani::stub(crate::bench::table::look_at, some_look_at)]
#[kani::unwind(18)]
fn a_program_is_taken_only_whole() {
    let mut taker = any_taker();
    let before = taker;
    kani::assume(before.taken > 0);
    let watch = Watch { key: [0; 32], length: before.taken, place: below(before.taken), saw: Cell::new(0) };
    let (length, sum): (u32, Sum) = (kani::any(), kani::any());
    let got = taker.last(&watch, length, &sum);
    assert!(taker.taken == 0);
    kani::cover!(got.is_ok());
    if let Ok(table) = got {
        assert!(length as usize == before.taken && sum == [7; 16] && table.values == 0);
        assert!(watch.saw.get() == before.bytes[watch.place]);
    }
    let mut none = Taker { taken: 0, ..before };
    assert!(none.last(&watch, length, &sum) == Err(Refused::Piece));
}

// ---- The board's step

/// What is true of a board at every moment.
fn stands(state: &State) -> bool {
    (state.link == Link::Linked || state.mode == Mode::Idle)
        && (state.mode == Mode::Armed || state.lease == 0)
        && (state.mode != Mode::Armed || (state.holds == Some(state.armed_for) && state.lease <= LEASE_TICKS))
        && match state.link {
            Link::Alone => true,
            Link::Offered => !state.is_used,
            Link::Linked => state.is_used,
        }
}

fn any_state() -> State {
    let state = kani::any();
    kani::assume(stands(&state));
    state
}

/// ELC-I9 and I11. It holds at the start, and every event from any state where it holds keeps it. An armed board holds the
/// program that the arming frame named.
#[kani::proof]
#[kani::unwind(18)]
fn a_board_stands_at_every_moment() {
    assert!(stands(&State::START));
    let (state, event) = (any_state(), kani::any());
    let next = board::step(state, event);
    assert!(stands(&next));
    // Another program is held only by a board that was idle and is.
    if next.holds != state.holds {
        assert!(state.mode == Mode::Idle && next.mode == Mode::Idle);
    }
}

/// ELC-I9. Only an "arm" of this session arms: from idle, with a counter above every one before it, in answer to the tick of now,
/// and for the program that the board holds.
#[kani::proof]
#[kani::unwind(18)]
fn only_an_arm_arms() {
    let (state, event) = (any_state(), kani::any());
    let next = board::step(state, event);
    kani::cover!(state.mode == Mode::Idle && next.mode == Mode::Armed);
    if next.mode == Mode::Armed && state.mode != Mode::Armed {
        let Event::Heard { session, counter, answers, what: What::Arm(names) } = event else { panic!() };
        assert!(state.link == Link::Linked && state.mode == Mode::Idle && session == state.session);
        assert!(counter > state.last && counter != u32::MAX && answers == state.tick);
        assert!(state.holds == Some(names) && next.armed_for == names && next.lease == LEASE_TICKS);
    }
    // And only an "arm" or a "beat" gives a lease.
    if next.lease > state.lease {
        assert!(matches!(event, Event::Heard { what: What::Arm(_) | What::Beat, .. }));
    }
}

/// ELC-I9. A counter counts once. The newest one never goes down in a session, and a session never comes back: its number only
/// goes up, and it is linked once.
#[kani::proof]
#[kani::unwind(18)]
fn a_frame_counts_once() {
    let (state, event) = (any_state(), kani::any());
    let next = board::step(state, event);
    assert!(next.session >= state.session);
    if next.last < state.last {
        // Only when the holder of the key is linked, under a number that nobody was linked under.
        assert!(event == Event::Linked && !state.is_used && next.is_used);
    }
    if state.is_used && !next.is_used {
        assert!(next.session > state.session);
    }
    if let Event::Heard { session, counter, answers, what } = event {
        if takes(&state, session, counter, answers, what) && what != What::Stop {
            assert!(next.last == counter);
            // Neither it nor one before it is taken again, whatever the board is at by then.
            let later: State = kani::any();
            let older: u32 = kani::any();
            kani::assume(later.last >= next.last && older <= counter);
            assert!(!takes(&later, session, older, kani::any(), what));
        }
    }
}

/// ELC-I9. A "stop" always wins: new or old, it leaves the board idle, and no "arm" from before it is taken afterwards.
#[kani::proof]
#[kani::unwind(18)]
fn a_stop_always_wins() {
    let (state, counter, answers) = (any_state(), kani::any(), kani::any());
    kani::assume(state.link == Link::Linked);
    let stop = Event::Heard { session: state.session, counter, answers, what: What::Stop };
    let next = board::step(state, stop);
    assert!(next.mode == Mode::Idle && next.last >= counter);
    let arm: u32 = kani::any();
    kani::assume(arm < counter);
    assert!(!takes(&next, state.session, arm, kani::any(), What::Arm(kani::any())));
}

/// ELC-I10. Whatever the board is at, when neither an "arm" nor a "beat" is taken it stops: at the latest at the fourth tick.
/// What else comes between the ticks lengthens nothing.
#[kani::proof]
#[kani::unwind(18)]
fn a_board_that_hears_nothing_stops() {
    let mut state = any_state();
    let mut ticks = 0;
    while ticks <= LEASE_TICKS {
        let between: Event = kani::any();
        let gives = |state: &State| match between {
            Event::Heard { session, counter, answers, what: what @ (What::Arm(_) | What::Beat) } => {
                takes(state, session, counter, answers, what)
            }
            _ => false,
        };
        kani::assume(!gives(&state));
        state = board::step(board::step(state, between), Event::Tick);
        ticks += 1;
    }
    assert!(state.mode != Mode::Armed);
}

/// ELC-I9. A start, a new link and a link that is gone are quiet, and a new link holds no program. A frame that is not taken
/// changes nothing, and a slider or a piece of a program changes only the newest counter.
#[kani::proof]
#[kani::unwind(18)]
fn all_else_is_quiet() {
    let (state, event) = (any_state(), kani::any());
    let next = board::step(state, event);
    match event {
        Event::Linked if state.link == Link::Offered => {
            assert!(next.holds.is_none() && next.mode == Mode::Idle && next.last == 0 && next.tick == 0);
        }
        Event::Gone => assert!(next.link == Link::Alone && next.mode == Mode::Idle),
        Event::Heard { session, counter, answers, what } => {
            if !takes(&state, session, counter, answers, what) {
                assert!(next == state);
            } else if what == What::Other {
                assert!(next == State { last: counter, ..state });
            }
        }
        Event::Number(_) | Event::Connected | Event::Linked => assert!(next.mode == state.mode),
        _ => {}
    }
}

// ---- The board and its bytes

fn any_told_board() -> Board {
    let mut board = Board::new(PICO_W, kani::any(), Some(kani::any()));
    board.state = any_state();
    board.challenge = kani::any();
    board.link_key = kani::any();
    board.refused = kani::any();
    board.taker.taken = kani::any();
    kani::assume(board.taker.taken <= BYTES);
    if board.state.holds.is_some() {
        board.table = example();
    }
    board.now[0] = kani::any();
    board.now[1] = kani::any();
    kani::assume(board.now[0] >= 0 && board.now[0] <= 180 * ONE && board.now[1] >= 500 && board.now[1] <= 2400);
    board.asked[0] = kani::any();
    board.steps = kani::any();
    kani::assume(board.steps < 5);
    board
}

fn is_unchanged(a: &Board, b: &Board) -> bool {
    a.state == b.state
        && a.link_key == b.link_key
        && a.challenge == b.challenge
        && a.taker.taken == b.taker.taken
        && a.refused == b.refused
        && (a.table.values, a.table.channels) == (b.table.values, b.table.channels)
        && is_same_row(&a.now, &b.now)
        && is_same_row(&a.asked, &b.asked)
        && a.steps == b.steps
}

fn is_same_row(a: &[i64; VALUES], b: &[i64; VALUES]) -> bool {
    let mut at = 0;
    while at < VALUES {
        if a[at] != b[at] {
            return false;
        }
        at += 1;
    }
    true
}

/// ELC-I12, the board. Whatever bytes are written to it, up to one more than the longest frame: without the right proof of its
/// session, or of its offer, nothing changes. An answer to an offer links it and does nothing else.
#[kani::proof]
#[kani::stub(crate::bench::board::Board::take, any_take)]
#[kani::unwind(56)]
fn a_stranger_changes_nothing() {
    let mut board = any_told_board();
    let before = board;
    let (bytes, length): ([u8; LONGEST + 1], usize) = (kani::any(), kani::any());
    kani::assume(length <= LONGEST + 1);
    let cipher = Free::any();
    let session = kani::any::<u32>();
    kani::assume(length < 5 || session == u32::from_le_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]));
    board.hear_by(&cipher, &bytes[..length]);
    if is_unchanged(&before, &board) {
        return;
    }
    let at = below(PROOF);
    assert!(length >= HEAD + PROOF && bytes[length - PROOF + at] == cipher.first[at] && session == before.state.session);
    match before.state.link {
        Link::Alone => panic!(),
        Link::Offered => {
            assert!(bytes[0] == Kind::Hello as u8 && board.state.link == Link::Linked);
            assert!(!board.is_moving() && board.state.holds.is_none() && board.pin(0).is_none());
        }
        Link::Linked => assert!(board.refused != before.refused),
    }
}

/// Marks that a proved frame was taken. What `take` does is proved below.
fn any_take<C: Cipher>(board: &mut Board, _: &C, frame: &frame::Frame) {
    assert!(frame.session == board.state.session);
    board.refused = !board.refused;
}

/// What a "hello" is proved over: the word, the session, the board's challenge, the app's bytes and the version. And the key of
/// a session is over its number and the app's bytes.
#[kani::proof]
#[kani::unwind(18)]
fn a_hello_is_proved_over_all_that_makes_a_session() {
    struct Parts(u32, Sum, Sum);
    impl Cipher for Parts {
        fn hmac(&self, _: &Key, parts: &[&[u8]]) -> [u8; 32] {
            assert!(*parts[1] == self.0.to_le_bytes());
            if parts.len() == 5 {
                assert!(*parts[0] == *b"hello" && *parts[2] == self.1 && *parts[3] == self.2);
                assert!(*parts[4] == [frame::VERSION]);
            } else {
                assert!(parts.len() == 3 && *parts[0] == *b"session" && *parts[2] == self.2);
            }
            [0; 32]
        }
        fn sum(&self, _: &[u8]) -> Sum {
            panic!()
        }
    }
    let parts = Parts(kani::any(), kani::any(), kani::any());
    let key = kani::any();
    board::hello(&parts, &key, parts.0, &parts.1, &parts.2);
    board::session_key(&parts, &key, parts.0, &parts.2);
}

fn some_piece<const N: usize>(taker: &mut Taker<N>, _: u32, _: &[u8]) -> Result<(), Refused> {
    taker.taken = below(N + 1);
    if kani::any() { Ok(()) } else { Err(Refused::Piece) }
}

fn some_last<const N: usize>(taker: &mut Taker<N>, _: &impl Cipher, _: u32, _: &Sum) -> Result<Table, Refused> {
    taker.taken = 0;
    if kani::any() { Ok(example()) } else { Err(kani::any()) }
}

fn some_begin(_: &Table) -> [i64; VALUES] {
    [0; VALUES]
}

/// ELC-I11 and I15. A proved frame does to a board just what the step says: it moves as its state says, and only an idle board
/// loses or takes a program. A slider changes one number that is asked, of a live value, and no number that there is.
fn a_frame_of_a_kind(kind: Kind) {
    let mut board = any_told_board();
    kani::assume(board.state.link == Link::Linked);
    let before = board;
    let length = match kind {
        Kind::Arm | Kind::Last | Kind::Hello => 16,
        Kind::Set => 9,
        Kind::Piece => CONTENT,
        _ => 0,
    };
    let content: [u8; CONTENT] = kani::any();
    let frame = frame::frame(kind, before.state.session, kani::any(), kani::any(), &content[..length]);
    board.take(&Free::any(), &frame);
    assert!(stands(&board.state));
    // The table is there just when the state says that a program is held.
    assert!((board.table.channels > 0) == board.state.holds.is_some());
    if board.is_moving() && !before.is_moving() {
        assert!(kind == Kind::Arm);
    }
    if board.state.holds != before.state.holds {
        assert!(before.state.mode == Mode::Idle && matches!(kind, Kind::Piece | Kind::Last));
    }
    if before.is_moving() {
        assert!(board.taker.taken == before.taker.taken && is_same_row(&board.now, &before.now));
        assert!(is_same_row(&board.asked, &before.asked) || kind == Kind::Set);
    }
    if kind == Kind::Set {
        assert!(is_same_row(&board.now, &before.now) && board.asked[1] == before.asked[1]);
    }
    if frame.counter <= before.state.last && kind != Kind::Stop {
        assert!(is_unchanged(&before, &board));
    }
}

#[kani::proof]
#[kani::unwind(34)]
fn a_frame_that_moves_does_what_the_step_says() {
    a_frame_of_a_kind(Kind::Arm);
    a_frame_of_a_kind(Kind::Beat);
}

#[kani::proof]
#[kani::unwind(34)]
fn a_stop_and_a_slider_do_what_the_step_says() {
    a_frame_of_a_kind(Kind::Stop);
    a_frame_of_a_kind(Kind::Set);
}

#[kani::proof]
#[kani::stub(crate::bench::take::Taker::piece, some_piece)]
#[kani::unwind(34)]
fn a_piece_does_what_the_step_says() {
    a_frame_of_a_kind(Kind::Piece);
}

#[kani::proof]
#[kani::stub(crate::bench::take::Taker::last, some_last)]
#[kani::stub(crate::bench::table::begin, some_begin)]
#[kani::unwind(34)]
fn a_last_frame_does_what_the_step_says() {
    a_frame_of_a_kind(Kind::Last);
}

/// The board's own frames, sent back to it, and an answer to an offer that is over.
#[kani::proof]
#[kani::unwind(34)]
fn a_frame_that_is_not_for_a_board_does_nothing() {
    let mut board = any_told_board();
    let before = board;
    let content: [u8; CONTENT] = kani::any();
    let kinds = [(Kind::Offer, 21), (Kind::Tick, 20), (Kind::Hello, 16)];
    let mut at = 0;
    while at < 3 {
        let (kind, length) = kinds[at];
        board.take(&Free::any(), &frame::frame(kind, kani::any(), kani::any(), kani::any(), &content[..length]));
        at += 1;
    }
    assert!(is_unchanged(&before, &board));
}

/// The loop of a board: the values stand still while it is not armed, it speaks every fifth time and never to nobody, and a
/// pin of a board that is not armed gives what `unarmed` says.
#[kani::proof]
#[kani::stub(crate::bench::table::work_out, some_work_out)]
#[kani::unwind(26)]
fn a_board_goes_on_every_20_ms() {
    let mut board = any_told_board();
    let before = board;
    let sent = board.step_by(&Free::any());
    assert!(stands(&board.state) && board.steps < 5);
    assert!(before.is_moving() || is_same_row(&board.now, &before.now));
    assert!(board.now[0] >= 0 && board.now[0] <= 180 * ONE && (board.now[0] - before.now[0]).abs() <= 4_800_000);
    assert!(board.now[1] >= 500 && board.now[1] <= 2400);
    if before.steps != 4 {
        assert!(sent.is_none() && board.state == before.state);
    } else if let Some(packet) = &sent {
        let Some((frame, _)) = frame::read(packet.bytes()) else { panic!() };
        assert!(frame.session == board.state.session);
        if frame.kind == Kind::Tick {
            let Some(told) = Told::read(&frame.content) else { panic!() };
            assert!(board.is_linked() && frame.answers == board.state.tick && frame.counter == frame.answers);
            assert!(told.mode == board.state.mode && told.kind == PICO_W && told.refused == board.refused);
            assert!(told.holds == board.state.holds || board.state.holds == Some([0; 16]));
        } else {
            assert!(frame.kind == Kind::Offer && board.state.link == Link::Offered);
            assert!(Offer::read(&frame.content).challenge == board.challenge);
        }
    } else {
        assert!(board.state.link == Link::Alone);
    }
    if let Some((pin, now)) = board.pin(0) {
        assert!(pin == 15 && (board.is_moving() || now == Out::Level(false)));
    }
}

/// A board without a key speaks to nobody and asks for no number. A stranger who connects uses up no number.
#[kani::proof]
#[kani::unwind(18)]
fn a_connection_uses_up_no_number() {
    let mut board = any_told_board();
    let has_key: bool = kani::any();
    if !has_key {
        board.key = None;
        kani::assume(board.state.link == Link::Alone);
    }
    let before = board;
    board.connected_by(&Free::any(), kani::any());
    assert!(!board.is_moving());
    assert!(board.state.is_used == before.state.is_used && board.state.session == before.state.session);
    assert!((board.state.link == Link::Offered) == (has_key && !before.state.is_used));
    if !has_key {
        assert!(!board.wants_number() && board.state.link == Link::Alone);
    }
}

// ---- The app's step

/// What is true of the app at every moment.
fn is_right(state: &app::State) -> bool {
    (!state.is_allowed || (state.session != 0 && agrees(state))) && state.counter < u32::MAX
}

fn any_app() -> app::State {
    let state = kani::any();
    kani::assume(is_right(&state));
    state
}

/// ELC-I14, what of it two devices need. The person's word stands only while the board is of the open circuit's kind and holds the
/// open circuit's program, by the newest tick that was heard on this link. Only a tap gives it.
#[kani::proof]
#[kani::unwind(18)]
fn a_word_is_for_the_open_program() {
    assert!(is_right(&app::State::START));
    let (state, event) = (any_app(), kani::any());
    let next = app::step(state, event).next;
    assert!(is_right(&next));
    if next.is_allowed && !state.is_allowed {
        assert!(event == app::Event::Allow && !next.has_asked);
    }
    if matches!(event, app::Event::Open(_) | app::Event::TakeBack | app::Event::Gone | app::Event::Linked(_)) {
        assert!(!next.is_allowed || next == state);
    }
    assert!(!matches!(event, app::Event::Open(_)) || !next.is_allowed);
}

/// ELC-I9, I10 and I14. The app says "arm" or "beat" only to a tick that it has just heard, while the word stands and the board
/// holds the open program. It says "arm" once for each tap, and to an idle board.
#[kani::proof]
#[kani::unwind(18)]
fn all_that_moves_a_board_answers_a_tick() {
    let (state, event) = (any_app(), kani::any());
    let app::Step { next, say } = app::step(state, event);
    kani::cover!(matches!(say, Say::Arm { .. }));
    kani::cover!(matches!(say, Say::Beat { .. }));
    if let Say::Arm { answers, .. } | Say::Beat { answers } = say {
        let app::Event::Heard { session, tick, told } = event else { panic!() };
        assert!(answers == tick && tick > state.seen && session == state.session && next.told == Some(told));
        assert!(state.is_allowed && next.is_allowed && agrees(&next) && next.open == state.open);
        let Some(open) = state.open else { panic!() };
        match say {
            Say::Arm { names, .. } => {
                assert!(names == open.sum && !state.has_asked && next.has_asked && told.mode == Mode::Idle);
            }
            _ => assert!(state.has_asked && told.mode == Mode::Armed),
        }
    }
    if state.has_asked && !next.has_asked {
        assert!(!state.is_allowed || !next.is_allowed);
    }
}

/// ELC-I14. In the step that takes the word away the app says "stop", unless the link is what ended. And a board that is not idle
/// is told "stop" at each tick for as long as there is no word.
#[kani::proof]
#[kani::unwind(18)]
fn a_word_that_is_gone_is_a_stop() {
    let (state, event) = (any_app(), kani::any());
    let app::Step { next, say } = app::step(state, event);
    kani::assume(next.session == state.session);
    if state.is_allowed && !next.is_allowed {
        assert!(say == Say::Stop);
    }
    if let app::Event::Heard { session, tick, told } = event {
        if session == state.session && session != 0 && tick > state.seen && !next.is_allowed && told.mode != Mode::Idle {
            assert!(say == Say::Stop);
        }
    }
}

/// Every frame has a counter one higher than the last, below the one that the board refuses, and all before a new session are
/// of an older one.
#[kani::proof]
#[kani::unwind(18)]
fn every_frame_has_its_own_counter() {
    let (state, event) = (any_app(), kani::any());
    let app::Step { next, say } = app::step(state, event);
    if say == Say::Nothing {
        assert!(next.counter == state.counter || next.counter == 0);
    } else {
        assert!(next.counter == state.counter + 1 && next.counter != u32::MAX && next.session == state.session);
    }
    if next.session != state.session {
        assert!(next.session > state.session || next.session == 0);
        assert!(next.counter == 0 && next.told.is_none() && !next.is_allowed);
    }
}

// ---- The app and its bytes

fn any_told_app() -> App {
    let mut app = App::new(kani::any());
    app.state = any_app();
    app.link_key = kani::any();
    app
}

/// ELC-I12, the app. Whatever bytes come from a board, up to one more than the longest frame: without the right proof nothing
/// changes, and nothing that a board says makes the word stand.
#[kani::proof]
#[kani::unwind(56)]
fn a_false_board_changes_nothing() {
    let mut app = any_told_app();
    let before = app;
    let (bytes, length): ([u8; LONGEST + 1], usize) = (kani::any(), kani::any());
    kani::assume(length <= LONGEST + 1);
    let cipher = Free::any();
    let heard = app.hear_by(&cipher, &bytes[..length], kani::any());
    kani::cover!(matches!(heard, app::Heard::Taken(Some(_))));
    if app.state != before.state || matches!(heard, app::Heard::Taken(_)) {
        let at = below(PROOF);
        assert!(bytes[length - PROOF + at] == cipher.first[at]);
        assert!(bytes[0] == Kind::Offer as u8 || bytes[0] == Kind::Tick as u8);
    }
    assert!(!app.state.is_allowed || before.state.is_allowed);
    if matches!(heard, app::Heard::Version(_) | app::Heard::Stranger) {
        assert!(app.state == before.state && bytes[0] == Kind::Offer as u8);
    }
}

/// What the app says to an offer is taken by the board that made it, and both then have the same key. The cipher answers as a
/// function does: the same to the same question, which is a "hello", a key or an offer by its first byte.
#[kani::proof]
#[kani::unwind(56)]
fn an_offer_and_its_answer_make_a_link() {
    struct Same(Key);
    impl Cipher for Same {
        fn hmac(&self, _: &Key, parts: &[&[u8]]) -> [u8; 32] {
            match parts[0][0] {
                b'h' => [1; 32],
                b's' => self.0,
                _ => [2; 32],
            }
        }
        fn sum(&self, _: &[u8]) -> Sum {
            panic!()
        }
    }
    let cipher = Same(kani::any());
    let mut board = Board::new(PICO_W, 3, Some([1; 32]));
    let number: u32 = kani::any();
    kani::assume(number > 0);
    board.number(number);
    board.connected_by(&cipher, [0; 8]);
    board.steps = 4;
    let Some(offer) = board.step_by(&cipher) else { panic!() };
    let mut app = App::new([1; 32]);
    let own = kani::any();
    let app::Heard::Taken(Some(hello)) = app.hear_by(&cipher, offer.bytes(), own) else { panic!() };
    // The offer comes once more before the answer has arrived, and gets the same answer.
    assert!(app.hear_by(&cipher, offer.bytes(), kani::any()) == app::Heard::Taken(Some(hello)));
    board.hear_by(&cipher, hello.bytes());
    assert!(board.is_linked() && board.link_key == cipher.0 && app.link_key == cipher.0 && app.state.session == number);
    let linked = board;
    board.hear_by(&cipher, hello.bytes());
    assert!(is_unchanged(&linked, &board));
}

/// A program goes in pieces, each where the one before it ended, and the last frame says its length and its sum. Nothing goes to
/// a board that is not idle, is of another kind or holds it already. Programs of up to 60 bytes, from any place.
#[kani::proof]
#[kani::unwind(56)]
fn a_program_goes_piece_by_piece() {
    let mut app = any_told_app();
    app.sent = kani::any();
    app.sent_at = kani::any();
    let (program, length): ([u8; 60], usize) = (kani::any(), kani::any());
    kani::assume(length <= 60);
    let before = app;
    let from = before.sent.unwrap_or(0) as usize;
    kani::assume(from <= length);
    let Some(packet) = app.piece_by(&Free::any(), &program[..length]) else { return };
    let (Some(told), Some(open), Some((frame, _))) =
        (before.state.told, before.state.open, frame::read(packet.bytes()))
    else {
        panic!()
    };
    assert!(told.mode == Mode::Idle && told.kind == open.kind && told.holds != Some(open.sum) && length > 0);
    assert!(frame.answers as usize == from && frame.counter == before.state.counter + 1);
    assert!(app.state.is_allowed == before.state.is_allowed && frame.session == before.state.session);
    if from == length {
        assert!(frame.kind == Kind::Last && frame.content[..16] == open.sum && app.sent.is_none());
    } else {
        let at = below(CONTENT);
        assert!(frame.kind == Kind::Piece && app.sent == Some((from + frame.length) as u32));
        assert!(at >= frame.length || frame.content[at] == program[from + at]);
    }
    if before.sent.is_none() {
        assert!(before.state.seen >= before.sent_at && before.state.seen - before.sent_at >= AGAIN);
    }
}

/// A frame that the app writes is of the kind that its step says, with the counter of its step.
#[kani::proof]
#[kani::unwind(56)]
fn what_the_app_sends_is_what_its_step_says() {
    let mut app = any_told_app();
    let before = app;
    let open: Option<Open> = kani::any();
    let is_open: bool = kani::any();
    let sent = if is_open {
        app.open_by(&Free::any(), open)
    } else {
        app.set_by(&Free::any(), kani::any(), kani::any())
    };
    let Some(packet) = sent else { return };
    let Some((frame, _)) = frame::read(packet.bytes()) else { panic!() };
    assert!(frame.kind == if is_open { Kind::Stop } else { Kind::Set });
    assert!(frame.counter == before.state.counter + 1 && frame.session == before.state.session);
    assert!(is_open || agrees(&before.state));
}

// ---- The firmware's file

/// ELC-I13. For every size of an image: each block has an address of its own, a whole page inside the image's part of the flash,
/// but the last, which is the key's. No block touches the two sectors of the session's number.
#[kani::proof]
fn every_block_has_its_own_place() {
    let (kind, image, one, two): (u16, usize, u32, u32) = (kani::any(), kani::any(), kani::any(), kani::any());
    let Some(flash) = uf2::flash(kind) else { return };
    let Some(blocks) = flash.blocks(image) else {
        assert!(image == 0 || image > (2 << 20) - 3 * SECTOR as usize);
        return;
    };
    assert!(kind == PICO_W && flash.start == 0x1000_0000 && flash.length == 2 << 20 && flash.family == 0xE48B_FF56);
    assert!((blocks as usize - 1) * PAGE >= image && (blocks as usize - 2) * PAGE < image);
    kani::assume(one < blocks && two < blocks);
    let (a, b) = (flash.address(one, blocks), flash.address(two, blocks));
    assert!(a % PAGE as u32 == 0 && a >= flash.start && (one == two || a != b));
    if one + 1 == blocks {
        assert!(a == flash.key() && a % SECTOR == 0);
    } else {
        assert!(a - flash.start == one * PAGE as u32 && a + PAGE as u32 <= flash.key());
    }
    let copies = [flash.copy(0), flash.copy(1)];
    assert!(copies[0] == flash.key() + SECTOR && copies[1] == copies[0] + SECTOR);
    assert!(copies[1] + SECTOR == flash.start + flash.length);
}

fn number(block: &[u8; BLOCK], at: usize) -> u32 {
    u32::from_le_bytes([block[at], block[at + 1], block[at + 2], block[at + 3]])
}

/// ELC-I13. One block as it is written: its marks, its family, its place and its number of how many.
#[kani::proof]
#[kani::unwind(34)]
fn a_block_says_where_it_goes() {
    let (length, block): (usize, u32) = (kani::any(), kani::any());
    kani::assume(length <= 300);
    let Some(flash) = uf2::flash(PICO_W) else { panic!() };
    let mut out = [9; BLOCK];
    if !flash.write(&[0; 300][..length], &[0; 32], block, &mut out) {
        return;
    }
    let Some(blocks) = flash.blocks(length) else { panic!() };
    assert!(number(&out, 0) == 0x0A32_4655 && number(&out, 4) == 0x9E5D_5157 && number(&out, 508) == 0x0AB1_6F30);
    assert!(number(&out, 8) == 0x2000 && number(&out, 12) == flash.address(block, blocks) && number(&out, 16) == 256);
    assert!(number(&out, 20) == block && number(&out, 24) == blocks && number(&out, 28) == 0xE48B_FF56);
}

/// ELC-I13. The page of a block: the image's bytes with noughts after them, or the key. Images of up to 300 bytes, which are two pages; a longer one has more of the same.
#[kani::proof]
#[kani::unwind(34)]
fn a_block_holds_its_page() {
    let image: [u8; 300] = kani::any();
    let (length, block, key): (usize, u32, Key) = (kani::any(), kani::any(), kani::any());
    kani::assume(length <= 300);
    let Some(flash) = uf2::flash(PICO_W) else { panic!() };
    let mut out = [9; BLOCK];
    let is_written = flash.write(&image[..length], &key, block, &mut out);
    let Some(blocks) = flash.blocks(length) else {
        assert!(!is_written);
        return;
    };
    assert!(is_written == (block < blocks));
    let at = below(BLOCK);
    if !is_written {
        assert!(out[at] == 9);
        return;
    }
    let place = below(476);
    if block + 1 < blocks {
        let from = block as usize * PAGE + place;
        let meant = if place < PAGE && from < length { image[from] } else { 0 };
        assert!(out[32 + place] == meant);
    } else if place < KEY_PAGE {
        let mut page = [0; KEY_PAGE];
        page.copy_from_slice(&out[32..32 + KEY_PAGE]);
        assert!(uf2::read_key(&page) == Some(key));
    } else {
        assert!(out[32 + place] == 0);
    }
}

/// A page that was cut while it was written gives the key that was meant or none, and so does one that was never written.
#[kani::proof]
#[kani::unwind(34)]
fn a_key_is_whole_or_none() {
    let (key, left): (Key, [u8; KEY_PAGE]) = (kani::any(), kani::any());
    let mut at = 0;
    while at < 32 {
        kani::assume(left[8 + at] & key[at] == key[at] && left[40 + at] & !key[at] == !key[at]);
        at += 1;
    }
    let got = uf2::read_key(&left);
    kani::cover!(got.is_some());
    assert!(got.is_none() || got == Some(key));
    assert!(uf2::read_key(&[0xFF; KEY_PAGE]).is_none() && uf2::read_key(&[0; KEY_PAGE]).is_none());
}

// ---- The runs of the model

/// A frame, as the model has it.
#[derive(Clone, Copy)]
struct Frame {
    session: u32,
    counter: u32,
    answers: u32,
    what: What,
}

enum Did {
    Connect,
    Start,
    Quiet,
    Tick,
    Program,
    Take(Frame),
    /// A step of the app alone.
    Nothing,
}

/// A step of a run, what the board is at after it, and every frame that was ever sent, with whether the board can take it now.
struct Moment {
    did: Did,
    mode: Mode,
    session: u32,
    tick: u32,
    lease: u8,
    last: u32,
    holds: Option<Sum>,
    armed_for: Sum,
    air: &'static [(Frame, bool)],
}

#[path = "../../../specs/bench/DeviceLink/traces.rs"]
mod traces;

fn heard(frame: &Frame) -> Event {
    Event::Heard { session: frame.session, counter: frame.counter, answers: frame.answers, what: frame.what }
}

/// Takes the board through a run of `specs/bench/DeviceLink.tla` that TLC gave. At every moment the code stands where the model
/// does, and of all frames ever sent it takes just those that the model takes.
fn replay(run: &[Moment]) {
    let mut state = board::step(State::START, Event::Number(1));
    let mut at = 0;
    while at < run.len() {
        let moment = &run[at];
        state = match moment.did {
            Did::Connect => {
                let state = board::step(board::step(state, Event::Gone), Event::Number(moment.session));
                board::step(board::step(state, Event::Connected), Event::Linked)
            }
            Did::Start => board::step(State::START, Event::Number(moment.session)),
            Did::Quiet => board::step(state, Event::Gone),
            Did::Tick => board::step(state, Event::Tick),
            Did::Program => match moment.holds {
                Some(sum) => board::step(state, Event::Program(sum)),
                None => board::step(state, Event::Forget),
            },
            Did::Take(frame) => board::step(state, heard(&frame)),
            Did::Nothing => state,
        };
        assert!(state.mode == moment.mode && state.session == moment.session && state.tick == moment.tick);
        assert!(state.lease == moment.lease && state.last == moment.last && state.holds == moment.holds);
        assert!(state.mode != Mode::Armed || state.armed_for == moment.armed_for);
        let mut one = 0;
        while one < moment.air.len() {
            let (frame, can) = &moment.air[one];
            assert!(takes(&state, frame.session, frame.counter, frame.answers, frame.what) == *can);
            one += 1;
        }
        at += 1;
    }
    assert!(at > 10);
}

#[kani::proof]
#[kani::unwind(18)]
fn the_board_follows_the_model_until_it_stops_by_itself() {
    replay(traces::STOPS_BY_ITSELF);
}

#[kani::proof]
#[kani::unwind(18)]
fn the_board_follows_the_model_to_a_second_arm() {
    replay(traces::SECOND_ARM);
}

#[kani::proof]
#[kani::unwind(18)]
fn the_board_follows_the_model_over_a_new_link() {
    replay(traces::NEW_LINK);
}

#[kani::proof]
#[kani::unwind(18)]
fn the_board_follows_the_model_to_another_program() {
    replay(traces::ANOTHER_PROGRAM);
}

/// Two sums are the same only when every byte is.
#[kani::proof]
#[kani::unwind(18)]
fn a_sum_is_compared_whole() {
    let (a, b): (Sum, Sum) = (kani::any(), kani::any());
    assert!(is_same(&a, &b) == (a == b));
}
