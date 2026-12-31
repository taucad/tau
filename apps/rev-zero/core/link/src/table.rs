//! A program as a table, schema 1: values, formulas and channels.
//!
//! A number of the table is a whole count of millionths, so that the app and the board, which has no floating point, work
//! out the same bits. Seconds in millionths are microseconds.

pub const SCHEMA: u8 = 1;
pub const VALUES: usize = 8;
pub const CHANNELS: usize = 8;
pub const STEPS: usize = 16;
pub const DEEP: usize = 8;
/// One whole, in the table's numbers.
pub const ONE: i64 = 1_000_000;
/// No number of a table or of its working is beyond this, either way. About a million wholes.
pub const BOUND: i64 = 1 << 40;

/// One step of a formula, read from left to right with a stack of at most [`DEEP`] numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Step {
    /// Puts a number on the stack.
    Number(i64),
    /// Puts the present number of an earlier value on the stack.
    Value(u8),
    Add,
    Subtract,
    Multiply,
    Divide,
    Least,
    Most,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Value {
    pub least: i64,
    pub most: i64,
    /// How far it may change in a second. `None`: it may jump.
    pub per_second: Option<i64>,
    /// What it is when a program is taken, before any frame has asked for another.
    pub start: i64,
    /// A person or the app moves it, by a frame. Otherwise its formula does.
    pub is_live: bool,
    /// Used steps of `formula`. Nought for a live value and for a constant.
    pub steps: u8,
    pub formula: [Step; STEPS],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Kind {
    /// High while its value is not nought.
    Level,
    /// A wave of `period` microseconds that is high for its value, counted in microseconds and held to the period.
    Pwm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Unarmed {
    Low,
    High,
    Open,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Channel {
    /// The pin, as the board's kind numbers its pins (GPIO 15 is 15).
    pub pin: u8,
    pub kind: Kind,
    pub period: u32,
    /// The value that it follows.
    pub value: u8,
    pub unarmed: Unarmed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Table {
    pub values: u8,
    pub value: [Value; VALUES],
    pub channels: u8,
    pub channel: [Channel; CHANNELS],
}

/// What a pin does at a moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Out {
    Open,
    Level(bool),
    Wave { period: u32, high: u32 },
}

fn held(number: i128) -> i64 {
    if number > BOUND as i128 {
        BOUND
    } else if number < -(BOUND as i128) {
        -BOUND
    } else {
        number as i64
    }
}

/// How deep the stack is after a step. `None` when the step takes from an empty stack, fills it, or reads a value that is not
/// earlier than `own`. The evaluator and the taker's look at a table both ask this, so what the one lets by the other can do.
pub(crate) fn depth(step: Step, own: usize, deep: usize) -> Option<usize> {
    match step {
        Step::Value(which) if which as usize >= own || which as usize >= VALUES => None,
        Step::Number(_) | Step::Value(_) => {
            if deep < DEEP {
                Some(deep + 1)
            } else {
                None
            }
        }
        _ => {
            if (2..=DEEP).contains(&deep) {
                Some(deep - 1)
            } else {
                None
            }
        }
    }
}

/// Two numbers into one, held to the bound. `None` when it divides by nought.
pub(crate) fn join(step: Step, a: i64, b: i64) -> Option<i64> {
    let (a, b) = (a as i128, b as i128);
    Some(held(match step {
        Step::Add => a + b,
        Step::Subtract => a - b,
        Step::Multiply => a * b / ONE as i128,
        Step::Divide => {
            if b == 0 {
                return None;
            }
            a * ONE as i128 / b
        }
        Step::Least => {
            if a < b {
                a
            } else {
                b
            }
        }
        _ => {
            if a > b {
                a
            } else {
                b
            }
        }
    }))
}

/// One step of a formula. Gives how deep the stack is after it.
pub(crate) fn work(
    stack: &mut [i64; DEEP],
    deep: usize,
    step: Step,
    own: usize,
    now: &[i64; VALUES],
) -> Option<usize> {
    let after = depth(step, own, deep)?;
    stack[after - 1] = match step {
        Step::Number(number) => held(number as i128),
        Step::Value(which) => held(now[which as usize] as i128),
        _ => join(step, stack[deep - 2], stack[deep - 1])?,
    };
    Some(after)
}

/// What a formula gives from the present numbers. `None` when it divides by nought, or is no formula ([`is_formula`]). The value
/// then keeps what it has.
pub fn work_out(formula: &[Step], own: usize, now: &[i64; VALUES]) -> Option<i64> {
    let mut stack = [0i64; DEEP];
    let mut deep = 0;
    let mut at = 0;
    while at < formula.len() {
        deep = work(&mut stack, deep, formula[at], own, now)?;
        at += 1;
    }
    if deep == 1 { Some(stack[0]) } else { None }
}

/// Whether steps make a formula for the value `own`: each has what it takes, the stack never fills, each value that is read
/// stands earlier, and one number is left.
pub fn is_formula(formula: &[Step], own: usize) -> bool {
    let mut deep = 0;
    let mut at = 0;
    while at < formula.len() {
        match depth(formula[at], own, deep) {
            Some(after) => deep = after,
            None => return false,
        }
        at += 1;
    }
    deep == 1
}

/// The formula of a value, at most [`STEPS`] steps.
fn formula(value: &Value) -> &[Step] {
    &value.formula[..if (value.steps as usize) < STEPS { value.steps as usize } else { STEPS }]
}

/// Where a value goes when `wanted` is wanted of it, never outside its least and most: in one tick no further than it may, or
/// before the first one (`passes` is false), when no time has passed.
pub(crate) fn toward(value: &Value, from: i64, wanted: i64, passes: bool) -> i64 {
    let from = held(from as i128);
    let mut to = held(wanted as i128);
    if let Some(per_second) = value.per_second {
        let per_second = held(per_second as i128);
        let far = if per_second > 0 && passes { per_second / SLOWEST } else { 0 };
        if to > from + far {
            to = from + far;
        }
        if to < from - far {
            to = from - far;
        }
    }
    if to > value.most {
        to = value.most;
    }
    if to < value.least {
        to = value.least;
    }
    held(to as i128)
}

fn go_on(table: &Table, now: &mut [i64; VALUES], asked: &[i64; VALUES], passes: bool) {
    let mut at = 0;
    while at < table.values as usize && at < VALUES {
        let value = &table.value[at];
        let wanted = if value.is_live {
            Some(asked[at])
        } else if value.steps == 0 {
            Some(value.start)
        } else {
            work_out(formula(value), at, now)
        };
        if let Some(wanted) = wanted {
            now[at] = toward(value, now[at], wanted, passes);
        }
        at += 1;
    }
}

/// How long one [`tick`] is, in thousandths of a second. The loop of a board and a trial in the app both call it so often, so a
/// value goes the same way in both.
pub const STEP_MILLIS: u32 = 20;

/// One tick, [`STEP_MILLIS`] long: each value in turn goes toward what is wanted of it, no faster than it may and never outside
/// its least and most (ELC-I15). `asked` is what the newest frames asked of the live values, and [`begin`] before any.
pub fn tick(table: &Table, now: &mut [i64; VALUES], asked: &[i64; VALUES]) {
    go_on(table, now, asked, true);
}

/// The numbers that a program begins with: each value's start, and a formula that may jump is worked out from them. It is also
/// what is asked of the live values before anybody moved them.
pub fn begin(table: &Table) -> [i64; VALUES] {
    let mut now = [0; VALUES];
    let mut at = 0;
    while at < VALUES {
        now[at] = table.value[at].start;
        at += 1;
    }
    let asked = now;
    go_on(table, &mut now, &asked, false);
    now
}

/// Why a table is not run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Fault {
    /// It has more values or channels than fit.
    Count,
    /// A least is above its most, or a start, a least or a most is beyond [`BOUND`]. A start outside its least and most is one too.
    Range,
    /// A value changes by less than a millionth in a tick, or by a number below nought or beyond [`BOUND`], so it would never move.
    Speed,
    /// The steps of a value are no formula, or a value that a person moves has steps.
    Formula,
    /// A channel follows a value that there is not.
    Follows,
    /// A wave has no length.
    Period,
    /// Two channels are on one pin.
    Pin,
}

/// How many ticks a second has. A `per_second` below it is less than a millionth in each and would never move.
pub const SLOWEST: i64 = 1000 / STEP_MILLIS as i64;

/// Whether the evaluator can run a value.
pub(crate) fn look_at_value(value: &Value, own: usize) -> Result<(), Fault> {
    let is_near = |number: i64| (-BOUND..=BOUND).contains(&number);
    if !is_near(value.least) || !is_near(value.most) || value.start < value.least || value.start > value.most {
        return Err(Fault::Range);
    }
    if !(SLOWEST..=BOUND).contains(&value.per_second.unwrap_or(BOUND)) {
        return Err(Fault::Speed);
    }
    if value.steps as usize > STEPS || (value.is_live && value.steps != 0) {
        return Err(Fault::Formula);
    }
    if value.steps != 0 && !is_formula(formula(value), own) {
        return Err(Fault::Formula);
    }
    Ok(())
}

/// Whether a table can be run. A board takes no other, and the app asks before it sends one. In a table that passes, a formula
/// gives nothing only when it divides by nought.
pub fn look_at(table: &Table) -> Result<(), Fault> {
    let (values, channels) = (table.values as usize, table.channels as usize);
    if values > VALUES || channels > CHANNELS {
        return Err(Fault::Count);
    }
    let mut at = 0;
    while at < values {
        look_at_value(&table.value[at], at)?;
        at += 1;
    }
    at = 0;
    while at < channels {
        let channel = &table.channel[at];
        if channel.value as usize >= values {
            return Err(Fault::Follows);
        }
        if channel.kind == Kind::Pwm && channel.period == 0 {
            return Err(Fault::Period);
        }
        let mut other = 0;
        while other < at {
            if table.channel[other].pin == channel.pin {
                return Err(Fault::Pin);
            }
            other += 1;
        }
        at += 1;
    }
    Ok(())
}

/// What a channel's pin does. A board that is not armed gives what `unarmed` says, whatever the values are.
pub fn out(channel: &Channel, now: &[i64; VALUES], is_armed: bool) -> Out {
    if !is_armed {
        return match channel.unarmed {
            Unarmed::Low => Out::Level(false),
            Unarmed::High => Out::Level(true),
            Unarmed::Open => Out::Open,
        };
    }
    let number = if (channel.value as usize) < VALUES { now[channel.value as usize] } else { 0 };
    match channel.kind {
        Kind::Level => Out::Level(number != 0),
        Kind::Pwm => {
            let high = if number < 0 {
                0
            } else if number > channel.period as i64 {
                channel.period
            } else {
                number as u32
            };
            Out::Wave { period: channel.period, high }
        }
    }
}

/// The most bytes that a table is when it is sent.
pub const BYTES: usize = 4 + VALUES * (34 + STEPS * 9) + CHANNELS * 8;

/// Where the next byte goes. What does not fit is left out, and `BYTES` is such that nothing is.
pub(crate) struct Pen<'a> {
    pub to: &'a mut [u8],
    pub at: usize,
}

impl Pen<'_> {
    fn put(&mut self, bytes: &[u8]) {
        let mut one = 0;
        while one < bytes.len() {
            if self.at < self.to.len() {
                self.to[self.at] = bytes[one];
                self.at += 1;
            }
            one += 1;
        }
    }
}

