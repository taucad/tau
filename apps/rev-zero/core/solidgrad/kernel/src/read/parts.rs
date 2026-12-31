//! The solids of a STEP file with their names, units and places.

use super::file::{File, Value};
use super::path::{Axes, Space};
use super::{fail, ReadError, ReadResult};
use crate::scalar::Var;
use crate::solid::Solid;
use crate::surface::Placement;
use crate::vec3::{add, cross, dot, norm, scale, sub, Bounds, P};
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;
use std::sync::Arc;

/// One solid of a file. A part that an assembly uses many times is there for each use.
#[derive(Clone, Debug)]
pub struct Part {
    /// The name of its product, or of the solid itself.
    pub name: String,
    /// The solid near the origin, or why it cannot be read.
    pub solid: Result<Arc<Solid>, ReadError>,
    /// Where it stands, in millimetres.
    pub place: Placement,
}

/// One solid of a file as `list_step` finds it, with its shape still to be read.
#[derive(Clone, Debug)]
pub struct Listed {
    pub name: String,
    /// A STEP file with this solid alone. All uses of a solid share it.
    pub text: Arc<str>,
    /// The number of the solid in it, and of the units that its lengths have.
    pub solid: u64,
    pub units: Option<u64>,
    /// Where it stands, in millimetres.
    pub place: Placement,
}

/// One use of a solid.
struct Use {
    name: String,
    solid: u64,
    units: Option<u64>,
    place: Move,
}

/// A turn, a scale and a shift.
#[derive(Clone, Copy)]
struct Move {
    turn: [P; 3],
    size: f64,
    shift: P,
}

const STAY: Move = Move {
    turn: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
    size: 1.0,
    shift: [0.0; 3],
};

impl Move {
    fn turned(&self, p: &P) -> P {
        [0, 1, 2].map(|i| dot(&self.turn[i], p))
    }
    fn point(&self, p: &P) -> P {
        add(&scale(&self.turned(p), &self.size), &self.shift)
    }
    /// This move, then another.
    fn then(&self, next: &Move) -> Move {
        let columns = [0, 1, 2].map(|k| next.turned(&[0, 1, 2].map(|i| self.turn[i][k])));
        Move {
            turn: [0, 1, 2].map(|i| [0, 1, 2].map(|k| columns[k][i])),
            size: self.size * next.size,
            shift: next.point(&self.shift),
        }
    }
    /// From one set of axes to another.
    fn between(a: &Axes, b: &Axes, size: f64) -> Move {
        let turn = [0, 1, 2]
            .map(|i| [0, 1, 2].map(|k| a.x[k] * b.x[i] + a.y[k] * b.y[i] + a.z[k] * b.z[i]));
        let there = Move {
            turn,
            size,
            shift: [0.0; 3],
        };
        Move {
            shift: sub(&b.at, &there.point(&a.at)),
            ..there
        }
    }
    fn placement(&self) -> Placement {
        let [x, y, z] = &self.turn;
        Placement {
            turn: self.turn.map(|r| r.map(Var::from)),
            mirror: dot(&cross(x, y), z) < 0.0,
            scale: self.size.into(),
            shift: self.shift.map(Var::from),
        }
    }
}

/// How the shapes of a file hang together.
struct Tree<'a> {
    file: &'a File<'a>,
    /// Representations that stand for the same shape, by the first of them.
    same: HashMap<u64, u64>,
    /// What each of those holds: another one and where it goes.
    holds: HashMap<u64, Vec<(u64, Move)>>,
    /// Names of the products that they show.
    names: HashMap<u64, String>,
    out: Vec<Use>,
}

