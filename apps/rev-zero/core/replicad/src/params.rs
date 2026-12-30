//! What a model says about its numbers with `@taucad/params`, and its `facts`: what follows from them, what has to hold
//! and what is wished for. It is read from the text, and nothing runs.

use std::collections::HashMap;

use crate::terms::{Do, Fact, Is, Said, Slip, Term, UNITS};
use oxc::allocator::Allocator;
use oxc::ast::ast::*;
use oxc::parser::Parser;
use oxc::span::{GetSpan, SourceType};

pub const MODULE: &str = "@taucad/params";

/// The module as a script gets it.
pub(crate) fn module() -> String {
    let units = UNITS.iter().map(|(name, size)| format!("export const {name} = unit({size:?});\n"));
    include_str!("../js/params.ts").to_owned() + &units.collect::<String>()
}

/// A plain number, worked out. `None` when it needs anything of the model.
pub fn plain(term: &Term) -> Option<f64> {
    let one = |at: usize| match term {
        Term::Do(_, of) => plain(of.get(at)?),
        _ => None,
    };
    match term {
        Term::Number(value) | Term::Measure(value, _) => Some(*value),
        Term::Do(Do::Add, _) => Some(one(0)? + one(1)?),
        Term::Do(Do::Subtract, _) => Some(one(0)? - one(1)?),
        Term::Do(Do::Multiply, _) => Some(one(0)? * one(1)?),
        Term::Do(Do::Divide, _) => Some(one(0)? / one(1)?),
        Term::Do(Do::Minus, _) => Some(-one(0)?),
        _ => None,
    }
}

/// What a name stands for where it is used.
#[derive(Clone)]
enum Bound<'a> {
    /// The model's values, all of them.
    Sizes,
    Made,
    /// `made.part('Lid')`.
    Part(String),
    Term(Term),
    Code(&'a Expression<'a>),
    Function(&'a FormalParameters<'a>, Body<'a>),
}

#[derive(Clone, Copy)]
enum Body<'a> {
    Block(&'a FunctionBody<'a>),
    Value(&'a Expression<'a>),
}

type Names<'a> = HashMap<&'a str, Bound<'a>>;

/// A formula that calls itself, or grows without end, is not read.
const DEEPEST: usize = 40;
const LONGEST: usize = 4_000;

/// One script, with the names at its top.
pub(crate) struct Reader<'a> {
    helpers: HashMap<&'a str, &'a str>,
    top: Names<'a>,
    steps: usize,
    pub slips: Vec<Slip>,
}

fn function<'a>(value: &'a Expression<'a>) -> Option<Bound<'a>> {
    match value.get_inner_expression() {
        Expression::ArrowFunctionExpression(it) => Some(Bound::Function(
            &it.params,
            match &it.body {
                ArrowFunctionBody::FunctionBody(body) => Body::Block(body),
                body => Body::Value(body.as_expression()?),
            },
        )),
        Expression::FunctionExpression(it) => Some(Bound::Function(&it.params, Body::Block(it.body.as_ref()?))),
        _ => None,
    }
}

impl<'a> Reader<'a> {
    pub fn new(program: &'a Program<'a>) -> Self {
        let mut reader = Self { helpers: HashMap::new(), top: HashMap::new(), steps: 0, slips: Vec::new() };
        for statement in &program.body {
            match statement {
                Statement::ImportDeclaration(it) if it.source.value.as_str() == Some(MODULE) => {
                    for one in it.specifiers.iter().flatten() {
                        if let ImportDeclarationSpecifier::ImportSpecifier(one) = one {
                            let ModuleExportName::IdentifierName(name) = &one.imported else { continue };
                            reader.helpers.insert(one.local.name.as_str(), name.name.as_str());
                        }
                    }
                }
                Statement::ExportDeclaration(it) => reader.declare(&it.declaration),
                Statement::FunctionDeclaration(it) => reader.name(it),
                Statement::VariableDeclaration(it) => reader.variables(it),
                _ => {}
            }
        }
        reader
    }

