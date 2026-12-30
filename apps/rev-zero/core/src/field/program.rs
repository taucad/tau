//! Turns the formula into a list of steps and runs it over a grid.
//!
//! Functions are written out where they are called and everything that does not depend on the
//! point is worked out once, so what is left is short and has no branches: it runs over a whole
//! row of points at a time, on every core.

use std::collections::HashMap;
use std::rc::Rc;

use openrscad_syntax::{
    Expr, Stmt,
    ast::{Arg, BinOp, ListElem, Param, UnOp},
};

use super::Grid;
use crate::claims::form::{self, Form, Step};
use crate::claims::promise::Model;
use crate::engine::EngineError;
use crate::kernel::{Input, Stop};
use crate::materials::Material;
use crate::protocol::PartWay;
use crate::reads::{Files as _, folder, resolve};
use crate::source::{self, Parameter, Stated};

/// Steps before a formula is refused.
const MAXIMUM_NODES: usize = 20_000;
/// Calls inside calls before a formula is refused.
const DEEPEST: usize = 200;
/// Files inside files.
const DEEPEST_FILE: usize = 32;

type Id = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum One {
    Not,
    Abs,
    Sign,
    Sin,
    Cos,
    Tan,
    Asin,
    Acos,
    Atan,
    Sqrt,
    Exp,
    Ln,
    Log,
    Floor,
    Ceil,
    Round,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Two {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
    Min,
    Max,
    Atan2,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
}

/// One step. Its arguments are earlier steps.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Node {
    /// The bits of a number.
    Number(u64),
    /// x, y or z of the point, and after them the sliders that a claim leaves open.
    Axis(u8),
    One(One, Id),
    Two(Two, Id, Id),
    /// The second when the first is true, else the third.
    Either(Id, Id, Id),
}

impl Node {
    fn arguments(&self) -> [Option<Id>; 3] {
        match *self {
            Self::Number(_) | Self::Axis(_) => [None; 3],
            Self::One(_, a) => [Some(a), None, None],
            Self::Two(_, a, b) => [Some(a), Some(b), None],
            Self::Either(c, a, b) => [Some(c), Some(a), Some(b)],
        }
    }
}

fn truth(value: bool) -> f64 {
    f64::from(u8::from(value))
}

/// Calls `$go` with the function for a step, so that each gets a loop of its own.
macro_rules! one {
    ($step:expr, $go:expr) => {
        match $step {
            One::Not => $go(|a: f64| truth(a == 0.0)),
            One::Abs => $go(f64::abs),
            One::Sign => $go(|a: f64| if a > 0.0 { 1.0 } else if a < 0.0 { -1.0 } else { 0.0 }),
            One::Sin => $go(|a: f64| a.to_radians().sin()),
            One::Cos => $go(|a: f64| a.to_radians().cos()),
            One::Tan => $go(|a: f64| a.to_radians().tan()),
            One::Asin => $go(|a: f64| a.asin().to_degrees()),
            One::Acos => $go(|a: f64| a.acos().to_degrees()),
            One::Atan => $go(|a: f64| a.atan().to_degrees()),
            One::Sqrt => $go(f64::sqrt),
            One::Exp => $go(f64::exp),
            One::Ln => $go(f64::ln),
            One::Log => $go(f64::log10),
            One::Floor => $go(f64::floor),
            One::Ceil => $go(f64::ceil),
            One::Round => $go(f64::round),
        }
    };
}

macro_rules! two {
    ($step:expr, $go:expr) => {
        match $step {
            Two::Add => $go(|a: f64, b: f64| a + b),
            Two::Sub => $go(|a: f64, b: f64| a - b),
            Two::Mul => $go(|a: f64, b: f64| a * b),
            Two::Div => $go(|a: f64, b: f64| a / b),
            Two::Mod => $go(|a: f64, b: f64| a % b),
            Two::Pow => $go(f64::powf),
            Two::Min => $go(|a: f64, b: f64| if b < a { b } else { a }),
            Two::Max => $go(|a: f64, b: f64| if b > a { b } else { a }),
            Two::Atan2 => $go(|a: f64, b: f64| a.atan2(b).to_degrees()),
            Two::Eq => $go(|a: f64, b: f64| truth(a == b)),
            Two::Ne => $go(|a: f64, b: f64| truth(a != b)),
            Two::Lt => $go(|a: f64, b: f64| truth(a < b)),
            Two::Le => $go(|a: f64, b: f64| truth(a <= b)),
            Two::Gt => $go(|a: f64, b: f64| truth(a > b)),
            Two::Ge => $go(|a: f64, b: f64| truth(a >= b)),
            Two::And => $go(|a: f64, b: f64| truth(a != 0.0 && b != 0.0)),
            Two::Or => $go(|a: f64, b: f64| truth(a != 0.0 || b != 0.0)),
        }
    };
}