/// Every solid of a STEP file.
///
/// Fails if the text is no STEP file, or if it has no solids. A solid that cannot be read
/// says so itself, and the others are there all the same.
pub fn read_step(text: &str) -> Result<Vec<Part>, ReadError> {
    let file = File::new(text)?;
    let mut built: HashMap<u64, (Result<Arc<Solid>, ReadError>, P)> = HashMap::new();
    let part = |u: Use| {
        let made = built
            .entry(u.solid)
            .or_insert_with(|| match build(&file, u.solid, u.units) {
                Ok((solid, at)) => (Ok(Arc::new(solid)), at),
                Err(e) => (Err(e), [0.0; 3]),
            });
        let (solid, shift) = made.clone();
        Part {
            name: u.name,
            solid,
            place: Move { shift, ..STAY }.then(&u.place).placement(),
        }
    };
    Ok(uses(&file)?.into_iter().map(part).collect())
}

/// Every solid of a STEP file by name and place, without reading its shape.
pub fn list_step(text: &str) -> Result<Vec<Listed>, ReadError> {
    let file = File::new(text)?;
    let mut cut: HashMap<u64, Arc<str>> = HashMap::new();
    let listed = |u: Use| {
        let roots = [Some(u.solid), u.units];
        let text = cut
            .entry(u.solid)
            .or_insert_with(|| file.cut(roots.into_iter().flatten()).into());
        Listed {
            name: u.name,
            text: text.clone(),
            solid: u.solid,
            units: u.units,
            place: u.place.placement(),
        }
    };
    Ok(uses(&file)?.into_iter().map(listed).collect())
}

/// One solid by its number, close to the origin, and where that origin is in the file.
pub fn read_solid(text: &str, solid: u64, units: Option<u64>) -> Result<(Solid, P), ReadError> {
    build(&File::new(text)?, solid, units)
}

fn uses(file: &File) -> ReadResult<Vec<Use>> {
    let mut tree = Tree {
        file,
        same: HashMap::new(),
        holds: HashMap::new(),
        names: HashMap::new(),
        out: vec![],
    };
    tree.connect()?;
    let shows: Vec<u64> = file
        .order
        .iter()
        .copied()
        .filter(|r| tree.is_shape(*r))
        .collect();
    let held: HashSet<u64> = tree.holds.values().flatten().map(|h| h.0).collect();
    let mut roots: Vec<u64> = Vec::new();
    for r in &shows {
        let r = tree.root(*r);
        if !held.contains(&r) && !roots.contains(&r) {
            roots.push(r);
        }
    }
    let mut members: HashMap<u64, Vec<u64>> = HashMap::new();
    for r in shows {
        members.entry(tree.root(r)).or_default().push(r);
    }
    for r in roots {
        tree.visit(r, &STAY, &members, &mut vec![])?;
    }
    if tree.out.is_empty() {
        // Solids that no shape lists.
        for id in &file.order {
            if is_solid(file.kind(*id)) {
                tree.uses(*id, None, "", &STAY)?;
            }
        }
    }
    if tree.out.is_empty() {
        return fail(None, "the file has no solids");
    }
    Ok(tree.out)
}

