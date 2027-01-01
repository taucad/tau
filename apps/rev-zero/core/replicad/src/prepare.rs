//! Turns one TypeScript module into the body of a function that a loader can call and that can be
//! stopped: types go, imports become calls, and every loop and function gets a check.

use std::path::Path;

use oxc::allocator::Allocator;
use oxc::ast::ast::*;
use oxc::ast_visit::{Visit, walk};
use oxc::codegen::{Codegen, CodegenOptions, CodegenReturn};
use oxc::diagnostics::OxcDiagnostic;
use oxc::parser::Parser;
use oxc::semantic::SemanticBuilder;
use oxc::span::{GetSpan, SourceType, Span};
use oxc::transformer::{JsxOptions, TransformOptions, Transformer};

use crate::params::Reader;
use crate::terms::Said;

/// A script that cannot run, and where the trouble starts.
#[derive(Clone, Debug)]
pub struct Fault {
    pub offset: Option<usize>,
    pub reason: String,
}

impl Fault {
    fn new(reason: impl Into<String>) -> Self {
        Self { offset: None, reason: reason.into() }
    }

    fn of(found: &[OxcDiagnostic]) -> Result<(), Self> {
        let Some(first) = found.first() else { return Ok(()) };
        let offset = first.labels.first().map(|label| label.offset());
        Err(Self { offset: offset.map(|at| at as usize), reason: first.message.to_string() })
    }
}

/// Names a script may not use, because the checks are made of them.
const RESERVED: [&str; 2] = ["__fuel", "__spend"];
const CHECK: &str = "if(--__fuel<0)__spend();";

/// Text to put in at byte offsets, and ranges to take out. No line changes its number.
#[derive(Default)]
struct Edits(Vec<(u32, u32, String)>);

impl Edits {
    fn add(&mut self, at: u32, text: impl Into<String>) {
        self.0.push((at, at, text.into()));
    }

    fn replace(&mut self, span: Span, text: impl Into<String>) {
        self.0.push((span.start, span.end, text.into()));
    }

    fn apply(self, source: &str) -> String {
        // Where several bodies end together, the innermost, added last, closes first.
        let closes = |text: &str| text.starts_with([')', '}']);
        let mut order: Vec<_> = (0i64..).zip(self.0).collect();
        order.sort_by_key(|(n, (from, to, text))| if closes(text) { (*from, *to, 0, -n) } else { (*from, *to, 1, *n) });
        let (mut out, mut at) = (String::with_capacity(source.len() * 2), 0);
        for (from, to, text) in order.into_iter().map(|(_, edit)| edit) {
            out.push_str(&source[at.min(from as usize)..from as usize]);
            out.push_str(&text);
            out.extend(source[from as usize..to as usize].matches('\n'));
            at = to as usize;
        }
        out.push_str(&source[at..]);
        out
    }
}

struct Checks(Edits);

impl Checks {
    fn body(&mut self, body: &Statement<'_>) {
        if let Statement::BlockStatement(block) = body {
            self.0.add(block.span.start + 1, CHECK);
        } else {
            self.0.add(body.span().start, format!("{{{CHECK}"));
            self.0.add(body.span().end, "}");
        }
    }

    /// Keeps a function on the stack until what it gives back is worked out. A call in the last place
    /// would otherwise replace it, and an error could not say which line it came from.
    fn stay(&mut self, given: &Expression<'_>) {
        let last = matches!(
            given.get_inner_expression(),
            Expression::CallExpression(_)
                | Expression::ChainExpression(_)
                | Expression::TaggedTemplateExpression(_)
                | Expression::ConditionalExpression(_)
                | Expression::LogicalExpression(_)
                | Expression::SequenceExpression(_)
        );
        if last {
            self.0.add(given.span().start, "[(");
            self.0.add(given.span().end, ")][0]");
        }
    }
}