    fn declare(&mut self, declaration: &'a Declaration<'a>) {
        match declaration {
            Declaration::VariableDeclaration(it) => self.variables(it),
            Declaration::FunctionDeclaration(it) => self.name(it),
            _ => {}
        }
    }

    fn name(&mut self, it: &'a Function<'a>) {
        if let (Some(id), Some(body)) = (&it.id, &it.body) {
            self.top.insert(id.name.as_str(), Bound::Function(&it.params, Body::Block(body)));
        }
    }

    fn variables(&mut self, it: &'a VariableDeclaration<'a>) {
        // What can change later is not what it says here.
        for one in it.declarations.iter().filter(|_| it.kind == VariableDeclarationKind::Const) {
            if let (BindingPattern::BindingIdentifier(id), Some(value)) = (&one.id, &one.init) {
                self.top.insert(id.name.as_str(), function(value).unwrap_or(Bound::Code(value)));
            }
        }
    }

    fn slip(&mut self, at: u32, stops: bool, reason: String) {
        self.slips.push(Slip { at: at as usize, reason, stops });
    }

    /// The object that a name at the top holds.
    pub fn object(&self, name: &str) -> Option<&'a ObjectExpression<'a>> {
        match self.top.get(name)? {
            Bound::Code(value) => match value.get_inner_expression() {
                Expression::ObjectExpression(it) => Some(it),
                _ => None,
            },
            _ => None,
        }
    }

    fn number(&mut self, value: &'a Expression<'a>) -> Option<f64> {
        plain(&self.term(value, &Names::new(), 0))
    }

    /// `[80, 160]`, in the unit it stands in.
    fn range(&mut self, value: &'a Expression<'a>, size: f64) -> Option<(f64, f64)> {
        let Expression::ArrayExpression(it) = value.get_inner_expression() else { return None };
        let ends: Option<Vec<f64>> = it.elements.iter().map(|one| self.number(one.as_expression()?)).collect();
        match ends?[..] {
            [least, most] => Some((least * size, most * size)),
            _ => None,
        }
    }

    /// The unit round a value, if there is one: its name and its size.
    fn unit(&self, call: &CallExpression<'a>) -> Option<(&'static str, f64)> {
        let helper = self.helpers.get(call.callee.get_identifier_reference()?.name.as_str())?;
        UNITS.into_iter().find(|(name, _)| name == helper)
    }

    /// A value of `defaultParams`: as JSON, and what stands round it. `None` when it has to be worked out by running.
    pub fn value(&mut self, name: &str, value: &'a Expression<'a>, source: &str) -> Option<(String, Said)> {
        let Expression::CallExpression(call) = value.get_inner_expression() else { return Some((self.json(value)?, Said::default())) };
        let called = call.callee.get_identifier_reference()?.name.as_str();
        let argument = |at: usize| call.arguments.get(at).and_then(Argument::as_expression);
        if self.helpers.get(called) == Some(&"oneOf") {
            return self.one_of(argument(0)?, argument(1), argument(2));
        }
        let Some((unit, size)) = self.unit(call) else {
            if !self.top.contains_key(called) && !self.helpers.contains_key(called) || self.helpers.get(called).is_some_and(|it| *it != "solve") {
                let given = argument(0).map_or("1", |it| &source[it.span().start as usize..it.span().end as usize]);
                self.slip(call.span.start, true, unknown(self.helpers.get(called).unwrap_or(&called), given));
            }
            return None;
        };
        let given = self.number(argument(0)?)? * size;
        let mut said = Said { unit: Some(unit), ..Said::default() };
        if let Some(second) = argument(1) {
            said.range = self.range(second, size);
            match said.range {
                None => self.slip(second.span().start, false, format!("The range of {name} is two numbers, as in {unit}(5, [1, 10])")),
                Some((least, most)) if least > most => {
                    said.range = Some((most, least));
                    self.slip(second.span().start, false, format!("The range of {name} is written backwards"));
                }
                Some((least, most)) if given < least || given > most => {
                    self.slip(call.span.start, false, format!("{name} starts outside its own range. Change the first number or the range"));
                }
                Some(_) => {}
            }
        }
        if let Some(Expression::ObjectExpression(more)) = argument(2).map(Expression::get_inner_expression) {
            for one in &more.properties {
                let ObjectPropertyKind::ObjectProperty(one) = one else { continue };
                match one.key.static_name().as_ref().and_then(|key| key.as_str()) {
                    Some("step") => said.step = self.number(&one.value).map(|step| step * size).filter(|step| *step > 0.0),
                    // A promise about what it changes. It is checked elsewhere, and nothing goes by it.
                    Some("changes") => {}
                    _ => self.slip(one.span.start, false, format!("{name} has an option that does not exist. There are step and changes")),
                }
            }
        }
        // In millionths, as the app has them: three inches are 76.2 mm, and not the number beside it that a computer finds.
        Some((((given * 1e6).round() / 1e6).to_string(), said))
    }