/// The formula and where to measure it. The last step is the answer.
pub(super) struct Program {
    pub nodes: Vec<Node>,
    pub bounds: [[f64; 3]; 2],
    pub step: Option<f64>,
    /// What the file says it is made of.
    pub material: Option<&'static Material>,
    pub made: Option<PartWay>,
}

/// Points measured at a time away from the grid. Few enough to stay in the processor's cache.
const ROW: usize = 256;

/// Give each thread a share of `values`, whole pieces of `piece` at a time. `work` gets the number
/// of the first piece in its share.
fn shared<T: Send>(
    values: &mut [T],
    piece: usize,
    work: impl Fn(usize, &mut [T]) -> Result<(), EngineError> + Sync,
) -> Result<(), EngineError> {
    let threads = std::thread::available_parallelism().map_or(1, usize::from);
    let pieces = values.len().div_ceil(piece).div_ceil(threads).max(1);
    std::thread::scope(|scope| {
        let work = &work;
        let shares = values.chunks_mut(pieces * piece).enumerate();
        let running: Vec<_> = shares.map(|(i, share)| scope.spawn(move || work(i * pieces, share))).collect();
        running.into_iter().try_for_each(|thread| {
            thread.join().map_err(|_| EngineError::Internal { reason: "a field could not be measured".to_owned() })?
        })
    })
}

impl Program {
    /// The field at every point of the grid: x fastest, then y, then z.
    pub fn sample(&self, grid: &Grid, stop: &Stop) -> Result<Vec<f32>, EngineError> {
        let [nx, ny, nz] = grid.points;
        let mut values = vec![0.0; nx * ny * nz];
        shared(&mut values, nx * ny, |first, share| {
            let mut rows = Rows::new(&self.nodes, nx);
            for (z, slice) in share.chunks_mut(nx * ny).enumerate() {
                stop.check()?;
                for (y, out) in slice.chunks_mut(nx).enumerate() {
                    let row = rows.run(&self.nodes, |axis, row| match axis {
                        0 => row.iter_mut().enumerate().for_each(|(x, value)| *value = grid.at(0, x as f64)),
                        1 => row.fill(grid.at(1, y as f64)),
                        _ => row.fill(grid.at(2, (first + z) as f64)),
                    });
                    out.iter_mut().zip(row).for_each(|(out, value)| *out = *value as f32);
                }
            }
            Ok(())
        })?;
        Ok(values)
    }

    /// The field at each of `points`.
    pub fn measure(&self, points: &[[f64; 3]], stop: &Stop) -> Result<Vec<f64>, EngineError> {
        let mut values = vec![0.0; points.len()];
        shared(&mut values, ROW, |first, share| {
            stop.check()?;
            let mut rows = Rows::new(&self.nodes, ROW);
            for (out, points) in share.chunks_mut(ROW).zip(points[first * ROW..].chunks(ROW)) {
                let row = rows.run(&self.nodes, |axis, row| {
                    row.iter_mut().zip(points).for_each(|(value, point)| *value = point[axis]);
                });
                out.copy_from_slice(&row[..out.len()]);
            }
            Ok(())
        })?;
        Ok(values)
    }
}

/// One row of answers for each step.
struct Rows {
    values: Vec<f64>,
    length: usize,
}

impl Rows {
    fn new(nodes: &[Node], length: usize) -> Self {
        let mut values = vec![0.0; nodes.len() * length];
        // Numbers are the same in every row, so they are written once.
        for (node, row) in nodes.iter().zip(values.chunks_mut(length)) {
            if let Node::Number(bits) = node {
                row.fill(f64::from_bits(*bits));
            }
        }
        Self { values, length }
    }