impl<'a> Visit<'a> for Checks {
    fn visit_while_statement(&mut self, it: &WhileStatement<'a>) {
        self.body(&it.body);
        walk::walk_while_statement(self, it);
    }
    fn visit_do_while_statement(&mut self, it: &DoWhileStatement<'a>) {
        self.body(&it.body);
        walk::walk_do_while_statement(self, it);
    }
    fn visit_for_statement(&mut self, it: &ForStatement<'a>) {
        self.body(&it.body);
        walk::walk_for_statement(self, it);
    }
    fn visit_for_in_statement(&mut self, it: &ForInStatement<'a>) {
        self.body(&it.body);
        walk::walk_for_in_statement(self, it);
    }
    fn visit_for_of_statement(&mut self, it: &ForOfStatement<'a>) {
        self.body(&it.body);
        walk::walk_for_of_statement(self, it);
    }
    fn visit_arrow_function_body(&mut self, it: &ArrowFunctionBody<'a>) {
        if !matches!(it, ArrowFunctionBody::FunctionBody(_)) {
            self.0.add(it.span().start, "(--__fuel<0&&__spend(),");
            self.0.add(it.span().end, ")");
        }
        if let Some(given) = it.as_expression() {
            self.stay(given);
        }
        walk::walk_arrow_function_body(self, it);
    }
    fn visit_return_statement(&mut self, it: &ReturnStatement<'a>) {
        if let Some(given) = &it.argument {
            self.stay(given);
        }
        walk::walk_return_statement(self, it);
    }
    fn visit_function_body(&mut self, it: &FunctionBody<'a>) {
        self.0.add(it.directives.last().map_or(it.span.start + 1, |d| d.span.end), CHECK);
        walk::walk_function_body(self, it);
    }
}

/// Replaces `import` and `export` by calls. `find` turns what a script asks for into a module's path.
struct Links<'f> {
    find: &'f mut dyn FnMut(&str) -> Result<String, String>,
    edits: Edits,
    /// Exported name, and the expression that gives it.
    exports: Vec<(String, String)>,
    stars: String,
    count: u32,
}

impl Links<'_> {
    fn import(&mut self, from: &StringLiteral<'_>) -> Result<String, Fault> {
        let path = (self.find)(from.value.as_str().unwrap_or_default()).map_err(Fault::new)?;
        Ok(format!("__import({path:?})"))
    }

    /// For names that have to be there. Using one that is not says so, where `undefined` says nothing.
    fn names(from: &str) -> String {
        format!("__import.names({from})")
    }

    /// Keep a whole module under a name of ours.
    fn hold(&mut self, span: Span, from: &str) -> String {
        self.count += 1;
        let name = format!("__m{}", self.count);
        self.edits.replace(span, format!("const {name}={from};"));
        name
    }

    fn statement(&mut self, statement: &Statement<'_>) -> Result<(), Fault> {
        let text = |name: &ModuleExportName<'_>| name.name().to_string();
        match statement {
            Statement::ImportDeclaration(it) => {
                let from = self.import(&it.source)?;
                let (mut whole, mut named) = (String::new(), Vec::new());
                for one in it.specifiers.iter().flatten() {
                    match one {
                        ImportDeclarationSpecifier::ImportSpecifier(i) => {
                            named.push(format!("{:?}:{}", text(&i.imported), i.local.name));
                        }
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(i) => {
                            named.push(format!("default:{}", i.local.name));
                        }
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(i) => {
                            whole = format!("const {}={from};", i.local.name);
                        }
                    }
                }
                let named = if named.is_empty() { String::new() } else { format!("const {{{}}}={};", named.join(","), Self::names(&from)) };
                let bare = if whole.is_empty() && named.is_empty() { format!("{from};") } else { String::new() };
                self.edits.replace(it.span, whole + &named + &bare);
            }
            Statement::ExportDeclaration(it) => {
                self.edits.replace(Span::new(it.span.start, it.declaration.span().start), "");
                let names: Vec<String> = match &it.declaration {
                    Declaration::VariableDeclaration(all) => all
                        .declarations
                        .iter()
                        .flat_map(|one| one.id.get_binding_identifiers())
                        .map(|id| id.name.to_string())
                        .collect(),
                    other => other.id().map(|id| id.name.to_string()).into_iter().collect(),
                };
                self.exports.extend(names.into_iter().map(|name| (name.clone(), name)));
            }
            Statement::ExportNamedDeclaration(it) => {
                self.exports.extend(it.specifiers.iter().map(|one| (text(&one.exported), text(&one.local))));
                self.edits.replace(it.span, "");
            }
            Statement::ExportFromDeclaration(it) => {
                let from = self.import(&it.source)?;
                let name = self.hold(it.span, &Self::names(&from));
                let of = |one: &ExportSpecifier<'_>| (text(&one.exported), format!("{name}[{:?}]", text(&one.local)));
                self.exports.extend(it.specifiers.iter().map(of));
            }
            Statement::ExportAllDeclaration(it) => {
                let from = self.import(&it.source)?;
                if let Some(exported) = &it.exported {
                    let name = self.hold(it.span, &from);
                    self.exports.push((text(exported), name));
                } else {
                    self.edits.replace(it.span, "");
                    self.stars += &format!("__all({from});");
                }
            }
            Statement::ExportDefaultDeclaration(it) => {
                let name = match &it.declaration {
                    ExportDefaultDeclarationKind::FunctionDeclaration(f) => f.id.as_ref(),
                    ExportDefaultDeclarationKind::ClassDeclaration(c) => c.id.as_ref(),
                    _ => None,
                }
                .map(|id| id.name.to_string());
                let start = if name.is_some() { "" } else { "const __default=" };
                self.edits.replace(Span::new(it.span.start, it.declaration.span().start), start);
                self.exports.push(("default".to_owned(), name.unwrap_or_else(|| "__default".to_owned())));
            }
            _ => {}
        }
        Ok(())
    }
}