/// Where the next byte is read.
pub(crate) struct Finger<'a> {
    pub from: &'a [u8],
    pub at: usize,
}

impl Finger<'_> {
    pub(crate) fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        if self.at > self.from.len() || self.from.len() - self.at < N {
            return None;
        }
        let mut out = [0; N];
        let mut one = 0;
        while one < N {
            out[one] = self.from[self.at + one];
            one += 1;
        }
        self.at += N;
        Some(out)
    }

    fn byte(&mut self) -> Option<u8> {
        let [byte] = self.take()?;
        Some(byte)
    }

    fn number(&mut self) -> Option<i64> {
        Some(i64::from_le_bytes(self.take()?))
    }
}

pub(crate) fn write_step(pen: &mut Pen, step: Step) {
    match step {
        Step::Number(number) => {
            pen.put(&[0]);
            pen.put(&number.to_le_bytes());
        }
        Step::Value(which) => pen.put(&[1, which]),
        Step::Add => pen.put(&[2]),
        Step::Subtract => pen.put(&[3]),
        Step::Multiply => pen.put(&[4]),
        Step::Divide => pen.put(&[5]),
        Step::Least => pen.put(&[6]),
        Step::Most => pen.put(&[7]),
    }
}

pub(crate) fn read_step(finger: &mut Finger) -> Option<Step> {
    Some(match finger.byte()? {
        0 => Step::Number(finger.number()?),
        1 => Step::Value(finger.byte()?),
        2 => Step::Add,
        3 => Step::Subtract,
        4 => Step::Multiply,
        5 => Step::Divide,
        6 => Step::Least,
        7 => Step::Most,
        _ => return None,
    })
}