    /// `place` writes one coordinate of every point in the row.
    fn run(&mut self, nodes: &[Node], place: impl Fn(usize, &mut [f64])) -> &[f64] {
        let length = self.length;
        for (i, node) in nodes.iter().enumerate() {
            let (before, rest) = self.values.split_at_mut(i * length);
            let row = &mut rest[..length];
            let earlier = |id: Id| &before[id as usize * length..][..length];
            match *node {
                Node::Number(_) => {}
                Node::Axis(axis) => place(usize::from(axis), row),
                Node::One(step, a) => {
                    fn go(row: &mut [f64], a: &[f64], f: impl Fn(f64) -> f64) {
                        row.iter_mut().zip(a).for_each(|(value, a)| *value = f(*a));
                    }
                    one!(step, |f| go(row, earlier(a), f));
                }
                Node::Two(step, a, b) => {
                    fn go(row: &mut [f64], a: &[f64], b: &[f64], f: impl Fn(f64, f64) -> f64) {
                        row.iter_mut().zip(a.iter().zip(b)).for_each(|(value, (a, b))| *value = f(*a, *b));
                    }
                    two!(step, |f| go(row, earlier(a), earlier(b), f));
                }
                Node::Either(c, a, b) => {
                    for (((value, c), a), b) in row.iter_mut().zip(earlier(c)).zip(earlier(a)).zip(earlier(b)) {
                        *value = if *c != 0.0 { *a } else { *b };
                    }
                }
            }
        }
        &self.values[self.values.len() - length..]
    }
}

/// What an expression stands for while the formula is written out.
#[derive(Clone, Debug)]
enum Held {
    Number(Id),
    Text(Rc<str>),
    Vector(Rc<[Held]>),
}

type Answer = Result<Held, String>;

struct Function {
    params: Vec<Param>,
    body: Expr,
}

#[derive(Default)]
struct Compiler {
    nodes: Vec<Node>,
    known: HashMap<Node, Id>,
    functions: HashMap<String, Rc<Function>>,
    globals: HashMap<String, Held>,
    depth: usize,
}

type Scope = Vec<(String, Held)>;

impl Compiler {
    fn push(&mut self, node: Node) -> Result<Id, String> {
        if let Some(id) = self.known.get(&node) {
            return Ok(*id);
        }
        if self.nodes.len() >= MAXIMUM_NODES {
            return Err("the formula is too long".to_owned());
        }
        let id = self.nodes.len() as Id;
        self.nodes.push(node);
        self.known.insert(node, id);
        Ok(id)
    }

    fn number(&mut self, value: f64) -> Result<Id, String> {
        // One zero and one kind of nothing, so equal formulas are equal.
        let value = if value == 0.0 { 0.0 } else if value.is_nan() { f64::NAN } else { value };
        self.push(Node::Number(value.to_bits()))
    }

    fn known(&self, id: Id) -> Option<f64> {
        match self.nodes[id as usize] {
            Node::Number(bits) => Some(f64::from_bits(bits)),
            _ => None,
        }
    }

    fn one(&mut self, step: One, a: Id) -> Result<Id, String> {
        match self.known(a) {
            Some(a) => {
                let value = one!(step, |f: fn(f64) -> f64| f(a));
                self.number(value)
            }
            None => self.push(Node::One(step, a)),
        }
    }

    fn two(&mut self, step: Two, a: Id, b: Id) -> Result<Id, String> {
        match (self.known(a), self.known(b)) {
            (Some(a), Some(b)) => {
                let value = two!(step, |f: fn(f64, f64) -> f64| f(a, b));
                self.number(value)
            }
            _ => self.push(Node::Two(step, a, b)),
        }
    }

    /// A step on numbers, or on each number of vectors.
    fn each(&mut self, step: Two, a: &Held, b: &Held) -> Answer {
        match (a, b) {
            (Held::Number(a), Held::Number(b)) => self.two(step, *a, *b).map(Held::Number),
            (Held::Vector(a), Held::Vector(b)) if a.len() == b.len() => {
                a.iter().zip(b.iter()).map(|(a, b)| self.each(step, a, b)).collect::<Result<_, _>>().map(Held::Vector)
            }
            _ => Err("these two values do not go together".to_owned()),
        }
    }

    fn scaled(&mut self, step: Two, a: &Held, by: Id) -> Answer {
        match a {
            Held::Number(a) => self.two(step, *a, by).map(Held::Number),
            Held::Vector(a) => {
                a.iter().map(|a| self.scaled(step, a, by)).collect::<Result<_, _>>().map(Held::Vector)
            }
            Held::Text(_) => Err("text has no size".to_owned()),
        }
    }

    fn total(&mut self, values: &[Held]) -> Answer {
        let (first, rest) = values.split_first().ok_or("there is nothing to add")?;
        rest.iter().try_fold(first.clone(), |sum, value| self.each(Two::Add, &sum, value))
    }