/// `import()` would need a loader that waits.
struct Late(bool);

impl<'a> Visit<'a> for Late {
    fn visit_import_expression(&mut self, _: &ImportExpression<'a>) {
        self.0 = true;
    }
}

/// One value of a module's `defaultParams`.
pub struct Value {
    pub name: String,
    /// As JSON.
    pub value: String,
    /// The `//` comment on the line above, and the one after it on its own line. Empty without one.
    pub above: String,
    pub beside: String,
    /// The heading it stands under, `/* [Look] */`.
    pub group: String,
    /// What the function round it says: `mm(100, [80, 160])`.
    pub said: Said,
}

/// The plain values in a module's `export const defaultParams = { … }`. A value that has to be worked
/// out is left out, because nothing runs here. `None` when the text is not a whole script.
pub fn defaults(source: &str) -> Option<Vec<Value>> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::ts()).parse();
    if !parsed.diagnostics.is_empty() {
        return None;
    }
    let mut reader = Reader::new(&parsed.program);
    let Some(object) = reader.object("defaultParams") else { return Some(Vec::new()) };
    let mut found = Vec::new();
    let mut group = String::new();
    for property in &object.properties {
        let ObjectPropertyKind::ObjectProperty(it) = property else { continue };
        let (from, to) = (it.span.start as usize, it.span.end as usize);
        let after = source[to..].lines().next().unwrap_or_default().trim_start_matches([',', ' ', '\t']);
        let mut before = source[..from].lines().rev();
        // What comes before the property on its own line, unless it starts the line.
        let own = if source[..from].ends_with('\n') { "" } else { before.next().unwrap_or_default() };
        let mut above = before.next().filter(|_| own.trim().is_empty()).unwrap_or_default().trim();
        let mut description = "";
        if let Some(text) = above.strip_prefix("//") {
            description = text.trim();
            above = before.next().unwrap_or_default().trim();
        }
        if let Some(heading) = above.strip_prefix("/*").and_then(|text| text.strip_suffix("*/")).map(str::trim)
            && let Some(heading) = heading.strip_prefix('[').and_then(|text| text.strip_suffix(']'))
        {
            group = heading.trim().to_owned();
        }
        let Some(name) = it.key.static_name().and_then(|name| name.as_str().map(str::to_owned)) else { continue };
        let Some((value, said)) = reader.value(&name, &it.value, source) else { continue };
        let beside = after.strip_prefix("//").unwrap_or_default().trim().to_owned();
        found.push(Value { name, value, above: description.to_owned(), beside, group: group.clone(), said });
    }
    Some(found)
}

/// A module, ready to run.
#[derive(Clone, Debug)]
pub(crate) struct Script {
    /// The body of `function (__import, __export, __all)`.
    pub code: String,
    /// For each line of `code`, the byte where the line it came from starts in the source.
    pub lines: Vec<usize>,
}

fn lines(made: &CodegenReturn<'_>, source: &str) -> Vec<usize> {
    let starts: Vec<usize> = std::iter::once(0).chain(source.match_indices('\n').map(|(at, _)| at + 1)).collect();
    let mut lines = vec![None; made.code.lines().count()];
    for token in made.map.iter().flat_map(|map| map.get_tokens()) {
        if let Some(line) = lines.get_mut(token.get_dst_line() as usize) {
            line.get_or_insert(starts.get(token.get_src_line() as usize).copied().unwrap_or_default());
        }
    }
    // A line that was added belongs to the one before it.
    let belong = |last: &mut usize, line: Option<usize>| {
        *last = line.unwrap_or(*last);
        Some(*last)
    };
    lines.into_iter().scan(0, belong).collect()
}

