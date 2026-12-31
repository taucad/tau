//! Turns the program of a model into the table that a board runs (`core/link/src/table.rs`), and refuses by name what does not
//! fit.
//!
//! Nothing here decides what a table may hold: `table::look_at` and `board::fits` do, which are proved. This reads the text of a
//! formula, each sign of it into the step of the same name. How far a value can go is in `program/reach.rs`.

mod reach;

use openrscad_syntax::ast::{BinOp, Expr, Stmt, UnOp};
use rev_zero_link::board::{fits, kind_of};
use rev_zero_link::table::{self, BOUND, CHANNELS, Channel, Fault, Kind, ONE, STEPS, Step, Table, Unarmed, VALUES, Value};

use super::circuit::{self, ChannelKind, Circuit};
use super::names;
use crate::protocol::facts::ready;

use reach::Uncounted;
pub use reach::{millionths as counted, reach};

/// What a board does, as the file says it.
#[derive(Clone, Debug, PartialEq)]
pub struct Program {
    /// The path of its prim.
    pub path: String,
    /// The part that runs it.
    pub controller: u32,
    /// The kind of board, as the file calls it.
    pub board: String,
    /// In the order of their names, so that two files that say the same have one table.
    pub values: Vec<Said>,
    /// For each channel of this controller, in the order of the circuit's, the value that it follows.
    pub follows: Vec<u32>,
}

/// One value of a program.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Said {
    pub name: String,
    pub start: f64,
    pub least: Option<f64>,
    pub most: Option<f64>,
    pub per_second: Option<f64>,
    /// A person or the app moves it.
    pub is_live: bool,
    /// The formula that it follows.
    pub is: Option<String>,
    pub unit: Option<String>,
}

/// What a table cannot hold.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
pub enum Unfit {
    #[error("a board keeps {most} {what} and this program has {count}")]
    Count { what: &'static str, count: usize, most: usize },
    #[error("a person moves “{0}”, so it cannot follow a formula as well")]
    LiveFormula(String),
    #[error("{number} in “{of}” is nought on the board, which counts in millionths")]
    TooSmall { of: String, number: f64 },
    #[error("{number} in “{of}” is more than a board can count, which is {}", BOUND / ONE)]
    TooLarge { of: String, number: f64 },
    #[error("“{of}” follows “{formula}”, which is no formula")]
    NoFormula { of: String, formula: String },
    #[error("“{of}” follows a formula with “{word}”, which a board does not know. It takes numbers, names of other values, + - * /, min(a, b) and max(a, b)")]
    Word { of: String, word: String },
    #[error("the formula of “{of}” has {count} steps, and a board takes {STEPS}")]
    Steps { of: String, count: usize },
    #[error("these follow each other in a circle: {0}")]
    Circle(String),
    #[error("“{of}”: {}", words(.fault))]
    Value { of: String, fault: Fault },
    #[error("{}", words(.0))]
    Table(Fault),
    #[error("the board has no such pins, or cannot make those waves together")]
    Board,
}

fn words(fault: &Fault) -> &'static str {
    match fault {
        Fault::Count => "there are more values or channels than a board keeps",
        Fault::Range => "its number is not between its least and its most, or one of them is more than a board can count",
        Fault::Speed => "it may change so little in a second that it would never move",
        Fault::Formula => "its formula has brackets in more than eight levels",
        Fault::Follows => "a channel follows a value that is not there",
        Fault::Period => "a wave has no length",
        Fault::Pin => "two channels are on one pin",
    }
}

/// More than this is no formula that a person reads, and brackets in brackets take room to read.
const LONGEST: usize = 400;

fn millionths(of: &str, number: f64) -> Result<i64, Unfit> {
    let of = || of.to_owned();
    reach::millionths(number).map_err(|why| match why {
        Uncounted::TooSmall => Unfit::TooSmall { of: of(), number },
        Uncounted::TooLarge => Unfit::TooLarge { of: of(), number },
    })
}

/// The formula of `of`, read as every formula of an assembly is (`formula.rs`), but by its own words, so that one that a board
/// does not know can be named.
fn read(of: &str, text: &str) -> Result<Expr, Unfit> {
    let no = || Unfit::NoFormula { of: of.to_owned(), formula: text.to_owned() };
    if text.len() > LONGEST {
        return Err(no());
    }
    let mut program = openrscad_syntax::parse(&format!("it = {text};")).map_err(|_| no())?;
    match (program.pop(), program.is_empty()) {
        (Some(only), true) => match only.node {
            Stmt::Assign { value, .. } => Ok(value),
            _ => Err(no()),
        },
        _ => Err(no()),
    }
}