    fn binary(&mut self, op: BinOp, a: &Held, b: &Held) -> Answer {
        if let (Held::Text(a), Held::Text(b), BinOp::Eq | BinOp::Ne) = (a, b, op) {
            return self.number(truth((a == b) == (op == BinOp::Eq))).map(Held::Number);
        }
        let step = match op {
            BinOp::Add => Two::Add,
            BinOp::Sub => Two::Sub,
            BinOp::Mul => match (a, b) {
                (Held::Vector(_), Held::Vector(_)) => {
                    let Held::Vector(products) = self.each(Two::Mul, a, b)? else { return self.each(Two::Mul, a, b) };
                    return self.total(&products);
                }
                (Held::Number(by), other) | (other, Held::Number(by)) => return self.scaled(Two::Mul, other, *by),
                _ => Two::Mul,
            },
            BinOp::Div => match b {
                Held::Number(by) => return self.scaled(Two::Div, a, *by),
                _ => return Err("only a number can divide".to_owned()),
            },
            BinOp::Mod => Two::Mod,
            BinOp::Pow => Two::Pow,
            BinOp::Eq => Two::Eq,
            BinOp::Ne => Two::Ne,
            BinOp::Lt => Two::Lt,
            BinOp::Le => Two::Le,
            BinOp::Gt => Two::Gt,
            BinOp::Ge => Two::Ge,
            BinOp::And => Two::And,
            BinOp::Or => Two::Or,
        };
        match (a, b) {
            (Held::Number(_), Held::Number(_)) => self.each(step, a, b),
            (Held::Vector(_), Held::Vector(_)) if matches!(step, Two::Add | Two::Sub) => self.each(step, a, b),
            _ => Err("these two values do not go together".to_owned()),
        }
    }

    fn numeric(&mut self, expr: &Expr, scope: &mut Scope) -> Result<Id, String> {
        match self.value(expr, scope)? {
            Held::Number(id) => Ok(id),
            _ => Err("a number belongs here".to_owned()),
        }
    }

    fn value(&mut self, expr: &Expr, scope: &mut Scope) -> Answer {
        match expr {
            Expr::Number(value) => self.number(*value).map(Held::Number),
            Expr::Bool(value) => self.number(truth(*value)).map(Held::Number),
            Expr::Str(text) => Ok(Held::Text(text.as_str().into())),
            Expr::Ident(name) => {
                let local = scope.iter().rev().find(|(known, _)| known == name).map(|(_, value)| value);
                match local.or_else(|| self.globals.get(name)) {
                    Some(value) => Ok(value.clone()),
                    None if name == "PI" => self.number(std::f64::consts::PI).map(Held::Number),
                    None => Err(format!("nothing is called “{name}”")),
                }
            }
            Expr::Vector(items) => items
                .iter()
                .map(|item| match item {
                    ListElem::Item(expr) => self.value(expr, scope),
                    _ => Err("a list cannot be computed here".to_owned()),
                })
                .collect::<Result<_, _>>()
                .map(Held::Vector),
            Expr::Unary { op, expr } => {
                let value = self.value(expr, scope)?;
                match op {
                    UnOp::Pos => Ok(value),
                    UnOp::Neg => {
                        let minus = self.number(-1.0)?;
                        self.scaled(Two::Mul, &value, minus)
                    }
                    UnOp::Not => match value {
                        Held::Number(id) => self.one(One::Not, id).map(Held::Number),
                        _ => Err("only true or false can be turned round".to_owned()),
                    },
                }
            }
            Expr::Binary { op, lhs, rhs } => {
                let (a, b) = (self.value(lhs, scope)?, self.value(rhs, scope)?);
                self.binary(*op, &a, &b)
            }
            Expr::Ternary { cond, then, els } => {
                let cond = self.numeric(cond, scope)?;
                // A choice that does not depend on the point is made now, and may hold anything.
                if let Some(cond) = self.known(cond) {
                    return self.value(if cond != 0.0 { then } else { els }, scope);
                }
                let (a, b) = (self.numeric(then, scope)?, self.numeric(els, scope)?);
                self.push(Node::Either(cond, a, b)).map(Held::Number)
            }
            Expr::Index { base, index } => {
                let (base, index) = (self.value(base, scope)?, self.numeric(index, scope)?);
                let index = self.known(index).ok_or("an index cannot depend on the point")?;
                element(&base, index)
            }
            Expr::Member { base, field } => {
                let index = match field.as_str() {
                    "x" => 0.0,
                    "y" => 1.0,
                    "z" => 2.0,
                    _ => return Err(format!("there is no “.{field}”")),
                };
                element(&self.value(base, scope)?, index)
            }
            Expr::Let { bindings, body } => {
                let outer = scope.len();
                for (name, expr) in bindings {
                    let value = self.value(expr, scope)?;
                    scope.push((name.clone(), value));
                }
                let answer = self.value(body, scope);
                scope.truncate(outer);
                answer
            }
            Expr::Call { name, args } => {
                let mut values = Vec::with_capacity(args.len());
                for Arg { name, value } in args {
                    values.push((name.clone(), self.value(value, scope)?));
                }
                self.call(name, values)
            }
            _ => Err("this cannot be part of a formula".to_owned()),
        }
    }