/// The code of a circuit and its lines, as [`lines`] has them. A circuit is one expression over many lines, and it is printed on a
/// few. So a line is begun again wherever the source begins one behind a bracket, a comma, a colon or an arrow, and a fault in it has its own line.
fn relined(made: &CodegenReturn<'_>, source: &str) -> (String, Vec<usize>) {
    let starts: Vec<usize> = std::iter::once(0).chain(source.match_indices('\n').map(|(at, _)| at + 1)).collect();
    let mut tokens = made.map.iter().flat_map(|map| map.get_tokens()).peekable();
    let (mut out, mut lines, mut last) = (String::with_capacity(made.code.len() * 2), Vec::new(), 0);
    for (number, line) in made.code.split_inclusive('\n').enumerate() {
        let (mut column, mut own) = (0, None);
        for letter in line.chars() {
            while let Some(token) = tokens.next_if(|token| (token.get_dst_line() as usize, token.get_dst_col()) <= (number, column)) {
                let start = starts.get(token.get_src_line() as usize).copied().unwrap_or_default();
                if own.is_some_and(|own| own != start) && out.trim_end_matches(' ').ends_with(['(', '[', '{', ',', ':', '>']) {
                    out.push('\n');
                    lines.push(own.unwrap_or(last));
                    (last, own) = (own.unwrap_or(last), Some(start));
                }
                own = own.or(Some(start));
            }
            out.push(letter);
            column += letter.len_utf16() as u32;
        }
        last = own.unwrap_or(last);
        lines.push(last);
    }
    (out, lines)
}

pub(crate) fn prepare(
    source: &str,
    path: &str,
    find: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Script, Fault> {
    if let Some(name) = RESERVED.into_iter().find(|name| source.contains(name)) {
        return Err(Fault { offset: source.find(name), reason: format!("“{name}” is a reserved name") });
    }
    let allocator = Allocator::default();
    let kind = SourceType::from_path(path).map_err(|e| Fault::new(e.to_string()))?;
    let first = Parser::new(&allocator, source, kind).parse();
    Fault::of(&first.diagnostics)?;
    let mut late = Late(false);
    late.visit_program(&first.program);
    if late.0 {
        return Err(Fault::new("Imports belong at the top of the file"));
    }

    let mut checks = Checks(Edits::default());
    checks.visit_program(&first.program);
    let checked = checks.0.apply(source);
    let mut second = Parser::new(&allocator, &checked, kind).parse();
    Fault::of(&second.diagnostics)?;
    let scoping = SemanticBuilder::new().with_enum_eval(true).build(&second.program).semantic.into_scoping();
    // In development each word of a circuit is given the line that it stands on, as the source has it.
    let options = TransformOptions { jsx: JsxOptions { development: true, ..JsxOptions::default() }, ..TransformOptions::default() };
    let done = Transformer::new(&allocator, Path::new(path), &options).build_with_scoping(scoping, &mut second.program);
    Fault::of(&done.diagnostics)?;

    let options = CodegenOptions { source_map_path: Some(path.into()), ..CodegenOptions::default() };
    let made = Codegen::new().with_options(options).build(&second.program);
    // The checks added no line, so a line of `checked` is a line of `source`.
    let (plain, lines) = if kind.is_jsx() {
        relined(&made, source)
    } else {
        let lines = lines(&made, source);
        (made.code, lines)
    };
    let third = Parser::new(&allocator, &plain, SourceType::mjs()).parse();
    Fault::of(&third.diagnostics)?;
    let mut links = Links { find, edits: Edits::default(), exports: Vec::new(), stars: String::new(), count: 0 };
    for statement in &third.program.body {
        links.statement(statement)?;
    }
    let exports: Vec<_> =
        links.exports.iter().map(|(name, value)| format!("get {name:?}(){{return {value}}}")).collect();
    let body = links.edits.apply(&plain);
    let code = format!("\"use strict\";__export({{{}}});{}{body}", exports.join(","), links.stars);
    Ok(Script { code, lines })
}