/// A value but for its steps.
pub(crate) fn write_value(pen: &mut Pen, value: &Value) {
    pen.put(&[value.is_live as u8 | (value.per_second.is_some() as u8) << 1]);
    pen.put(&value.least.to_le_bytes());
    pen.put(&value.most.to_le_bytes());
    pen.put(&value.per_second.unwrap_or(0).to_le_bytes());
    pen.put(&value.start.to_le_bytes());
    pen.put(&[formula(value).len() as u8]);
}

pub(crate) fn read_value(finger: &mut Finger) -> Option<Value> {
    let flags = finger.byte()?;
    let (least, most, per_second, start) = (finger.number()?, finger.number()?, finger.number()?, finger.number()?);
    let steps = finger.byte()?;
    if flags > 3 || (flags & 2 == 0 && per_second != 0) || steps as usize > STEPS {
        return None;
    }
    let per_second = if flags & 2 == 0 { None } else { Some(per_second) };
    Some(Value { least, most, per_second, start, is_live: flags & 1 == 1, steps, formula: [Step::Add; STEPS] })
}

pub(crate) fn write_channel(pen: &mut Pen, channel: &Channel) {
    pen.put(&[channel.pin, channel.kind as u8]);
    pen.put(&channel.period.to_le_bytes());
    pen.put(&[channel.value, channel.unarmed as u8]);
}