    fn one_of(&mut self, value: &'a Expression<'a>, choices: Option<&'a Expression<'a>>, unit: Option<&'a Expression<'a>>) -> Option<(String, Said)> {
        let unit = match unit.map(Expression::get_inner_expression) {
            Some(Expression::StringLiteral(it)) => UNITS.into_iter().find(|(name, _)| Some(*name) == it.value.as_str()),
            _ => None,
        };
        let mut found = Vec::new();
        match choices?.get_inner_expression() {
            Expression::ArrayExpression(it) => {
                for one in &it.elements {
                    let literal = self.json(one.as_expression()?)?;
                    found.push((literal.clone(), literal.trim_matches('"').to_owned()));
                }
            }
            Expression::ObjectExpression(it) => {
                for one in &it.properties {
                    let ObjectPropertyKind::ObjectProperty(one) = one else { return None };
                    let key = one.key.static_name()?.as_str()?.to_owned();
                    let literal = if matches!(one.key, PropertyKey::NumericLiteral(_)) { key } else { quoted(&key)? };
                    found.push((literal, self.json(&one.value)?.trim_matches('"').to_owned()));
                }
            }
            _ => return None,
        }
        let literal = self.json(value)?;
        if !found.iter().any(|(known, _)| *known == literal) {
            let known = found.iter().map(|(known, _)| known.as_str()).collect::<Vec<_>>().join(", ");
            self.slip(value.span().start, false, format!("It starts with {literal}, which is not one of its choices. There are: {known}"));
        }
        Some((literal, Said { unit: unit.map(|(name, _)| name), choices: found, ..Said::default() }))
    }

    pub fn json(&mut self, value: &'a Expression<'a>) -> Option<String> {
        match value.get_inner_expression() {
            Expression::BooleanLiteral(it) => Some(it.value.to_string()),
            Expression::StringLiteral(it) => quoted(it.value.as_str()?),
            Expression::ArrayExpression(it) => {
                let items: Option<Vec<_>> = it.elements.iter().map(|it| self.json(it.as_expression()?)).collect();
                Some(format!("[{}]", items?.join(", ")))
            }
            value => self.number(value).filter(|value| value.is_finite()).map(|value| value.to_string()),
        }
    }

    /// The entries of `facts`.
    pub fn facts(&mut self) -> Vec<Fact> {
        let Some(Bound::Function(parameters, body)) = self.top.get("facts").cloned() else { return Vec::new() };
        let mut names = Names::new();
        for (parameter, bound) in parameters.items.iter().zip([Bound::Sizes, Bound::Made]) {
            self.bind(&parameter.pattern, bound, &mut names);
        }
        let Some(value) = self.returned(body, &mut names, 0) else { return Vec::new() };
        let Expression::ObjectExpression(object) = value.get_inner_expression() else { return Vec::new() };
        let mut found = Vec::new();
        for one in &object.properties {
            let ObjectPropertyKind::ObjectProperty(one) = one else { continue };
            let Some(name) = one.key.static_name().and_then(|name| name.as_str().map(str::to_owned)) else { continue };
            self.steps = 0;
            if let Some(is) = self.fact(&name, one, &names) {
                found.push(Fact { name, at: one.span.start as usize, is });
            }
        }
        found
    }

