//! Reading and editing OpenSCAD source: parameters, literals and line numbers.

use openrscad_syntax::{
    Expr, ListElem, Program, Stmt,
    customizer::{self, Control, ParamValue},
    lexer,
    parser::Parser,
};

use crate::materials::{self, Material};
use crate::protocol::{typed, units::ModelUnit};

/// What a parameter's control should be. Values are OpenSCAD literals.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum ParameterControl {
    Number,
    Slider { min: f64, max: f64, step: Option<f64> },
    Toggle,
    Text { max_length: Option<u32> },
    Choice { options: Vec<ParameterChoice> },
    Vector { length: u32 },
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ParameterChoice {
    pub literal: String,
    pub label: String,
}

/// A top-level `name = literal;` the person can change.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Parameter {
    pub name: String,
    pub group: String,
    pub summary: Option<String>,
    /// What its numbers count, when the model says so. It is never guessed from the name.
    pub unit: Option<ModelUnit>,
    /// The unit a person sees them in, when the author wrote another one: `inch(2)` is 50.8 mm in the model.
    pub shown_in: Option<ModelUnit>,
    /// The value written in the source, as an OpenSCAD literal.
    pub literal: String,
    /// It chooses a variant, so what else there is to change goes by it.
    pub is_variant: bool,
    pub control: ParameterControl,
    /// The files that it, its value and its ends were read from. Empty when only a text was read, whose file is not known.
    pub read_from: Vec<String>,
}

/// A value that replaces a parameter's own without touching the source.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ParameterOverride {
    pub name: String,
    pub literal: String,
}

pub(crate) fn literal(value: &ParamValue) -> String {
    match value {
        ParamValue::Number(n) => n.to_string(),
        ParamValue::Bool(b) => b.to_string(),
        ParamValue::Text(s) => {
            let escaped = s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n");
            format!("\"{escaped}\"")
        }
        ParamValue::Vector(v) => {
            let parts: Vec<String> = v.iter().map(f64::to_string).collect();
            format!("[{}]", parts.join(", "))
        }
    }
}

pub(crate) fn parameters(source: &str) -> Vec<Parameter> {
    customizer::extract(source)
        .params
        .into_iter()
        .map(|p| Parameter {
            literal: literal(&p.value),
            is_variant: false,
            control: match p.control {
                Control::Number => ParameterControl::Number,
                Control::Slider { min, step, max } => ParameterControl::Slider { min, max, step },
                Control::Checkbox => ParameterControl::Toggle,
                Control::Text { max_length } => ParameterControl::Text { max_length },
                Control::Dropdown(choices) => ParameterControl::Choice {
                    options: choices
                        .into_iter()
                        .map(|c| ParameterChoice { literal: literal(&c.value), label: c.label })
                        .collect(),
                },
                Control::Vector { length } => ParameterControl::Vector { length: length as u32 },
            },
            name: p.name,
            group: p.group,
            summary: p.description,
            unit: None,
            read_from: Vec::new(),
            shown_in: None,
        })
        .map(noted)
        .collect()
}

/// A parameter with the unit that its comment ends in: `// Width of the box (mm)`.
fn noted(mut parameter: Parameter) -> Parameter {
    let has_numbers = !matches!(parameter.control, ParameterControl::Toggle | ParameterControl::Text { .. });
    if has_numbers
        && let Some(text) = &parameter.summary
        && let Some((rest, unit)) = typed::noted(text)
    {
        parameter.unit = Some(unit);
        parameter.summary = Some(rest.to_owned()).filter(|rest| !rest.is_empty());
    }
    parameter
}

/// Parse a plain literal: a number, a boolean, a string or a vector of numbers.
/// Anything that computes is refused, so a value can never carry code.
fn parse_literal(text: &str) -> Option<Expr> {
    let value = customizer::parse_value(text)?;
    let canonical = literal(&value);
    let tokens = lexer::lex(&canonical).ok()?;
    Parser::new(tokens, &canonical).parse_expr().ok()
}

/// A parameter known only by its name and a plain literal, or `None` when the literal is not one.
pub(crate) fn plain(name: String, text: &str) -> Option<Parameter> {
    let value = customizer::parse_value(text)?;
    let control = match &value {
        ParamValue::Number(_) => ParameterControl::Number,
        ParamValue::Bool(_) => ParameterControl::Toggle,
        ParamValue::Text(_) => ParameterControl::Text { max_length: None },
        ParamValue::Vector(items) => ParameterControl::Vector { length: items.len() as u32 },
    };
    Some(Parameter { name, group: String::new(), summary: None, unit: None, shown_in: None, literal: literal(&value), is_variant: false, control, read_from: Vec::new() })
}

