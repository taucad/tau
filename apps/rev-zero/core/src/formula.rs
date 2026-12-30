//! Reads a formula as OpenSCAD writes one, `(shaft + fit) / 2`, into a [`Term`]. Assemblies have them between their values,
//! and an `assert` in an OpenSCAD model is one that has to hold. Nothing here decides: each sign becomes the one of the same
//! name in `terms.rs`, and what is not known is not read.

use openrscad_syntax::ast::{Arg, BinOp, Expr, ListElem, Program, Stmt, UnOp};

use crate::source::Parameter;
use crate::terms::{Do, Fact, Is, Term};

/// The parts of a formula: three of `[a, b, c]`, or one. `None` when it cannot be read.
pub(crate) fn read(text: &str, size: &impl Fn(&str) -> Option<String>) -> Option<Vec<Term>> {
    let program = openrscad_syntax::parse(&format!("it = {text};")).ok()?;
    let [only] = program.as_slice() else { return None };
    let Stmt::Assign { value, .. } = &only.node else { return None };
    let parts = match value {
        Expr::Vector(items) => {
            let one = |item: &ListElem| if let ListElem::Item(it) = item { Some(term(it, size)) } else { None };
            items.iter().map(one).collect::<Option<Vec<_>>>()?
        }
        one => vec![term(one, size)],
    };
    parts.iter().all(is_read).then_some(parts)
}

fn is_read(term: &Term) -> bool {
    match term {
        Term::Unread => false,
        Term::Do(_, of) => of.iter().all(is_read),
        _ => true,
    }
}

/// `size` gives the full name of a value from the name in the formula.
pub(crate) fn term(from: &Expr, size: &impl Fn(&str) -> Option<String>) -> Term {
    let of = |one: &Expr| term(one, size);
    match from {
        Expr::Number(value) => Term::Number(*value),
        Expr::Bool(value) => Term::Number(f64::from(u8::from(*value))),
        Expr::Str(text) => Term::Text(text.clone()),
        Expr::Ident(name) if name == "PI" => Term::Number(std::f64::consts::PI),
        Expr::Ident(name) => size(name).map_or(Term::Unread, Term::Size),
        Expr::Unary { op: UnOp::Neg, expr } => match of(expr) {
            Term::Number(value) => Term::Number(-value),
            other => Term::Do(Do::Minus, vec![other]),
        },
        Expr::Unary { op: UnOp::Pos, expr } => of(expr),
        Expr::Unary { op: UnOp::Not, expr } => Term::Do(Do::Not, vec![of(expr)]),
        Expr::Binary { op, lhs, rhs } => {
            let how = match op {
                BinOp::Add => Do::Add,
                BinOp::Sub => Do::Subtract,
                BinOp::Mul => Do::Multiply,
                BinOp::Div => Do::Divide,
                BinOp::Mod => Do::Remainder,
                BinOp::Pow => Do::Power,
                BinOp::Eq => Do::Same,
                BinOp::Ne => Do::Different,
                BinOp::Lt => Do::Below,
                BinOp::Le => Do::AtMost,
                BinOp::Gt => Do::Above,
                BinOp::Ge => Do::AtLeast,
                BinOp::And => Do::And,
                BinOp::Or => Do::Or,
            };
            Term::Do(how, vec![of(lhs), of(rhs)])
        }
        Expr::Ternary { cond, then, els } => Term::Do(Do::Choose, vec![of(cond), of(then), of(els)]),
        Expr::Call { name, args } => called(name, args, size),
        _ => Term::Unread,
    }
}

fn called(name: &str, args: &[Arg], size: &impl Fn(&str) -> Option<String>) -> Term {
    let mut given: Vec<Term> = args.iter().map(|arg| term(&arg.value, size)).collect();
    let (how, count) = match name {
        "min" => (Do::Least, 0),
        "max" => (Do::Most, 0),
        "abs" => (Do::Magnitude, 1),
        "sqrt" => (Do::Root, 1),
        "round" => (Do::Round, 1),
        "floor" => (Do::Floor, 1),
        "ceil" => (Do::Ceiling, 1),
        "pow" => (Do::Power, 2),
        "sin" => (Do::Sine, 1),
        "cos" => (Do::Cosine, 1),
        "tan" => (Do::Tangent, 1),
        _ => return Term::Unread,
    };
    if given.is_empty() || (count > 0 && given.len() != count) || args.iter().any(|arg| arg.name.is_some()) {
        return Term::Unread;
    }
    if matches!(how, Do::Sine | Do::Cosine | Do::Tangent) {
        // OpenSCAD takes degrees, and a term radians.
        let part = Term::Do(Do::Divide, vec![Term::Number(std::f64::consts::PI), Term::Number(180.0)]);
        given = given.into_iter().map(|angle| Term::Do(Do::Multiply, vec![angle, part.clone()])).collect();
    }
    Term::Do(how, given)
}

/// The rules at the top of an OpenSCAD model: `assert(wall < width / 4, "The wall leaves room inside");`. One without words
/// is for whoever writes the model. Sizes that the model works out itself are followed back to `values`, which are its
/// parameters.
pub(crate) fn rules(text: &str, values: &[Parameter]) -> Vec<Fact> {
    if !text.contains("assert") {
        return Vec::new();
    }
    let Ok(program) = openrscad_syntax::parse(text) else { return Vec::new() };
    let mut found = Vec::new();
    for statement in &program {
        let Stmt::ModuleCall { name, args, .. } = &statement.node else { continue };
        let ("assert", [rule, words]) = (name.as_str(), args.as_slice()) else { continue };
        let Expr::Str(words) = &words.value else { continue };
        let mut left = MOST_TERMS;
        let rule = followed(term(&rule.value, &|name| Some(name.to_owned())), &program, values, &mut left);
        if is_read(&rule) {
            found.push(Fact { name: words.clone(), at: statement.span.start, is: Is::Rule(rule) });
        }
    }
    found
}

/// A rule longer than this is not one that a person reads. Names that go round in a circle end here too.
const MOST_TERMS: usize = 400;

/// The term in which every name that is worked out in the model stands for what it is worked out from.
fn followed(from: Term, program: &Program, values: &[Parameter], left: &mut usize) -> Term {
    let Some(less) = left.checked_sub(1) else { return Term::Unread };
    *left = less;
    match from {
        Term::Size(name) if values.iter().any(|value| value.name == name) => Term::Size(name),
        Term::Size(name) => {
            // The last one counts, as in OpenSCAD.
            let value = program.iter().rev().find_map(|it| match &it.node {
                Stmt::Assign { name: known, value } if *known == name => Some(value),
                _ => None,
            });
            value.map_or(Term::Unread, |value| followed(term(value, &|name| Some(name.to_owned())), program, values, left))
        }
        Term::Do(how, of) => Term::Do(how, of.into_iter().map(|one| followed(one, program, values, left)).collect()),
        other => other,
    }
}