/// Every name in a formula.
fn names_in(from: &Expr, see: &mut impl FnMut(&str)) {
    match from {
        Expr::Ident(name) => see(name),
        Expr::Unary { expr, .. } => names_in(expr, see),
        Expr::Binary { lhs, rhs, .. } => {
            names_in(lhs, see);
            names_in(rhs, see);
        }
        Expr::Call { args, .. } => args.iter().for_each(|arg| names_in(&arg.value, see)),
        // What else there is, a board does not know, and `write` says so.
        _ => {}
    }
}

/// Writes a formula out: left, right, then what is done with them.
fn write(of: &str, from: &Expr, place: &impl Fn(&str) -> Option<u8>, steps: &mut Vec<Step>) -> Result<(), Unfit> {
    let no = |word: &str| Err(Unfit::Word { of: of.to_owned(), word: word.to_owned() });
    let (a, b, step) = match from {
        Expr::Number(number) => {
            steps.push(Step::Number(millionths(of, *number)?));
            return Ok(());
        }
        Expr::Ident(name) => {
            let Some(place) = place(name) else { return no(name) };
            steps.push(Step::Value(place));
            return Ok(());
        }
        Expr::Unary { op: UnOp::Pos, expr } => return write(of, expr, place, steps),
        Expr::Unary { op: UnOp::Neg, expr } => {
            let Expr::Number(number) = **expr else { return no("-") };
            steps.push(Step::Number(-millionths(of, number)?));
            return Ok(());
        }
        Expr::Unary { op: UnOp::Not, .. } => return no("!"),
        Expr::Binary { op, lhs, rhs } => {
            let step = match op {
                BinOp::Add => Step::Add,
                BinOp::Sub => Step::Subtract,
                BinOp::Mul => Step::Multiply,
                BinOp::Div => Step::Divide,
                BinOp::Mod => return no("%"),
                BinOp::Pow => return no("^"),
                BinOp::Eq => return no("=="),
                BinOp::Ne => return no("!="),
                BinOp::Lt => return no("<"),
                BinOp::Le => return no("<="),
                BinOp::Gt => return no(">"),
                BinOp::Ge => return no(">="),
                BinOp::And => return no("&&"),
                BinOp::Or => return no("||"),
            };
            (&**lhs, &**rhs, step)
        }
        Expr::Call { name, args } => {
            let step = match name.as_str() {
                "min" => Step::Least,
                "max" => Step::Most,
                _ => return no(name),
            };
            let [a, b] = args.as_slice() else { return no(name) };
            if a.name.is_some() || b.name.is_some() {
                return no(name);
            }
            (&a.value, &b.value, step)
        }
        Expr::Bool(value) => return no(if *value { "true" } else { "false" }),
        Expr::Ternary { .. } => return no("?"),
        Expr::Str(_) => return no("\""),
        Expr::Vector(_) | Expr::Range { .. } | Expr::Index { .. } => return no("["),
        Expr::Undef => return no("undef"),
        Expr::Member { .. } => return no("."),
        Expr::Let { .. } => return no("let"),
        Expr::FunctionLiteral { .. } | Expr::CallValue { .. } => return no("function"),
        Expr::Echo { .. } => return no("echo"),
        Expr::Assert { .. } => return no("assert"),
    };
    write(of, a, place, steps)?;
    write(of, b, place, steps)?;
    steps.push(step);
    Ok(())
}

impl Program {
    /// The table that a board runs. Values that others follow come first, and the rest in the order of the program.
    pub fn table(&self, circuit: &Circuit) -> Result<Table, Unfit> {
        self.table_in_order(circuit).map(|(table, _)| table)
    }