    fn call(&mut self, name: &str, args: Vec<(Option<String>, Held)>) -> Answer {
        if let Some(function) = self.functions.get(name).cloned() {
            return self.expand(name, &function, args);
        }
        let args: Vec<Held> = args.into_iter().map(|(_, value)| value).collect();
        let step = match name {
            "min" => return self.extreme(Two::Min, &args),
            "max" => return self.extreme(Two::Max, &args),
            "norm" => {
                let [vector @ Held::Vector(_)] = &args[..] else { return Err("“norm” takes one vector".to_owned()) };
                return match self.binary(BinOp::Mul, vector, vector)? {
                    Held::Number(squared) => self.one(One::Sqrt, squared).map(Held::Number),
                    _ => Err("“norm” takes one vector of numbers".to_owned()),
                };
            }
            "pow" | "atan2" => {
                let [Held::Number(a), Held::Number(b)] = args[..] else {
                    return Err(format!("“{name}” takes two numbers"));
                };
                return self.two(if name == "pow" { Two::Pow } else { Two::Atan2 }, a, b).map(Held::Number);
            }
            "abs" => One::Abs,
            "sign" => One::Sign,
            "sin" => One::Sin,
            "cos" => One::Cos,
            "tan" => One::Tan,
            "asin" => One::Asin,
            "acos" => One::Acos,
            "atan" => One::Atan,
            "sqrt" => One::Sqrt,
            "exp" => One::Exp,
            "ln" => One::Ln,
            "log" => One::Log,
            "floor" => One::Floor,
            "ceil" => One::Ceil,
            "round" => One::Round,
            _ => return Err(format!("there is no function “{name}”")),
        };
        let [Held::Number(value)] = args[..] else { return Err(format!("“{name}” takes one number")) };
        self.one(step, value).map(Held::Number)
    }

    fn extreme(&mut self, step: Two, args: &[Held]) -> Answer {
        let args = if let [Held::Vector(items)] = args { items } else { args };
        let (first, rest) = args.split_first().ok_or("there is nothing to compare")?;
        rest.iter().try_fold(first.clone(), |least, value| match (&least, value) {
            (Held::Number(a), Held::Number(b)) => self.two(step, *a, *b).map(Held::Number),
            _ => Err("only numbers can be compared".to_owned()),
        })
    }

    fn expand(&mut self, name: &str, function: &Function, args: Vec<(Option<String>, Held)>) -> Answer {
        if self.depth >= DEEPEST {
            return Err(format!("“{name}” never ends"));
        }
        let mut scope = Scope::new();
        let mut place = 0;
        for (given, value) in args {
            let name = match given {
                Some(name) => name,
                None => {
                    let param = function.params.get(place).ok_or_else(|| format!("“{name}” is given too much"))?;
                    place += 1;
                    param.name.clone()
                }
            };
            scope.push((name, value));
        }
        self.depth += 1;
        for param in &function.params {
            if scope.iter().any(|(known, _)| *known == param.name) {
                continue;
            }
            let expr = param.default.as_ref().ok_or_else(|| format!("“{name}” needs “{}”", param.name))?;
            let value = self.value(expr, &mut Scope::new())?;
            scope.push((param.name.clone(), value));
        }
        let answer = self.value(&function.body, &mut scope);
        self.depth -= 1;
        answer
    }

    fn plain(&self, held: &Held) -> Option<f64> {
        if let Held::Number(id) = held { self.known(*id) } else { None }
    }

    fn point(&self, held: &Held) -> Option<[f64; 3]> {
        let Held::Vector(items) = held else { return None };
        let [x, y, z] = &items[..] else { return None };
        Some([self.plain(x)?, self.plain(y)?, self.plain(z)?])
    }