/// Whether two literals are one value. A file of values keeps the value and not how it was written.
pub(crate) fn is_same(one: &str, other: &str) -> bool {
    one == other || customizer::parse_value(one).is_some_and(|value| Some(value) == customizer::parse_value(other))
}

/// The same literal as JSON, for models that are not written in OpenSCAD and for the files a project shares.
pub(crate) fn json(text: &str) -> Option<String> {
    let value = literal(&customizer::parse_value(text)?);
    // A literal differs from JSON only in the control characters a string may hold as they are.
    let plain = |c: char| if c.is_control() { format!("\\u{:04x}", c as u32) } else { c.to_string() };
    Some(value.chars().map(plain).collect())
}

/// Put overrides into the parsed program. Working on the tree rather than the
/// text keeps every source position valid. Unknown names and malformed values
/// are reported and skipped.
pub(crate) fn apply_overrides(program: &mut Program, overrides: &[ParameterOverride]) -> Vec<String> {
    let mut warnings = Vec::new();
    for entry in overrides {
        let Some(replacement) = parse_literal(&entry.literal) else {
            warnings.push(format!("{} has a value that is not a plain literal", entry.name));
            continue;
        };
        for statement in program.iter_mut() {
            if let Stmt::Assign { name, value } = &mut statement.node
                && *name == entry.name
            {
                *value = replacement.clone();
            }
        }
    }
    warnings
}

/// What an OpenSCAD file says its parts are made of: `material = "pla";` for all of it, and for single modules
/// `materials = [["shaft", "steel-s235"], ["wheel", "acetal"]];`.
#[derive(Default)]
pub(crate) struct Stated {
    whole: Option<&'static Material>,
    modules: Vec<(String, Option<&'static Material>)>,
}

impl Stated {
    /// The last assignment counts, as OpenSCAD has it. A name that the table does not have says nothing, because a model
    /// may use the word for something of its own.
    pub fn by(program: &Program) -> Self {
        let last = |wanted: &str| {
            program.iter().rev().find_map(|statement| match &statement.node {
                Stmt::Assign { name, value } if name == wanted => Some(value),
                _ => None,
            })
        };
        let row = |value: &Expr| if let Expr::Str(id) = value { materials::material(id) } else { None };
        let pairs = if let Some(Expr::Vector(pairs)) = last("materials") { pairs.as_slice() } else { &[] };
        let pair = |item: &ListElem| match item {
            ListElem::Item(Expr::Vector(pair)) => match pair.as_slice() {
                [ListElem::Item(Expr::Str(module)), ListElem::Item(id)] => Some((module.clone(), row(id))),
                _ => None,
            },
            _ => None,
        };
        Self { whole: last("material").and_then(row), modules: pairs.iter().filter_map(pair).collect() }
    }

    /// For a part by its name, which is the modules it is in with its own last. The nearest one that is listed counts.
    pub fn of(&self, part: Option<&str>) -> Option<&'static Material> {
        let listed = |called: &str| self.modules.iter().find(|(module, _)| is_copy(called, module)).map(|(_, row)| *row);
        part.and_then(|part| part.rsplit('/').find_map(listed)).unwrap_or(self.whole)
    }
}

/// Whether a part's name is a module's, with or without the number that tells copies apart.
fn is_copy(called: &str, module: &str) -> bool {
    called.strip_prefix(module).is_some_and(|rest| {
        rest.is_empty() || rest.strip_prefix('_').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    })
}

/// Replace the literal at `start..end`, but only while it still reads
/// `expected`. An outline can be older than the source; a stale edit is refused
/// instead of landing on the wrong characters.
pub(crate) fn replace_literal(
    source: &str,
    start: u32,
    end: u32,
    expected: &str,
    replacement: &str,
) -> Option<String> {
    let range = start as usize..end as usize;
    if source.get(range.clone())? != expected {
        return None;
    }
    let value = customizer::parse_value(replacement)?;
    let mut out = source.to_owned();
    out.replace_range(range, &literal(&value));
    Some(out)
}

/// One-based line of a byte offset.
pub(crate) fn line_of(source: &str, offset: usize) -> u32 {
    let end = offset.min(source.len());
    source.as_bytes()[..end].iter().filter(|b| **b == b'\n').count() as u32 + 1
}