    fn fact(&mut self, name: &str, one: &'a ObjectProperty<'a>, names: &Names<'a>) -> Option<Is> {
        if let Expression::CallExpression(call) = one.value.get_inner_expression()
            && let Some(called) = call.callee.get_identifier_reference()
            && self.helpers.get(called.name.as_str()) == Some(&"solve")
        {
            let argument = |at: usize| call.arguments.get(at).and_then(Argument::as_expression);
            let (Some(free), Some(measured), Some(wanted)) = (argument(0), argument(1), argument(2)) else {
                self.slip(one.span.start, false, format!("The wish “{name}” needs three things: solve(p.wall, made.mass, grams(200)). They are what gives way, what is measured, and how much of it"));
                return None;
            };
            let Expression::CallExpression(amount) = wanted.get_inner_expression() else {
                let wanted = self.number(wanted)?;
                return Some(Is::Wish { free: self.term(free, names, 0), measured: self.term(measured, names, 0), wanted, said: Said::default() });
            };
            let Some((unit, size)) = self.unit(amount) else {
                self.slip(wanted.span().start, false, format!("The amount of the wish “{name}” has no unit that is known here"));
                return None;
            };
            let given = self.number(amount.arguments.first()?.as_expression()?)? * size;
            let range = amount.arguments.get(1).and_then(Argument::as_expression).and_then(|it| self.range(it, size));
            let said = Said { unit: Some(unit), range, ..Said::default() };
            return Some(Is::Wish { free: self.term(free, names, 0), measured: self.term(measured, names, 0), wanted: given, said });
        }
        let term = self.term(&one.value, names, 0);
        Some(if is_rule(&term) { Is::Rule(term) } else { Is::Value(term) })
    }

    fn bind(&mut self, pattern: &'a BindingPattern<'a>, bound: Bound<'a>, names: &mut Names<'a>) {
        match pattern {
            BindingPattern::BindingIdentifier(id) => {
                names.insert(id.name.as_str(), bound);
            }
            BindingPattern::ObjectPattern(it) => {
                for one in &it.properties {
                    let (Some(key), BindingPattern::BindingIdentifier(id)) = (one.key.static_name(), &one.value) else { continue };
                    let Some(key) = key.as_str() else { continue };
                    let term = match &bound {
                        Bound::Sizes => Term::Size(key.to_owned()),
                        Bound::Made => Term::Made { measure: key.to_owned(), part: None },
                        Bound::Part(part) => Term::Made { measure: key.to_owned(), part: Some(part.clone()) },
                        _ => Term::Unread,
                    };
                    names.insert(id.name.as_str(), Bound::Term(term));
                }
            }
            _ => {}
        }
    }

    /// What a function gives back, when it only names things on its way there. `names` gets them.
    fn returned(&mut self, body: Body<'a>, names: &mut Names<'a>, deep: usize) -> Option<&'a Expression<'a>> {
        let block = match body {
            Body::Value(value) => return Some(value),
            Body::Block(block) => block,
        };
        for statement in &block.statements {
            match statement {
                Statement::VariableDeclaration(it) if it.kind == VariableDeclarationKind::Const => {
                    for one in &it.declarations {
                        let value = one.init.as_ref()?;
                        let bound = self.bound(value, names, deep + 1);
                        self.bind(&one.id, bound, names);
                    }
                }
                Statement::ReturnStatement(it) => return it.argument.as_ref(),
                // A loop or a branch has to run.
                _ => return None,
            }
        }
        None
    }