    /// The table, and for each value of it its place in [`Program::values`].
    pub fn table_in_order(&self, circuit: &Circuit) -> Result<(Table, Vec<usize>), Unfit> {
        let count = |what, count, most| if count > most { Err(Unfit::Count { what, count, most }) } else { Ok(()) };
        count("values", self.values.len(), VALUES)?;
        let mut formulas = Vec::new();
        for value in &self.values {
            formulas.push(value.is.as_ref().map(|text| read(&value.name, text)).transpose()?);
        }
        let own: Vec<&circuit::Channel> = circuit.channels.iter().filter(|channel| channel.controller == self.controller).collect();
        count("channels", own.len(), CHANNELS)?;

        let mut follows = vec![vec![false; self.values.len()]; self.values.len()];
        for (one, formula) in formulas.iter().enumerate() {
            let Some(formula) = formula else { continue };
            names_in(formula, &mut |name| {
                if let Some(other) = self.values.iter().position(|value| value.name == name) {
                    follows[one][other] = true;
                }
            });
        }
        let mut order: Vec<usize> = Vec::new();
        let mut left: Vec<usize> = (0..self.values.len()).collect();
        while !left.is_empty() {
            let Some(at) = ready(left.len(), |one, other| follows[left[one]][left[other]]) else {
                let names: Vec<&str> = left.iter().map(|at| self.values[*at].name.as_str()).collect();
                return Err(Unfit::Circle(names.join(", ")));
            };
            order.push(left.remove(at));
        }
        let place = |value: usize| order.iter().position(|at| *at == value).and_then(|place| u8::try_from(place).ok());

        let mut table = Table::EMPTY;
        for (at, from) in order.iter().enumerate() {
            let value = self.value(*from, formulas[*from].as_ref(), &place)?;
            table.value[at] = value;
            table.values += 1;
            table::look_at(&table).map_err(|fault| Unfit::Value { of: self.values[*from].name.clone(), fault })?;
        }
        for (at, channel) in own.into_iter().enumerate() {
            table.channel[at] = self.channel(circuit, channel, self.follows.get(at).and_then(|value| place(*value as usize)))?;
            table.channels += 1;
        }
        table::look_at(&table).map_err(Unfit::Table)?;
        if kind_of(&self.board).is_some_and(|kind| fits(kind, &table)) { Ok((table, order)) } else { Err(Unfit::Board) }
    }

    fn value(&self, from: usize, formula: Option<&Expr>, place: &impl Fn(usize) -> Option<u8>) -> Result<Value, Unfit> {
        let Said { name, start, least, most, per_second, is_live, is: _, unit: _ } = &self.values[from];
        if *is_live && formula.is_some() {
            return Err(Unfit::LiveFormula(name.clone()));
        }
        let mut steps = Vec::new();
        if let Some(formula) = formula {
            let place = |name: &str| self.values.iter().position(|value| value.name == name).and_then(place);
            write(name, formula, &place, &mut steps)?;
        }
        if steps.len() > STEPS {
            return Err(Unfit::Steps { of: name.clone(), count: steps.len() });
        }
        let mut value = Value {
            least: least.map_or(Ok(-BOUND), |least| millionths(name, least))?,
            most: most.map_or(Ok(BOUND), |most| millionths(name, most))?,
            per_second: per_second.map(|speed| millionths(name, speed)).transpose()?,
            start: millionths(name, *start)?,
            is_live: *is_live,
            steps: steps.len() as u8,
            ..Table::EMPTY.value[0]
        };
        value.formula[..steps.len()].copy_from_slice(&steps);
        Ok(value)
    }

    fn channel(&self, circuit: &Circuit, channel: &circuit::Channel, value: Option<u8>) -> Result<Channel, Unfit> {
        let pin = circuit.pins.get(channel.pin as usize).and_then(|pin| pin.gpio).ok_or(Unfit::Board)?;
        let period = match (channel.kind, channel.period) {
            (ChannelKind::Level, _) | (_, None) => 0,
            (ChannelKind::Pwm, Some(seconds)) => u32::try_from(millionths(names::CHANNEL_PERIOD, seconds)?).map_err(|_| Unfit::Table(Fault::Period))?,
        };
        Ok(Channel {
            pin,
            kind: match channel.kind {
                ChannelKind::Level => Kind::Level,
                ChannelKind::Pwm => Kind::Pwm,
            },
            period,
            value: value.ok_or(Unfit::Table(Fault::Follows))?,
            unarmed: match channel.unarmed {
                circuit::Unarmed::Low => Unarmed::Low,
                circuit::Unarmed::High => Unarmed::High,
                circuit::Unarmed::Open => Unarmed::Open,
            },
        })
    }
}