    /// Only the steps that the answer needs, the answer last.
    fn finish(self, answer: Id) -> Vec<Node> {
        let mut needed = vec![false; self.nodes.len()];
        needed[answer as usize] = true;
        for id in (0..self.nodes.len()).rev().filter(|id| *id <= answer as usize) {
            if needed[id] {
                self.nodes[id].arguments().into_iter().flatten().for_each(|id| needed[id as usize] = true);
            }
        }
        let mut renamed = vec![0; self.nodes.len()];
        let mut kept = Vec::new();
        for (id, node) in self.nodes.into_iter().enumerate().filter(|(id, _)| needed[*id]) {
            renamed[id] = kept.len() as Id;
            let to = |id: Id| renamed[id as usize];
            kept.push(match node {
                Node::One(step, a) => Node::One(step, to(a)),
                Node::Two(step, a, b) => Node::Two(step, to(a), to(b)),
                Node::Either(c, a, b) => Node::Either(to(c), to(a), to(b)),
                other => other,
            });
        }
        kept
    }
}

fn element(base: &Held, index: f64) -> Answer {
    let Held::Vector(items) = base else { return Err("only a vector has parts".to_owned()) };
    let whole = index >= 0.0 && index.fract() == 0.0;
    let item = whole.then(|| items.get(index as usize)).flatten();
    item.cloned().ok_or_else(|| "the vector is not that long".to_owned())
}

/// Every assignment and function that the file can see.
#[derive(Default)]
struct Declared {
    /// In the order of first writing; the last value wins, as in OpenSCAD.
    values: Vec<(String, Expr, Option<u32>)>,
    functions: HashMap<String, (Rc<Function>, Option<u32>)>,
    warnings: Vec<String>,
}

impl Declared {
    /// `entry` is the text of the file the model starts in, for line numbers.
    fn gather(
        &mut self,
        program: openrscad_syntax::Program,
        path: &str,
        entry: Option<&str>,
        values_too: bool,
        input: &Input<'_>,
        depth: usize,
    ) -> Result<(), EngineError> {
        if depth > DEEPEST_FILE {
            return Err(EngineError::Geometry { reason: format!("“{path}” includes itself") });
        }
        for statement in program {
            let line = entry.map(|text| source::line_of(text, statement.span.start));
            match statement.node {
                Stmt::Assign { name, value } if values_too => {
                    match self.values.iter_mut().find(|(known, ..)| *known == name) {
                        Some(known) => *known = (name, value, line),
                        None => self.values.push((name, value, line)),
                    }
                }
                Stmt::FunctionDef { name, params, body } => {
                    self.functions.insert(name, (Rc::new(Function { params, body }), line));
                }
                Stmt::Include { path: other } => self.file(&other, path, values_too, input, depth)?,
                Stmt::Use { path: other } => self.file(&other, path, false, input, depth)?,
                _ => {}
            }
        }
        Ok(())
    }

    fn file(
        &mut self,
        named: &str,
        from: &str,
        values_too: bool,
        input: &Input<'_>,
        depth: usize,
    ) -> Result<(), EngineError> {
        let text = resolve(named, folder(from)).and_then(|path| Some((input.files.read(&path)?, path)));
        let Some((bytes, path)) = text else {
            self.warnings.push(format!("Can't open “{named}”"));
            return Ok(());
        };
        let reason = |problem: &str| EngineError::Geometry { reason: format!("“{path}”: {problem}") };
        let text = std::str::from_utf8(&bytes).map_err(|_| reason("it is not text"))?;
        let program = openrscad_syntax::parse(text).map_err(|e| reason(&e.message))?;
        self.gather(program, &path, None, values_too, input, depth + 1)
    }
}

/// What the text of a model declares, with its values and functions written out. Sliders named in `free` stay open: each
/// is an axis of its own, after x, y and z.
struct Written {
    compiler: Compiler,
    /// The line that says what the field is.
    line: Option<u32>,
    /// What the file says it is made of.
    material: Option<&'static Material>,
    made: Option<PartWay>,
    warnings: Vec<String>,
}

fn at(line: Option<u32>, reason: String) -> EngineError {
    match line {
        Some(line) => EngineError::Source { line, reason },
        None => EngineError::Geometry { reason },
    }
}

fn missing(what: &str) -> EngineError {
    EngineError::Geometry { reason: format!("The formula needs {what}") }
}