pub(crate) fn read_channel(finger: &mut Finger) -> Option<Channel> {
    let pin = finger.byte()?;
    let kind = match finger.byte()? {
        0 => Kind::Level,
        1 => Kind::Pwm,
        _ => return None,
    };
    let period = u32::from_le_bytes(finger.take()?);
    let value = finger.byte()?;
    let unarmed = match finger.byte()? {
        0 => Unarmed::Low,
        1 => Unarmed::High,
        2 => Unarmed::Open,
        _ => return None,
    };
    Some(Channel { pin, kind, period, value, unarmed })
}

/// A table as it is sent, and as its sum is made (the first 16 bytes of SHA-256 over these bytes). All numbers have
/// their low byte first. Returns the count of bytes.
///
/// ```text
/// "T" "1"  values  channels
/// for each value:   flags (1 live, 2 has per-second)  least 8  most 8  per-second 8  start 8  steps 1  the steps
///   a step:         0 number, then 8 bytes; 1 value, then 1 byte; 2 add; 3 subtract; 4 multiply; 5 divide; 6 least; 7 most
/// for each channel: pin 1  kind 1 (0 level, 1 pwm)  period 4  value 1  unarmed 1 (0 low, 1 high, 2 open)
/// ```
///
/// The present number of a value is not in it, so moving a slider changes neither the sum nor the program's name. What stands in
/// an array beyond its count is not sent, so two tables are the same program when these bytes are, not when they are equal.
pub fn write(table: &Table, to: &mut [u8; BYTES]) -> usize {
    let mut pen = Pen { to, at: 0 };
    let values = if (table.values as usize) < VALUES { table.values as usize } else { VALUES };
    let channels = if (table.channels as usize) < CHANNELS { table.channels as usize } else { CHANNELS };
    pen.put(&[b'T', b'0' + SCHEMA, values as u8, channels as u8]);
    let mut at = 0;
    while at < values {
        let value = &table.value[at];
        write_value(&mut pen, value);
        let steps = formula(value);
        let mut one = 0;
        while one < steps.len() {
            write_step(&mut pen, steps[one]);
            one += 1;
        }
        at += 1;
    }
    at = 0;
    while at < channels {
        write_channel(&mut pen, &table.channel[at]);
        at += 1;
    }
    pen.at
}

/// Why bytes are no table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unread {
    /// It is a table of a schema that this side does not know.
    Schema,
    Form,
}

const NONE: Value = Value {
    least: 0,
    most: 0,
    per_second: None,
    start: 0,
    is_live: false,
    steps: 0,
    formula: [Step::Add; STEPS],
};

impl Table {
    /// Without values and channels. What stands beyond a count is like this in every table that was read.
    pub const EMPTY: Table = Table {
        values: 0,
        value: [NONE; VALUES],
        channels: 0,
        channel: [Channel { pin: 0, kind: Kind::Level, period: 0, value: 0, unarmed: Unarmed::Low }; CHANNELS],
    };
}

/// The table that [`write`] made these bytes of. Bytes that it never makes are refused, so one program has one sum.
pub fn read(bytes: &[u8]) -> Result<Table, Unread> {
    match bytes {
        [b'T', schema, ..] if *schema != b'0' + SCHEMA => return Err(Unread::Schema),
        _ => {}
    }
    let mut table = Table::EMPTY;
    match read_into(bytes, &mut table) {
        Some(()) => Ok(table),
        None => Err(Unread::Form),
    }
}

/// `Some` when every byte was read. Otherwise the table holds what was read before the fault.
fn read_into(bytes: &[u8], table: &mut Table) -> Option<()> {
    let mut finger = Finger { from: bytes, at: 0 };
    let [mark, schema, values, channels] = finger.take()?;
    if mark != b'T' || schema != b'0' + SCHEMA || values as usize > VALUES || channels as usize > CHANNELS {
        return None;
    }
    (table.values, table.channels) = (values, channels);
    let mut at = 0;
    while at < values as usize {
        table.value[at] = read_value(&mut finger)?;
        let steps = table.value[at].steps as usize;
        let mut one = 0;
        while one < steps {
            table.value[at].formula[one] = read_step(&mut finger)?;
            one += 1;
        }
        at += 1;
    }
    at = 0;
    while at < channels as usize {
        table.channel[at] = read_channel(&mut finger)?;
        at += 1;
    }
    if finger.at == bytes.len() { Some(()) } else { None }
}
