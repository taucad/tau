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
pub struct Value {
    pub least: i64,
    pub most: i64,
    /// How far it may change in a second. `None`: it may jump.
    pub per_second: Option<i64>,
    /// What it is when a program is taken, and after every start.
    pub start: i64,
    /// A person or the app moves it, by a frame. Otherwise its formula does.
    pub is_live: bool,
    /// Used steps of `formula`. Nought for a live value and for a constant.
    pub steps: u8,
    pub formula: [Step; STEPS],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// High while its value is not nought.
    Level,
    /// A wave of `period` microseconds that is high for its value, counted in microseconds and held to the period.
    Pwm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unarmed {
    Low,
    High,
    Open,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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

/// What a formula gives from the present numbers. `None` when it divides by nought, takes from an empty stack, fills it,
/// reads a value that is not earlier than `own`, or does not end with one number. The value then keeps what it has. The
/// taker of a program refuses a table that has such a formula for some numbers of its values, where it can tell: every
/// case here but division by nought.
pub fn work_out(formula: &[Step], own: usize, now: &[i64; VALUES]) -> Option<i64> {
    let mut stack = [0i64; DEEP];
    let mut deep = 0;
    let mut at = 0;
    while at < formula.len() {
        let step = formula[at];
        at += 1;
        let put = match step {
            Step::Number(number) => held(number as i128),
            Step::Value(which) => {
                if which as usize >= own {
                    return None;
                }
                now[which as usize]
            }
            _ => {
                if deep < 2 {
                    return None;
                }
                let (a, b) = (stack[deep - 2] as i128, stack[deep - 1] as i128);
                deep -= 2;
                match step {
                    Step::Add => held(a + b),
                    Step::Subtract => held(a - b),
                    Step::Multiply => held(a * b / ONE as i128),
                    Step::Divide => {
                        if b == 0 {
                            return None;
                        }
                        held(a * ONE as i128 / b)
                    }
                    Step::Least => held(if a < b { a } else { b }),
                    _ => held(if a > b { a } else { b }),
                }
            }
        };
        if deep == DEEP {
            return None;
        }
        stack[deep] = put;
        deep += 1;
    }
    if deep == 1 { Some(stack[0]) } else { None }
}

/// One tick of `millis` thousandths of a second: each value in turn goes toward what is wanted of it, no faster than it
/// may and never outside its least and most (ELC-I15). `asked` is what the newest frames asked of the live values.
pub fn tick(table: &Table, now: &mut [i64; VALUES], asked: &[i64; VALUES], millis: u32) {
    let mut at = 0;
    while at < table.values as usize && at < VALUES {
        let value = &table.value[at];
        let steps = if (value.steps as usize) < STEPS { value.steps as usize } else { STEPS };
        let wanted = if value.is_live {
            Some(asked[at])
        } else if steps == 0 {
            Some(value.start)
        } else {
            work_out(&value.formula[..steps], at, now)
        };
        if let Some(wanted) = wanted {
            let mut to = wanted as i128;
            if let Some(per_second) = value.per_second {
                let far = if per_second < 0 { 0 } else { per_second as i128 * millis as i128 / 1000 };
                let from = now[at] as i128;
                if to > from + far {
                    to = from + far;
                }
                if to < from - far {
                    to = from - far;
                }
            }
            if to > value.most as i128 {
                to = value.most as i128;
            }
            if to < value.least as i128 {
                to = value.least as i128;
            }
            now[at] = to as i64;
        }
        at += 1;
    }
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
pub const BYTES: usize = 4 + VALUES * (35 + STEPS * 9) + CHANNELS * 8;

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
/// The present number of a value is not in it, so moving a slider changes neither the sum nor the program's name.
pub fn write(table: &Table, to: &mut [u8; BYTES]) -> usize {
    let mut at = 0;
    let mut put = |bytes: &[u8]| {
        let mut one = 0;
        while one < bytes.len() {
            to[at] = bytes[one];
            at += 1;
            one += 1;
        }
    };
    let values = if (table.values as usize) < VALUES { table.values as usize } else { VALUES };
    let channels = if (table.channels as usize) < CHANNELS { table.channels as usize } else { CHANNELS };
    put(&[b'T', b'0' + SCHEMA, values as u8, channels as u8]);
    for value in &table.value[..values] {
        put(&[value.is_live as u8 | (value.per_second.is_some() as u8) << 1]);
        put(&value.least.to_le_bytes());
        put(&value.most.to_le_bytes());
        put(&value.per_second.unwrap_or(0).to_le_bytes());
        put(&value.start.to_le_bytes());
        let steps = if (value.steps as usize) < STEPS { value.steps as usize } else { STEPS };
        put(&[steps as u8]);
        for step in &value.formula[..steps] {
            match *step {
                Step::Number(number) => {
                    put(&[0]);
                    put(&number.to_le_bytes());
                }
                Step::Value(which) => put(&[1, which]),
                Step::Add => put(&[2]),
                Step::Subtract => put(&[3]),
                Step::Multiply => put(&[4]),
                Step::Divide => put(&[5]),
                Step::Least => put(&[6]),
                Step::Most => put(&[7]),
            }
        }
    }
    for channel in &table.channel[..channels] {
        put(&[channel.pin, channel.kind as u8]);
        put(&channel.period.to_le_bytes());
        put(&[channel.value, channel.unarmed as u8]);
    }
    at
}
