//! Which module calls of an OpenSCAD model are its parts.
//!
//! The language has no word for a part, but its writers do: they give each its own module. A module that draws something
//! itself is a part, with all it holds, and one that only puts others in their places is an assembly of them. So a pawn
//! with a base is one part, and an army of pawns is sixteen.
//!
//! The model as a whole is never a part of itself. If all of it comes from one, that one is looked into.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use openrscad_ir::Node;
use openrscad_syntax::{Program, Spanned, Stmt};

use crate::inspect;
use crate::matrix::Matrix;
use crate::parts::through;

type Span = (u32, u32);

/// Whether the language has it. A call to any other module is to one that somebody wrote.
fn is_built_in(name: &str) -> bool {
    matches!(
        name,
        "assert" | "children" | "circle" | "color" | "cube" | "cylinder" | "difference" | "echo" | "group" | "hull"
            | "import" | "intersection" | "intersection_for" | "linear_extrude" | "minkowski" | "mirror" | "multmatrix"
            | "offset" | "polygon" | "polyhedron" | "projection" | "render" | "resize" | "rotate" | "rotate_extrude"
            | "scale" | "sphere" | "square" | "surface" | "text" | "translate" | "union"
    )
}

/// What is written in the model's own file.
pub(crate) struct Modules {
    /// Every statement that makes something, by where it is, with the name of the module if somebody wrote that. The
    /// evaluator gives the statements of an included library a place in *its* file, which is not in here.
    statements: HashMap<Span, Option<String>>,
    /// Where each module of this file is written, by its name. A library's are not here.
    bodies: HashMap<String, Span>,
}

fn span(statement: &Spanned<Stmt>) -> Span {
    (statement.span.start as u32, statement.span.end as u32)
}

impl Modules {
    pub fn of(program: &Program) -> Self {
        let mut modules = Self { statements: HashMap::new(), bodies: HashMap::new() };
        modules.read(program);
        let Self { statements, bodies } = &mut modules;
        for name in statements.values_mut() {
            // A model may have its own `cube`.
            name.take_if(|name| is_built_in(name) && !bodies.contains_key(name));
        }
        modules
    }

    fn read(&mut self, statements: &[Spanned<Stmt>]) {
        for statement in statements {
            match &statement.node {
                Stmt::ModuleCall { name, children, .. } => {
                    self.statements.insert(span(statement), Some(name.clone()));
                    self.read(children);
                }
                Stmt::ModuleDef { name, body, .. } => {
                    self.bodies.insert(name.clone(), span(statement));
                    self.read(body);
                }
                Stmt::For { body, .. } | Stmt::Let { body, .. } | Stmt::Block(body) => self.read(body),
                Stmt::If { then, els, .. } => {
                    self.read(then);
                    self.read(els);
                }
                Stmt::Assign { .. } | Stmt::FunctionDef { .. } | Stmt::Include { .. } | Stmt::Use { .. } => {}
            }
        }
    }

    /// Whether a module makes any of `node` by itself, apart from what other modules make and what it was given to
    /// place. `body` is where it is written, or `None` for a library's, whose own statements have no place.
    fn draws(&self, body: Option<Span>, node: &Node) -> bool {
        match node {
            Node::Empty => false,
            Node::Provenance { frame, child } => {
                let site = (frame.call_site.start, frame.call_site.end);
                let is_its_own = match self.statements.get(&site) {
                    Some(Some(_)) => false,
                    Some(None) => body.is_some_and(|body| body.0 <= site.0 && site.1 <= body.1),
                    None => true,
                };
                is_its_own && self.draws(body, child)
            }
            _ => through(node, &Matrix::IDENTITY).is_none_or(|(_, inside)| inside.iter().any(|node| self.draws(body, node))),
        }
    }

    /// The name of the part that each piece of the model belongs to, in the order of [`split`](crate::parts::split).
    /// `None` for what no part draws, and for everything if there are not at least two.
    pub fn names(&self, root: &Node) -> Vec<Option<Arc<str>>> {
        let mut opened: HashSet<Span> = HashSet::new();
        loop {
            let mut finder = Finder { modules: self, opened: &opened, parts: Vec::new(), pieces: Vec::new() };
            finder.walk(root, &Matrix::IDENTITY, Owner::Nobody, &[]);
            let Finder { parts, pieces, .. } = finder;
            let sites: Vec<Span> = parts.iter().map(|(site, _)| *site).collect();
            match sites.as_slice() {
                [] => return vec![None; pieces.len()],
                [only] if opened.insert(*only) => continue,
                [_] => return vec![None; pieces.len()],
                _ => {}
            }
            let names = called(parts.into_iter().map(|(_, path)| path).collect());
            return pieces.into_iter().map(|part| part.and_then(|part| names.get(part).cloned())).collect();
        }
    }
}

/// Who draws what is looked at.
#[derive(Clone, Copy, PartialEq)]
enum Owner {
    Nobody,
    Part(usize),
    /// OpenSCAD's `%`, which is shown and never made.
    Scenery,
}

struct Finder<'a, 'b> {
    modules: &'a Modules,
    /// Calls that are looked into whatever they draw.
    opened: &'b HashSet<Span>,
    /// Where each was called, and the names of the modules it is in, with its own last.
    parts: Vec<(Span, Vec<&'a str>)>,
    pieces: Vec<Option<usize>>,
}

impl<'a> Finder<'a, '_> {
    fn walk(&mut self, node: &Node, at: &Matrix, owner: Owner, path: &[&'a str]) {
        if let Node::Provenance { frame, child } = node {
            let site = (frame.call_site.start, frame.call_site.end);
            let modules = self.modules;
            let call = modules.statements.get(&site).and_then(Option::as_ref).filter(|_| owner == Owner::Nobody);
            let Some(name) = call else { return self.walk(child, at, owner, path) };
            let mut path = path.to_vec();
            path.push(name);
            let is_part = !self.opened.contains(&site) && modules.draws(modules.bodies.get(name).copied(), child);
            if is_part {
                self.parts.push((site, path));
                return self.walk(child, at, Owner::Part(self.parts.len() - 1), &[]);
            }
            let before = self.parts.len();
            self.walk(child, at, Owner::Nobody, &path);
            // A module around one shape of a library says better what that is: a `peg` made of a `cyl`.
            if modules.bodies.contains_key(name)
                && let [(_, path)] = &mut self.parts[before..]
                && path.last().is_some_and(|name| !modules.bodies.contains_key(*name))
            {
                path.pop();
            }
            return;
        }
        let owner = if let Node::Background(_) = node { Owner::Scenery } else { owner };
        match through(node, at) {
            Some((at, inside)) => inside.iter().for_each(|node| self.walk(node, &at, owner, path)),
            None => self.pieces.push(if let Owner::Part(part) = owner { Some(part) } else { None }),
        }
    }
}

/// Names such as `/Model/army/pawn_3`, without the modules that all of them are in.
fn called(mut paths: Vec<Vec<&str>>) -> Vec<Arc<str>> {
    while let Some(first) = paths.first().and_then(|path| path.first()).copied()
        && paths.iter().all(|path| path.len() > 1 && path[0] == first)
    {
        paths.iter_mut().for_each(|path| { path.remove(0); });
    }
    let mut names: Vec<String> = paths.iter().map(|path| format!("/Model/{}", path.join("/"))).collect();
    inspect::number_repeats(names.iter_mut(), "_");
    names.into_iter().map(Arc::from).collect()
}