fn is_solid(kind: &str) -> bool {
    ["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "FACETED_BREP"]
        .iter()
        .any(|k| kind.eq_ignore_ascii_case(k))
}

impl Tree<'_> {
    fn is_shape(&self, id: u64) -> bool {
        let kind = self.file.kind(id).to_ascii_uppercase();
        kind.ends_with("SHAPE_REPRESENTATION") && kind != "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION"
    }

    fn root(&self, mut id: u64) -> u64 {
        while let Some(next) = self.same.get(&id) {
            id = *next;
        }
        id
    }

    fn connect(&mut self) -> ReadResult<()> {
        let file = self.file;
        let of_kind = |names: &[&str]| -> Vec<u64> {
            let is = |id: &u64| names.iter().any(|n| file.kind(*id).eq_ignore_ascii_case(n));
            file.order.iter().copied().filter(is).collect()
        };
        for id in of_kind(&["SHAPE_REPRESENTATION_RELATIONSHIP"]) {
            let e = file.get(id)?;
            let (a, b) = (self.root(e.link(2)?), self.root(e.link(3)?));
            if a != b {
                self.same.insert(b, a);
            }
        }
        // The shape of each product.
        let mut shows: HashMap<u64, u64> = HashMap::new();
        for id in of_kind(&["SHAPE_DEFINITION_REPRESENTATION"]) {
            let e = file.get(id)?;
            let (of, shape) = (file.get(e.link(0)?)?, self.root(e.link(1)?));
            let Some(Value::Ref(product)) = of.values().get(2) else {
                continue;
            };
            if file
                .kind(*product)
                .to_ascii_uppercase()
                .starts_with("PRODUCT_DEFINITION")
            {
                shows.insert(*product, shape);
                if let Some(name) = self.product(*product) {
                    self.names.entry(shape).or_insert(name);
                }
            }
        }
        for id in of_kind(&["CONTEXT_DEPENDENT_SHAPE_REPRESENTATION"]) {
            let e = file.get(id)?;
            let link = file.get(e.link(0)?)?;
            let Ok(ends) = link.part("REPRESENTATION_RELATIONSHIP") else {
                continue;
            };
            let how = link.part("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")?;
            let how = file.get(how[0].link(link.id)?)?;
            if how.name() != "ITEM_DEFINED_TRANSFORMATION" {
                return fail(
                    Some(how.id),
                    "an assembly places a part in a way that cannot be read",
                );
            }
            let shapes = [ends[2].link(link.id)?, ends[3].link(link.id)?];
            let items = [how.link(2)?, how.link(3)?];
            // The use of the part says which of the two is the whole.
            let use_ = file.get(file.get(e.link(1)?)?.link(2)?)?;
            let whole = use_.link(3).ok().and_then(|p| shows.get(&p));
            let part = use_.link(4).ok().and_then(|p| shows.get(&p));
            let [a, b] = shapes.map(|s| self.root(s));
            let turned = whole == Some(&a) && part == Some(&b) && a != b;
            let [from, to] = if turned { [1, 0] } else { [0, 1] };
            let axes = |k: usize| self.space(shapes[k])?.axes(items[k]);
            let place = Move::between(&axes(from)?, &axes(to)?, 1.0);
            let (part, whole) = if turned { (b, a) } else { (a, b) };
            self.holds.entry(whole).or_default().push((part, place));
        }
        Ok(())
    }

    fn product(&self, definition: u64) -> Option<String> {
        let d = self.file.get(definition).ok()?;
        let formation = self.file.get(d.link(2).ok()?).ok()?;
        let product = self.file.get(formation.link(2).ok()?).ok()?;
        let named = [product.text(1), product.text(0)];
        named.into_iter().find(|n| !n.trim().is_empty())
    }

    /// The units in which a representation gives its numbers.
    fn units(&self, shape: u64) -> ReadResult<Option<u64>> {
        Ok(match self.file.get(shape)?.values().get(2) {
            Some(Value::Ref(context)) => Some(*context),
            _ => None,
        })
    }

    fn space(&self, shape: u64) -> ReadResult<Space<'_>> {
        space(self.file, self.units(shape)?)
    }

    fn visit(
        &mut self,
        shape: u64,
        place: &Move,
        members: &HashMap<u64, Vec<u64>>,
        within: &mut Vec<u64>,
    ) -> ReadResult<()> {
        if within.contains(&shape) || within.len() > 100 {
            return fail(Some(shape), "an assembly contains itself");
        }
        within.push(shape);
        let name = self.names.get(&shape).cloned().unwrap_or_default();
        for m in members.get(&shape).into_iter().flatten() {
            let e = self.file.get(*m)?;
            for item in e.links(1)? {
                let kind = self.file.kind(item).to_ascii_uppercase();
                if is_solid(&kind) || kind == "SHELL_BASED_SURFACE_MODEL" {
                    self.uses(item, Some(*m), &name, place)?;
                } else if kind == "MAPPED_ITEM" {
                    let e = self.file.get(item)?;
                    let map = self.file.get(e.link(1)?)?;
                    let (from, source) = (map.link(0)?, map.link(1)?);
                    let a = self.space(source)?.axes(from)?;
                    let (b, size) = self.target(*m, e.link(2)?)?;
                    let there = Move::between(&a, &b, size).then(place);
                    self.visit(self.root(source), &there, members, within)?;
                }
            }
        }
        for (part, there) in self.holds.get(&shape).cloned().unwrap_or_default() {
            self.visit(part, &there.then(place), members, within)?;
        }
        within.pop();
        Ok(())
    }

    /// Where a copy goes, and its scale.
    fn target(&self, shape: u64, id: u64) -> ReadResult<(Axes, f64)> {
        let space = self.space(shape)?;
        let e = self.file.get(id)?;
        if e.name() != "CARTESIAN_TRANSFORMATION_OPERATOR_3D" {
            return Ok((space.axes(id)?, 1.0));
        }
        // Name, name, description, three axes, origin and scale, or fewer names.
        let all = e.values();
        let n = all.len();
        let axis = |i: usize| match all.get(i) {
            Some(Value::Ref(d)) => space.direction(*d).map(Some),
            _ => Ok(None),
        };
        if n < 6 {
            return fail(Some(id), "a copy has no place");
        }
        let x = axis(n - 5)?.unwrap_or([1.0, 0.0, 0.0]);
        let y = axis(n - 4)?.unwrap_or([0.0, 1.0, 0.0]);
        let at = space.point(all[n - 3].link(id)?)?;
        let size = all[n - 2].number(id).unwrap_or(1.0);
        let z = axis(n - 1)?.unwrap_or_else(|| cross(&x, &y));
        let square = [dot(&x, &y), dot(&y, &z), dot(&x, &z)];
        if norm(&square) > 1e-6 || size <= 0.0 {
            return fail(Some(id), "a copy is stretched");
        }
        Ok((Axes { at, x, y, z }, size))
    }

    fn uses(
        &mut self,
        solid: u64,
        shape: Option<u64>,
        product: &str,
        place: &Move,
    ) -> ReadResult<()> {
        let own = self.file.get(solid)?.text(0);
        let mut names = [product.trim(), own.trim()].into_iter();
        self.out.push(Use {
            name: names.find(|n| !n.is_empty()).unwrap_or("part").into(),
            solid,
            units: shape.map(|s| self.units(s)).transpose()?.flatten(),
            place: *place,
        });
        Ok(())
    }
}