impl Written {
    fn read(input: &Input<'_>, free: &[String]) -> Result<Self, EngineError> {
        let text = input.text()?;
        let mut program = openrscad_syntax::parse(&text)
            .map_err(|e| EngineError::Source { line: source::line_of(&text, e.span.start), reason: e.message })?;
        let mut warnings = source::apply_overrides(&mut program, input.overrides);
        let stated = Stated::by(&program);
        let (material, made) = (stated.of(None), stated.made(None));
        let mut declared = Declared::default();
        declared.gather(program, input.path, Some(&text), true, input, 0)?;
        warnings.append(&mut declared.warnings);

        let mut compiler = Compiler {
            functions: declared.functions.iter().map(|(name, (f, _))| (name.clone(), Rc::clone(f))).collect(),
            ..Compiler::default()
        };
        for (name, expr, line) in &declared.values {
            // `$fn` and its like mean something to OpenSCAD only.
            if name.starts_with('$') {
                continue;
            }
            let value = match free.iter().position(|free| free == name) {
                Some(place) => compiler.push(Node::Axis(3 + place as u8)).map(Held::Number),
                None => compiler.value(expr, &mut Scope::new()),
            };
            let value = value.map_err(|reason| at(*line, reason))?;
            compiler.globals.insert(name.clone(), value);
        }
        let (_, line) = declared.functions.get("field").ok_or_else(|| missing("a function “field(p)”"))?;
        Ok(Self { compiler, line: *line, material, made, warnings })
    }

    fn corners(&self) -> Result<[&Held; 2], EngineError> {
        match self.compiler.globals.get("bounds") {
            Some(Held::Vector(corners)) => match &corners[..] {
                [low, high] => Some([low, high]),
                _ => None,
            },
            _ => None,
        }
        .ok_or_else(|| missing("“bounds”, two corners of the space it fills"))
    }

    fn field(&mut self) -> Result<Id, EngineError> {
        (0..3)
            .map(|axis| self.compiler.push(Node::Axis(axis)).map(Held::Number))
            .collect::<Result<_, _>>()
            .and_then(|point| self.compiler.call("field", vec![(None, Held::Vector(point))]))
            .and_then(|answer| match answer {
                Held::Number(id) => Ok(id),
                _ => Err("“field” must answer with a number".to_owned()),
            })
            .map_err(|reason| at(self.line, reason))
    }
}

pub(super) fn compile(input: &Input<'_>) -> Result<(Program, Vec<String>), EngineError> {
    let mut written = Written::read(input, &[])?;
    let [low, high] = written.corners()?;
    let bounds = written.compiler.point(low).zip(written.compiler.point(high));
    let (low, high) = bounds.ok_or_else(|| missing("“bounds”, two corners of the space it fills"))?;
    let step = match written.compiler.globals.get("step") {
        Some(step) => Some(written.compiler.plain(step).ok_or_else(|| missing("“step” to be a number"))?),
        None => None,
    };
    let answer = written.field()?;
    Ok((Program { nodes: written.compiler.finish(answer), bounds: [low, high], step, material: written.material, made: written.made }, written.warnings))
}

/// A model as claims are made about it.
pub(super) struct Claimed {
    pub form: Form,
    pub model: Model,
    /// The numbers that were asked for, each `None` when it cannot be read as one.
    pub numbers: Vec<Option<form::Id>>,
}

/// The formula in the steps that `specs/geometry` knows, with the sliders in `free` left open, and what each of
/// `numbers` comes to: a number, or anything the model's text could say with the names it declares.
pub(super) fn claimed(input: &Input<'_>, free: &[String], numbers: &[String]) -> Result<Claimed, EngineError> {
    let mut written = Written::read(input, free)?;
    let corners = written.corners()?.map(Clone::clone);
    let answer = written.field()?;
    let mut form = Form::default();
    let mut known = HashMap::new();
    let compiler = &mut written.compiler;
    let mut held = |compiler: &Compiler, held: &Held| match held {
        Held::Number(id) => Some(lower(&compiler.nodes, *id, &mut form, &mut known)),
        _ => None,
    };
    let mut sides = [[0; 2]; 3];
    for (end, corner) in corners.iter().enumerate() {
        let Held::Vector(items) = corner else { return Err(missing("“bounds”, two corners of the space it fills")) };
        for (axis, side) in sides.iter_mut().enumerate() {
            let number = items.get(axis).and_then(|item| held(compiler, item));
            side[end] = number.ok_or_else(|| missing("“bounds” to be six numbers"))?;
        }
    }
    let field = held(compiler, &Held::Number(answer)).ok_or_else(|| missing("a number"))?;
    let numbers = numbers
        .iter()
        .map(|text| {
            let program = openrscad_syntax::parse(&format!("number = {text};")).ok()?;
            let [statement] = &program[..] else { return None };
            let Stmt::Assign { value, .. } = &statement.node else { return None };
            let value = compiler.value(value, &mut Scope::new()).ok()?;
            held(compiler, &value)
        })
        .collect();
    Ok(Claimed { form, model: Model { field, bounds: sides }, numbers })
}