    fn bound(&mut self, value: &'a Expression<'a>, names: &Names<'a>, deep: usize) -> Bound<'a> {
        if let Some(function) = function(value) {
            return function;
        }
        match value.get_inner_expression() {
            Expression::Identifier(it) => match names.get(it.name.as_str()) {
                Some(bound @ (Bound::Sizes | Bound::Made | Bound::Part(_) | Bound::Function(..))) => bound.clone(),
                _ => Bound::Term(self.term(value, names, deep)),
            },
            Expression::CallExpression(it) => match self.part(it, names) {
                Some(part) => Bound::Part(part),
                None => Bound::Term(self.term(value, names, deep)),
            },
            _ => Bound::Term(self.term(value, names, deep)),
        }
    }

    /// `made.part('Lid')`.
    fn part(&self, call: &'a CallExpression<'a>, names: &Names<'a>) -> Option<String> {
        let Expression::StaticMemberExpression(it) = &call.callee else { return None };
        let holder = it.object.get_identifier_reference()?;
        let is_made = matches!(names.get(holder.name.as_str()), Some(Bound::Made)) && it.property.name == "part";
        match call.arguments.first()?.as_expression()? {
            Expression::StringLiteral(it) if is_made => Some(it.value.as_str()?.to_owned()),
            _ => None,
        }
    }

    fn term(&mut self, value: &'a Expression<'a>, names: &Names<'a>, deep: usize) -> Term {
        self.steps += 1;
        if deep > DEEPEST || self.steps > LONGEST {
            return Term::Unread;
        }
        let deep = deep + 1;
        match value.get_inner_expression() {
            Expression::NumericLiteral(it) => Term::Number(it.value),
            Expression::BooleanLiteral(it) => Term::Do(Do::Same, vec![Term::Number(1.0), Term::Number(f64::from(u8::from(it.value)))]),
            Expression::StringLiteral(it) => it.value.as_str().map_or(Term::Unread, |text| Term::Text(text.to_owned())),
            Expression::Identifier(it) => match names.get(it.name.as_str()) {
                Some(Bound::Term(term)) => term.clone(),
                Some(_) => Term::Unread,
                None if it.name == "Infinity" => Term::Number(f64::INFINITY),
                None => match self.top.get(it.name.as_str()) {
                    Some(Bound::Code(value)) => {
                        let value = *value;
                        self.term(value, &Names::new(), deep)
                    }
                    _ => Term::Unread,
                },
            },
            Expression::StaticMemberExpression(it) => self.member(it, names),
            Expression::UnaryExpression(it) => {
                let of = self.term(&it.argument, names, deep);
                match (it.operator, of) {
                    (UnaryOperator::UnaryNegation, Term::Number(value)) => Term::Number(-value),
                    (UnaryOperator::UnaryNegation, of) => Term::Do(Do::Minus, vec![of]),
                    (UnaryOperator::UnaryPlus, of) => of,
                    (UnaryOperator::LogicalNot, of) => Term::Do(Do::Not, vec![of]),
                    _ => Term::Unread,
                }
            }
            Expression::BinaryExpression(it) => {
                let how = match it.operator {
                    BinaryOperator::Addition => Do::Add,
                    BinaryOperator::Subtraction => Do::Subtract,
                    BinaryOperator::Multiplication => Do::Multiply,
                    BinaryOperator::Division => Do::Divide,
                    BinaryOperator::Remainder => Do::Remainder,
                    BinaryOperator::Exponential => Do::Power,
                    BinaryOperator::LessEqualThan => Do::AtMost,
                    BinaryOperator::GreaterEqualThan => Do::AtLeast,
                    BinaryOperator::LessThan => Do::Below,
                    BinaryOperator::GreaterThan => Do::Above,
                    BinaryOperator::StrictEquality | BinaryOperator::Equality => Do::Same,
                    BinaryOperator::StrictInequality | BinaryOperator::Inequality => Do::Different,
                    _ => return Term::Unread,
                };
                Term::Do(how, vec![self.term(&it.left, names, deep), self.term(&it.right, names, deep)])
            }
            Expression::LogicalExpression(it) => {
                let how = match it.operator {
                    LogicalOperator::And => Do::And,
                    LogicalOperator::Or => Do::Or,
                    LogicalOperator::Coalesce => return Term::Unread,
                };
                Term::Do(how, vec![self.term(&it.left, names, deep), self.term(&it.right, names, deep)])
            }
            Expression::ConditionalExpression(it) => {
                Term::Do(Do::Choose, [&it.test, &it.consequent, &it.alternate].map(|it| self.term(it, names, deep)).into())
            }
            Expression::CallExpression(it) => self.call(it, names, deep),
            _ => Term::Unread,
        }
    }

    fn member(&mut self, it: &'a StaticMemberExpression<'a>, names: &Names<'a>) -> Term {
        // `made.size.x` has two names after what holds them.
        let (mut path, mut holder) = (vec![it.property.name.as_str()], &it.object);
        while let Expression::StaticMemberExpression(inner) = holder.get_inner_expression() {
            path.insert(0, inner.property.name.as_str());
            holder = &inner.object;
        }
        let path = path.join(".");
        if let Expression::CallExpression(call) = holder.get_inner_expression() {
            return self.part(call, names).map_or(Term::Unread, |part| Term::Made { measure: path, part: Some(part) });
        }
        let Some(holder) = holder.get_identifier_reference() else { return Term::Unread };
        match names.get(holder.name.as_str()) {
            Some(Bound::Sizes) => match path.strip_suffix(".length") {
                Some(name) => Term::Letters(name.to_owned()),
                None => Term::Size(path),
            },
            Some(Bound::Made) => Term::Made { measure: path, part: None },
            Some(Bound::Part(part)) => Term::Made { measure: path, part: Some(part.clone()) },
            Some(Bound::Term(Term::Size(name))) if path == "length" => Term::Letters(name.clone()),
            None if holder.name == "Math" && path == "PI" => Term::Number(std::f64::consts::PI),
            // A constant of the model's own, such as `tooth.dedendum`.
            None => match self.object(holder.name.as_str()).and_then(|object| entry(object, &path)) {
                Some(value) => self.term(value, &Names::new(), DEEPEST / 2),
                None => Term::Unread,
            },
            _ => Term::Unread,
        }
    }

    fn call(&mut self, call: &'a CallExpression<'a>, names: &Names<'a>, deep: usize) -> Term {
        if let Some((unit, size)) = self.unit(call) {
            let Some(first) = call.arguments.first().and_then(Argument::as_expression) else { return Term::Unread };
            let first = self.term(first, names, deep);
            if let Some(value) = plain(&first) {
                return Term::Measure(value * size, unit);
            }
            self.slip(call.span.start, false, format!("{unit}(…) is for a plain number. What stands in it is worked out and has its unit already, so leave {unit} out"));
            return first;
        }
        if let Expression::StaticMemberExpression(it) = &call.callee
            && it.object.get_identifier_reference().is_some_and(|holder| holder.name == "Math")
        {
            let how = match it.property.name.as_str() {
                "min" => Do::Least,
                "max" => Do::Most,
                "hypot" => Do::Hypotenuse,
                "abs" => Do::Magnitude,
                "round" => Do::Round,
                "floor" => Do::Floor,
                "ceil" => Do::Ceiling,
                "sqrt" => Do::Root,
                "sin" => Do::Sine,
                "cos" => Do::Cosine,
                "tan" => Do::Tangent,
                "pow" => Do::Power,
                _ => return Term::Unread,
            };
            let of: Option<Vec<_>> = call.arguments.iter().map(|it| Some(self.term(it.as_expression()?, names, deep))).collect();
            return of.map_or(Term::Unread, |of| Term::Do(how, of));
        }
        // A function of the model's own, followed with what it is given.
        let Some(called) = call.callee.get_identifier_reference() else { return Term::Unread };
        let found = names.get(called.name.as_str()).or_else(|| self.top.get(called.name.as_str())).cloned();
        let Some(Bound::Function(parameters, body)) = found else { return Term::Unread };
        let mut inner: Names<'a> = names.iter().filter(|(_, bound)| !matches!(bound, Bound::Term(_))).map(|(name, bound)| (*name, bound.clone())).collect();
        for (at, parameter) in parameters.items.iter().enumerate() {
            let bound = match (call.arguments.get(at).and_then(Argument::as_expression), &parameter.initializer) {
                (Some(given), _) => self.bound(given, names, deep),
                (None, Some(usual)) => self.bound(usual, &Names::new(), deep),
                (None, None) => Bound::Term(Term::Unread),
            };
            self.bind(&parameter.pattern, bound, &mut inner);
        }
        match self.returned(body, &mut inner, deep) {
            Some(value) => self.term(value, &inner, deep),
            None => Term::Unread,
        }
    }
}

fn entry<'a>(object: &'a ObjectExpression<'a>, name: &str) -> Option<&'a Expression<'a>> {
    object.properties.iter().find_map(|one| match one {
        ObjectPropertyKind::ObjectProperty(one) if one.key.static_name().and_then(|key| key.as_str().map(|key| key == name)) == Some(true) => Some(&one.value),
        _ => None,
    })
}

