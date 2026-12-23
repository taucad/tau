//! The model as an editable tree: every operation, its arguments and its children.
//!
//! The parser keeps positions for statements but not for arguments, so the
//! arguments are read back from the statement's tokens.

use std::collections::HashMap;
use std::ops::Range;

use openrscad_syntax::{Program, Spanned, Stmt, customizer, lexer::{SpannedToken, Token}};

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutlineKind {
    /// A shape, transform, boolean or call to one of the model's own modules.
    Operation,
    /// `module name(…) { … }`.
    Definition,
    /// `for`, `if`, `let` and bare blocks.
    Control,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct OutlineArgument {
    /// The written name, or the parameter a positional argument lands on.
    pub name: String,
    pub text: String,
    pub start: u32,
    pub end: u32,
    /// Whether `text` is a plain literal that `replace_literal` can change.
    pub editable: bool,
}

/// One row of the tree, in source order. `depth` gives the nesting.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct OutlineNode {
    pub name: String,
    pub kind: OutlineKind,
    pub depth: u32,
    pub start: u32,
    pub end: u32,
    pub arguments: Vec<OutlineArgument>,
}

/// Positional parameter names of the built-in modules.
fn builtin_parameters(name: &str) -> &'static [&'static str] {
    match name {
        "cube" | "square" => &["size", "center"],
        "sphere" | "circle" => &["r"],
        "cylinder" => &["h", "r1", "r2", "center"],
        "translate" | "scale" | "mirror" => &["v"],
        "rotate" => &["a", "v"],
        "color" => &["c", "alpha"],
        "linear_extrude" => &["height", "center", "convexity", "twist", "slices", "scale"],
        "rotate_extrude" => &["angle"],
        "offset" => &["r"],
        "resize" => &["newsize", "auto"],
        "polygon" => &["points", "paths"],
        "polyhedron" => &["points", "faces"],
        "text" => &["text", "size", "font"],
        "projection" => &["cut"],
        "multmatrix" => &["m"],
        _ => &[],
    }
}

struct Outliner<'a> {
    source: &'a str,
    tokens: Vec<SpannedToken>,
    modules: HashMap<String, Vec<String>>,
    out: Vec<OutlineNode>,
}

pub(crate) fn outline(source: &str, program: &Program, tokens: Vec<SpannedToken>) -> Vec<OutlineNode> {
    let mut modules = HashMap::new();
    collect_modules(program, &mut modules);
    let mut outliner = Outliner { source, tokens, modules, out: Vec::new() };
    outliner.walk(program, 0);
    outliner.out
}

fn collect_modules(statements: &[Spanned<Stmt>], out: &mut HashMap<String, Vec<String>>) {
    for statement in statements {
        if let Stmt::ModuleDef { name, params, body } = &statement.node {
            out.insert(name.clone(), params.iter().map(|p| p.name.clone()).collect());
            collect_modules(body, out);
        }
    }
}

impl Outliner<'_> {
    fn walk(&mut self, statements: &[Spanned<Stmt>], depth: u32) {
        for statement in statements {
            let (name, kind, bodies): (&str, _, Vec<&[Spanned<Stmt>]>) = match &statement.node {
                Stmt::ModuleCall { name, children, .. } => (name, OutlineKind::Operation, vec![children]),
                Stmt::ModuleDef { name, body, .. } => (name, OutlineKind::Definition, vec![body]),
                Stmt::For { body, .. } => ("for", OutlineKind::Control, vec![body]),
                Stmt::Let { body, .. } => ("let", OutlineKind::Control, vec![body]),
                Stmt::If { then, els, .. } => ("if", OutlineKind::Control, vec![then, els]),
                Stmt::Block(body) => {
                    self.walk(body, depth);
                    continue;
                }
                Stmt::Assign { .. } | Stmt::FunctionDef { .. } | Stmt::Include { .. } | Stmt::Use { .. } => continue,
            };
            let arguments = self.arguments(name, kind, &statement.span);
            self.out.push(OutlineNode {
                name: name.to_owned(),
                kind,
                depth,
                start: statement.span.start as u32,
                end: statement.span.end as u32,
                arguments,
            });
            for body in bodies {
                self.walk(body, depth + 1);
            }
        }
    }

    /// The arguments between the statement's first parenthesis and its match.
    fn arguments(&self, name: &str, kind: OutlineKind, span: &Range<usize>) -> Vec<OutlineArgument> {
        let first = self.tokens.partition_point(|t| t.span.start < span.start);
        let tokens = &self.tokens[first..];
        let Some(open) = tokens
            .iter()
            .take_while(|t| t.span.start < span.end)
            .position(|t| t.token == Token::LParen)
        else {
            return Vec::new();
        };
        let mut pieces: Vec<&[SpannedToken]> = Vec::new();
        let (mut depth, mut start) = (0u32, open + 1);
        for (index, token) in tokens.iter().enumerate().skip(open + 1) {
            match token.token {
                Token::LParen | Token::LBracket => depth += 1,
                Token::RParen if depth == 0 => {
                    pieces.push(&tokens[start..index]);
                    break;
                }
                Token::RParen | Token::RBracket => depth = depth.saturating_sub(1),
                Token::Comma if depth == 0 => {
                    pieces.push(&tokens[start..index]);
                    start = index + 1;
                }
                _ => {}
            }
        }

        let declared = self.modules.get(name).filter(|_| kind == OutlineKind::Operation);
        let mut position = 0usize;
        let mut out = Vec::new();
        for piece in pieces {
            // A declared parameter without a default has no value to show.
            if kind == OutlineKind::Definition && piece.len() == 1 {
                continue;
            }
            let (label, value) = match piece {
                [SpannedToken { token: Token::Ident(label), .. }, SpannedToken { token: Token::Assign, .. }, rest @ ..] => {
                    (label.clone(), rest)
                }
                _ => {
                    let positional = match declared {
                        Some(names) => names.get(position).cloned(),
                        None => builtin_parameters(name).get(position).map(|n| (*n).to_owned()),
                    };
                    position += 1;
                    (positional.unwrap_or_default(), piece)
                }
            };
            let (Some(head), Some(tail)) = (value.first(), value.last()) else { continue };
            let range = head.span.start..tail.span.end;
            let Some(text) = self.source.get(range.clone()) else { continue };
            out.push(OutlineArgument {
                name: label,
                editable: customizer::parse_value(text).is_some(),
                text: text.to_owned(),
                start: range.start as u32,
                end: range.end as u32,
            });
        }
        out
    }
}