/// What each of `texts` comes to with the names of a model of any kind: its parameters as they stand and, where its text can
/// be read here, what it works out from them. `None` for what is not a number.
pub(crate) fn numbers(input: &Input<'_>, controls: &[Parameter], texts: &[String]) -> Vec<Option<f64>> {
    let mut compiler = Compiler::default();
    let mut learn = |text: &str| {
        let Ok(mut program) = openrscad_syntax::parse(text) else { return };
        source::apply_overrides(&mut program, input.overrides);
        for statement in &program {
            let Stmt::Assign { name, value } = &statement.node else { continue };
            if let Ok(value) = compiler.value(value, &mut Scope::new()) {
                compiler.globals.insert(name.clone(), value);
            }
        }
    };
    for control in controls {
        learn(&format!("{} = {};", control.name, control.literal));
    }
    if (input.path.ends_with(".scad") || input.path.ends_with(".field"))
        && let Ok(text) = input.text()
    {
        learn(&text);
    }
    let mut number = |text: &String| {
        let program = openrscad_syntax::parse(&format!("number = {text};")).ok()?;
        let [statement] = &program[..] else { return None };
        let Stmt::Assign { value, .. } = &statement.node else { return None };
        let value = compiler.value(value, &mut Scope::new()).ok()?;
        compiler.plain(&value)
    };
    texts.iter().map(&mut number).collect()
}

/// Write a step, and all that it needs, in the steps that a claim is checked with.
fn lower(nodes: &[Node], id: Id, form: &mut Form, known: &mut HashMap<Id, form::Id>) -> form::Id {
    // Arguments are earlier steps, so those that are needed can be written from the first to the last.
    let mut needed = vec![id];
    let mut order = Vec::new();
    while let Some(id) = needed.pop() {
        if known.contains_key(&id) {
            continue;
        }
        order.push(id);
        nodes[id as usize].arguments().into_iter().flatten().for_each(|id| needed.push(id));
    }
    order.sort_unstable();
    order.dedup();
    for id in order {
        let of = |id: Id| known[&id];
        let step = match nodes[id as usize] {
            Node::Number(bits) => form.number(f64::from_bits(bits)),
            Node::Axis(axis) => form.put(Step::Axis(axis.into())),
            Node::Either(t, a, b) => form.either(of(t), of(a), of(b)),
            Node::One(one, a) => {
                let a = of(a);
                match one {
                    One::Not => {
                        let zero = form.number(0.0);
                        form.same(a, zero)
                    }
                    One::Abs => form.abs(a),
                    One::Sign => form.sign(a),
                    One::Sin => form.put(Step::Sin(a)),
                    One::Cos => form.cos(a),
                    One::Tan => form.tan(a),
                    One::Asin => form.asin(a),
                    One::Acos => form.acos(a),
                    One::Atan => form.atan(a),
                    One::Sqrt => form.put(Step::Sqrt(a)),
                    One::Exp => form.put(Step::Exp(a)),
                    One::Ln => form.put(Step::Ln(a)),
                    One::Log => form.log(a),
                    One::Floor => form.put(Step::Floor(a)),
                    One::Ceil => form.up(a),
                    One::Round => form.round(a),
                }
            }
            Node::Two(two, a, b) => {
                let (a, b) = (of(a), of(b));
                match two {
                    Two::Add => form.more(a, b),
                    Two::Sub => form.less(a, b),
                    Two::Mul => form.put(Step::Mul(a, b)),
                    Two::Div => form.put(Step::Div(a, b)),
                    Two::Mod => form.rest(a, b),
                    Two::Pow => form.pow(a, b),
                    Two::Min => form.put(Step::Min(a, b)),
                    Two::Max => form.put(Step::Max(a, b)),
                    Two::Atan2 => form.put(Step::Angle(a, b)),
                    Two::Eq => form.same(a, b),
                    Two::Ne => form.differ(a, b),
                    Two::Lt => form.under(a, b),
                    Two::Le => form.put(Step::AtMost(a, b)),
                    Two::Gt => form.under(b, a),
                    Two::Ge => form.put(Step::AtMost(b, a)),
                    Two::And => form.both(a, b),
                    Two::Or => form.one_of(a, b),
                }
            }
        };
        known.insert(id, step);
    }
    known[&id]
}