fn space<'a>(file: &'a File<'a>, units: Option<u64>) -> ReadResult<Space<'a>> {
    let mut out = Space {
        file,
        length: 1.0,
        angle: 1.0,
        center: [0.0; 3],
        near: 0.0,
    };
    let Some(context) = units else {
        return Ok(out);
    };
    let context = file.get(context)?;
    let Ok(units) = context.part("GLOBAL_UNIT_ASSIGNED_CONTEXT") else {
        return Ok(out);
    };
    for unit in units.first().unwrap_or(&Value::Nothing).links(context.id)? {
        let u = file.get(unit)?;
        if u.has("LENGTH_UNIT") {
            out.length = 1e3 * size_of(file, unit, 0)?;
        } else if u.has("PLANE_ANGLE_UNIT") {
            out.angle = size_of(file, unit, 0)?;
        }
    }
    Ok(out)
}

/// A unit in metres or radians.
fn size_of(file: &File, id: u64, depth: usize) -> ReadResult<f64> {
    let u = file.get(id)?;
    if let Ok(si) = u.part("SI_UNIT") {
        let prefix = si.first().map_or("", Value::word);
        let powers = [
            ("", 0),
            ("KILO", 3),
            ("HECTO", 2),
            ("DECA", 1),
            ("DECI", -1),
            ("CENTI", -2),
            ("MILLI", -3),
            ("MICRO", -6),
            ("NANO", -9),
        ];
        return match powers.iter().find(|p| p.0 == prefix) {
            Some(p) => Ok(10_f64.powi(p.1)),
            None => fail(Some(id), format!("the unit prefix {prefix} is not known")),
        };
    }
    if let (Ok(own), true) = (u.part("CONVERSION_BASED_UNIT"), depth < 8) {
        let measure = file.get(own.get(1).unwrap_or(&Value::Nothing).link(id)?)?;
        // Of several types, the one with the values is not the last.
        let values = measure.records.iter().map(|r| &r.1).find(|v| v.len() == 2);
        let Some([value, unit]) = values.map(|v| &v[..]) else {
            return fail(Some(id), "a unit has no size");
        };
        let size = value.number(id)? * size_of(file, unit.link(id)?, depth + 1)?;
        // Many files round the size of a degree.
        let degree = PI / 180.0;
        return Ok(if (size - degree).abs() < 1e-5 * degree {
            degree
        } else {
            size
        });
    }
    fail(Some(id), "a unit cannot be read")
}