fn quoted(text: &str) -> Option<String> {
    (!text.contains(char::is_control)).then(|| format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"")))
}

/// Whether something holds or not, and is no amount.
fn is_rule(term: &Term) -> bool {
    use Do::*;
    matches!(term, Term::Do(AtMost | AtLeast | Below | Above | Same | Different | And | Or | Not, _))
}

/// What to write in place of a unit that does not exist. A hint about a unit has to change the number too.
fn unknown(called: &str, given: &str) -> String {
    let exists = |name: &str| UNITS.iter().any(|(known, _)| *known == name);
    if exists(called) {
        return format!("{called} is not imported. Add it to the import from '{MODULE}'");
    }
    let lower = called.to_lowercase();
    let instead = match lower.as_str() {
        "millimeter" | "millimeters" | "millimetre" | "millimetres" => format!("mm({given})"),
        "centimeter" | "centimeters" | "centimetre" | "centimetres" => format!("cm({given})"),
        "m" | "meter" | "meters" | "metre" | "metres" => format!("mm({given} * 1000)"),
        "in" | "inches" => format!("inch({given})"),
        "ft" | "foot" | "feet" => format!("inch({given} * 12)"),
        "degree" | "degrees" => format!("deg({given})"),
        "rad" | "radian" | "radians" => format!("deg({given} * 180 / Math.PI)"),
        "g" | "gram" => format!("grams({given})"),
        "kilograms" | "kilogram" | "kilo" => format!("kg({given})"),
        "lb" | "lbs" | "pounds" | "pound" => format!("kg({given} * 0.45359237)"),
        "oz" | "ounces" | "ounce" => format!("grams({given} * 28.349523125)"),
        "percent" => format!("share({given} / 100)"),
        "l" | "litre" | "liter" | "liters" => format!("litres({given})"),
        _ => return format!("There is no unit “{called}”. There are: {}", UNITS.map(|(name, _)| name).join(", ")),
    };
    format!("There is no unit “{called}”. Write {instead}")
}

/// What a model says of itself besides its values.
#[derive(Default)]
pub struct Read {
    pub facts: Vec<Fact>,
    pub slips: Vec<Slip>,
}

/// The `facts` of a module, and what cannot be meant in them or in its values. Empty when the text is no whole script.
pub fn facts(source: &str) -> Read {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::ts()).parse();
    if !parsed.diagnostics.is_empty() {
        return Read::default();
    }
    let mut reader = Reader::new(&parsed.program);
    if let Some(object) = reader.object("defaultParams") {
        for one in &object.properties {
            if let ObjectPropertyKind::ObjectProperty(one) = one
                && let Some(name) = one.key.static_name().and_then(|name| name.as_str().map(str::to_owned))
            {
                reader.steps = 0;
                reader.value(&name, &one.value, source);
            }
        }
    }
    let facts = reader.facts();
    Read { facts, slips: reader.slips }
}