/// A solid and where its origin is in the file.
fn build(file: &File, id: u64, units: Option<u64>) -> ReadResult<(Solid, P)> {
    let e = file.get(id)?;
    let mut space = space(file, units)?;
    let (outer, inner) = match e.name() {
        "SHELL_BASED_SURFACE_MODEL" => (e.links(1)?, vec![]),
        "BREP_WITH_VOIDS" => (vec![e.link(1)?], e.links(2)?),
        _ => (vec![e.link(1)?], vec![]),
    };
    (space.center, space.near) = middle(&space, outer[0])?;
    let mut out: Option<Solid> = None;
    let shells = outer
        .iter()
        .map(|s| (s, false))
        .chain(inner.iter().map(|s| (s, true)));
    for (k, (shell, cavity)) in shells.enumerate() {
        let feature = if k == 0 {
            "step".into()
        } else {
            format!("step{}", k + 1)
        };
        let made = space.shell(*shell)?.solid(&feature, cavity)?;
        match &mut out {
            None => out = Some(made),
            Some(all) => all.append(made),
        }
    }
    match out {
        Some(s) => Ok((s, space.center)),
        None => fail(Some(id), "a solid has no faces"),
    }
}

/// A point close to a shell that is far from the origin, or else the origin. And how close
/// its points can be to each other before they are one.
fn middle(space: &Space, shell: u64) -> ReadResult<(P, f64)> {
    let mut b = Bounds::empty();
    let mut any = false;
    for f in space.file.get(shell)?.links(1).unwrap_or_default() {
        let face = space.file.get(f)?;
        for bound in face.links(1).unwrap_or_default() {
            let ring = space.file.get(space.file.get(bound)?.link(1)?)?;
            for o in ring.links(1).unwrap_or_default() {
                if ring.name() == "POLY_LOOP" {
                    b.include(&space.point(o)?, 0.0);
                    any = true;
                    continue;
                }
                let edge = space.file.get(space.file.get(o)?.link(3)?)?;
                b.include(&space.vertex(edge.link(1)?)?, 0.0);
                any = true;
            }
        }
    }
    let c = b.center();
    if !any {
        return Ok(([0.0; 3], 0.0));
    }
    let far = norm(&c) > b.diagonal();
    Ok((if far { c } else { [0.0; 3] }, 1e-12 * b.diagonal()))
}

impl Solid {
    /// Add the parts of a solid that has none in common with this one.
    fn append(&mut self, mut o: Solid) {
        let (s, v, e) = (self.surfaces.len(), self.vertices.len(), self.edges.len());
        for x in &mut o.vertices {
            x.on.iter_mut().for_each(|i| *i += s);
        }
        for x in &mut o.edges {
            x.on = x.on.map(|i| i + s);
            x.between = x.between.map(|i| i + s);
            x.ends = x.ends.map(|ends| ends.map(|i| i + v));
        }
        for x in &mut o.faces {
            x.surface += s;
            x.loops.iter_mut().flatten().for_each(|c| c.edge += e);
            x.outline = Default::default();
        }
        self.surfaces.append(&mut o.surfaces);
        self.vertices.append(&mut o.vertices);
        self.edges.append(&mut o.edges);
        self.faces.append(&mut o.faces);
        self.bounds = self.bounds.union(&o.bounds);
        self.fit = self.fit.max(o.fit);
        self.near_misses |= o.near_misses;
    }
}
