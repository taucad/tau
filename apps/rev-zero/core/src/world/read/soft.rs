//! Reads the parts that bend, squeeze or stretch, and gives each the grid its form needs.

use openrscad_geom::Kernel as _;

use super::*;
use crate::solids::{self, Solids};
use crate::world::Held;

/// How much of a grid is kept in memory. It serves one reading.
const BUDGET: usize = 64 << 20;
/// How far apart two things are that still touch, in metres: a part that is clamped has this much play as it is drawn.
const TOUCHES: f64 = 2e-4;
/// Pascals. What is softer and can keep a set takes dents, and what is harder bends.
const TAKES_DENTS: f64 = 1e8;
/// Seconds to a step. A soft part costs far more to step than rigid ones, and gives way slowly, so its steps are longer.
/// Wires and crumpling need shorter ones than the rest.
const SOFT_STEP: f64 = 2e-3;
const FINE_STEP: f64 = 1e-3;
/// How far behind the place where a body lets go of a wire it holds it a second time, as a share of a piece.
const BEHIND: f64 = 0.05;
/// The most cells of a solid that bends as a whole.
const CELLS: u32 = 48;

impl Reader<'_> {
    /// The soft part that a prim is or is in, unless a body in between owns it.
    pub(super) fn soft(&self, path: &Path) -> Option<Path> {
        let nearest = path.ancestors().find(|path| self.softs.contains_key(path) || self.named.contains_key(path))?;
        self.softs.contains_key(&nearest).then_some(nearest)
    }

    /// A joint that names a soft part. The only one there is holds it by a body.
    pub(super) fn hold(
        &mut self,
        joint: &Prim,
        kind: WrittenKind,
        first: Option<Path>,
        second: Option<Path>,
        found: &mut BTreeSet<Path>,
    ) {
        let (Some(first), Some(second)) = (first, second) else {
            self.warn(joint.path(), "a soft part is held by a body, and this joint names only one of the two");
            return;
        };
        let (soft, body) = if self.softs.contains_key(&second) { (second, first) } else { (first, second) };
        if self.softs.contains_key(&body) || kind != WrittenKind::Holds {
            self.warn(joint.path(), format!("a soft part can only be held by a body, with a {}", names::HOLDS));
            return;
        }
        if !body.ancestors().any(|path| found.contains(&path)) {
            found.insert(body.clone());
        }
        self.softs.entry(soft).or_default().push(body);
    }

    pub(super) fn soften(&mut self, parts: &[TrialPart]) -> Result<(), EngineError> {
        let solids = Solids::new(BUDGET);
        let mut pieces: BTreeMap<Path, Vec<usize>> = BTreeMap::new();
        for (index, part) in parts.iter().enumerate() {
            if let Some(soft) = self.soft(&Path::new(&part.name).map_err(failed)?) {
                pieces.entry(soft).or_default().push(index);
            }
        }
        for (path, pieces) in pieces {
            let owner = self.stage.prim(path.clone()).map_err(failed)?;
            match self.softened(&owner, parts, pieces, &solids)? {
                Ok(made) => self.world.softs.push(made),
                Err(problem) => self.warn(path, problem),
            }
        }
        if !self.step_is_stated && !self.world.softs.is_empty() {
            let needs_fine = |soft: &Soft| matches!(soft.form, SoftForm::Wire { .. }) || (soft.folds() && !soft.is_limp());
            self.world.step = if self.world.softs.iter().any(needs_fine) { FINE_STEP } else { SOFT_STEP };
        }
        Ok(())
    }

    /// One soft part, or why it cannot be one.
    fn softened(
        &mut self,
        owner: &Prim,
        parts: &[TrialPart],
        pieces: Vec<usize>,
        solids: &Solids,
    ) -> Result<Result<Soft, String>, EngineError> {
        let part = &parts[pieces[0]];
        let material = self.material(&self.stage.prim(Path::new(&part.name).map_err(failed)?).map_err(failed)?)?;
        if material.young.is_none() {
            return Ok(Err(format!("nothing says how stiff it is: give its material {}", names::YOUNG)));
        }
        let Some(joined) = joined(parts, &pieces) else {
            return Ok(Err("its pieces cannot be joined into one".to_owned()));
        };
        let Some((shape, solid)) = Surfaces::default().shape(joined.as_ref().unwrap_or(part), &Pose::HERE, material.clone()) else {
            return Ok(Err("it is too thin to weigh anything or to be touched".to_owned()));
        };
        let Form::Mesh(surface) = &shape.form else { return Ok(Err("it has no shape".to_owned())) };
        let points: Vec<Vector> = surface.points.iter().map(|point| times(*point, 1.0 / MILLIMETRE)).collect();
        let shape = solids::Shape { points, triangles: surface.triangles.clone() };
        // The size of the part is in the points already.
        let place = Pose::of(&part.place).0;
        let stated = pulls::numbers(owner, names::THICKNESSES)?.first().copied().filter(|t| *t > 0.0);
        let stated = stated.map(|thickness| thickness * self.units.metre);
        let form = pulls::word(owner, names::SOFT_FORM)?.unwrap_or_else(|| "solid".to_owned());
        let metres = |points: &[Vector]| -> Vec<Vector> { points.iter().map(|point| times(*point, MILLIMETRE)).collect() };
        let (low, high) = bounds(&shape.points);
        let size = less(high, low);
        let key = pieces[0] as u64;
        let (points, form) = match form.as_str() {
            "sheet" => {
                // Regular triangles of 3 mm or more: wider ones cut the round corners of a small case. A cloth needs more of
                // them to hang over an edge as far as it should.
                let thick = stated.unwrap_or(MILLIMETRE);
                let points = if material.is_limp(thick) { 1_500.0 } else { 800.0 };
                let spacing = (solid.kilograms / MILLIMETRE.powi(2) / thick / points).sqrt();
                match solids.sheet(key, &shape, spacing.max(3.0)) {
                    Ok(sheet) => {
                        let found = sheet.thickness * MILLIMETRE;
                        if stated.is_some_and(|stated| (stated / found - 1.0).abs() > 0.2) {
                            self.warn(owner.path(), format!("it says that it is not {:.2} mm thick, which its shape is", sheet.thickness));
                        }
                        let thickness = stated.unwrap_or(found);
                        (metres(&sheet.points), SoftForm::Sheet { triangles: sheet.triangles.clone(), thickness })
                    }
                    Err(problem) => return Ok(Err(problem.to_string())),
                }
            }
            "wire" => {
                let long = size.into_iter().fold(0.0, f64::max);
                match solids.wire(key, &shape, (long / 40.0).max(2.0 * stated.map_or(0.0, |t| t / MILLIMETRE))) {
                    Ok(wire) => {
                        let radius = stated.map_or(wire.radius * MILLIMETRE, |thickness| thickness / 2.0);
                        (metres(&wire.points), SoftForm::Wire { radius })
                    }
                    Err(problem) => return Ok(Err(problem.to_string())),
                }
            }
            "solid" => {
                let thin = size.into_iter().fold(f64::INFINITY, f64::min);
                let long = size.into_iter().fold(0.0, f64::max);
                let takes_dents = material.yields.is_some() && material.young.is_some_and(|young| young < TAKES_DENTS);
                let spacing = if takes_dents { (thin / 5.0).max(long / 25.0) } else { (thin / 2.0).max(long / 20.0) };
                match solids.solid(key, &shape, spacing) {
                    Ok(solid) => {
                        let cells = (!takes_dents).then(|| cells(size, thin));
                        (metres(&solid.points), SoftForm::Solid { tetrahedra: solid.tetrahedra.clone(), cells })
                    }
                    Err(problem) => return Ok(Err(problem.to_string())),
                }
            }
            other => return Ok(Err(format!("“{other}” is no form of a soft part; it is a solid, a sheet or a wire"))),
        };
        let mut soft = Soft {
            name: owner.path().to_string(),
            parts: pieces,
            place,
            points,
            form,
            mass: solid.kilograms * material.density,
            material,
            held: Vec::new(),
        };
        let holders: Vec<usize> =
            self.softs.get(owner.path()).into_iter().flatten().filter_map(|body| self.owner(body)).collect();
        if matches!(soft.form, SoftForm::Wire { .. }) {
            holders.iter().for_each(|body| self.clamp(&mut soft, *body));
        }
        for body in holders {
            let points = self.touched(&soft, body);
            if points.is_empty() {
                let name = self.world.bodies[body].name.clone();
                self.warn(&soft.name, format!("nothing of it is in {name} or touches it, so that does not hold it"));
            } else {
                soft.held.push(Held { body, points });
            }
        }
        Ok(Ok(soft))
    }

    /// The points of a soft part that are in a body or touch it.
    fn touched(&self, soft: &Soft, body: usize) -> Vec<u32> {
        let nodes = soft.nodes();
        let held = nodes.iter().enumerate().filter(|(_, point)| self.holds(soft, body, **point));
        held.map(|(index, _)| index as u32).collect()
    }

    /// Whether a point of a soft part, in its own coordinates, is in a body or touches it.
    fn holds(&self, soft: &Soft, body: usize, point: Vector) -> bool {
        let body = &self.world.bodies[body];
        let near = TOUCHES
            + match soft.form {
                SoftForm::Solid { .. } => 0.0,
                SoftForm::Sheet { thickness, .. } => thickness / 2.0,
                SoftForm::Wire { radius } => radius,
            };
        let point = body.place.inverse().apply(soft.place.apply(point));
        body.shapes.iter().any(|shape| within(&shape.form, shape.place.inverse().apply(point), near))
    }

    /// Gives a wire a point right where a body lets go of it, and one close behind. MuJoCo spreads the bend at a point over
    /// half of the pieces on both sides of it, and the piece inside the body does not bend.
    fn clamp(&self, soft: &mut Soft, body: usize) {
        let points = std::mem::take(&mut soft.points);
        let is_held: Vec<bool> = points.iter().map(|point| self.holds(soft, body, *point)).collect();
        // From a point that is held to a free one: where it lets go, and whether each of the two is far enough from
        // there to stay.
        let leaves = |held: Vector, free: Vector| {
            let along = |share: f64| add(held, times(less(free, held), share));
            let (mut inside, mut outside) = (0.0, 1.0);
            for _ in 0..30 {
                let middle = (inside + outside) / 2.0;
                if self.holds(soft, body, along(middle)) { inside = middle } else { outside = middle }
            }
            ([along(inside - BEHIND), along(inside)], inside > BEHIND, inside < 0.5)
        };
        let mut made = Vec::with_capacity(points.len() + 4);
        let mut is_dropped = vec![false; points.len()];
        let mut between = vec![Vec::new(); points.len()];
        for index in 1..points.len() {
            let (one, other) = (index - 1, index);
            // A short free piece would need short steps, so it becomes one with the next. The last point has none.
            let is_inner = |point: usize| point > 0 && point + 1 < points.len();
            match (is_held[one], is_held[other]) {
                (true, false) => {
                    let (at, stays_held, stays) = leaves(points[one], points[other]);
                    is_dropped[one] |= !stays_held;
                    between[index] = at.to_vec();
                    is_dropped[other] |= !stays && is_inner(other);
                }
                (false, true) => {
                    let ([behind, edge], stays_held, stays) = leaves(points[other], points[one]);
                    is_dropped[other] |= !stays_held;
                    between[index] = vec![edge, behind];
                    is_dropped[one] |= !stays && is_inner(one);
                }
                _ => {}
            }
        }
        for (index, point) in points.into_iter().enumerate() {
            made.append(&mut between[index]);
            if !is_dropped[index] {
                made.push(point);
            }
        }
        soft.points = made;
    }
}

/// Several pieces as one part in the place of the first. `Some(None)` when there is only one.
fn joined(parts: &[TrialPart], pieces: &[usize]) -> Option<Option<TrialPart>> {
    let [first, _, ..] = pieces else { return Some(None) };
    let first = &parts[*first];
    let back = first.place.inverse()?;
    let meshes = pieces.iter().map(|piece| {
        let part = &parts[*piece];
        let to = back.then_inside(&part.place);
        let is_mirrored = to.determinant() < 0.0;
        let turned = |[a, b, c]: &[u32; 3]| if is_mirrored { [*a, *c, *b] } else { [*a, *b, *c] };
        let mut mesh = Mesh::new();
        mesh.verts = part.mesh.verts.iter().map(|point| to.apply(*point)).collect();
        mesh.tris = part.mesh.tris.iter().map(turned).collect();
        mesh
    });
    let mesh = openrscad_geom::RustManifoldKernel::new().union(meshes.collect()).ok()?;
    Some(Some(TrialPart { name: Arc::clone(&first.name), mesh: Arc::new(mesh), place: first.place }))
}

/// How to divide a box so that each cell is about twice as long as the box is thin.
fn cells(size: Vector, thin: f64) -> [u32; 3] {
    let mut cell = 2.0 * thin;
    loop {
        let cells = size.map(|length| (length / cell).round().clamp(1.0, 1e3) as u32);
        if cells.iter().product::<u32>() <= CELLS {
            return cells;
        }
        cell *= 1.1;
    }
}

impl Soft {
    /// The points that can be held: those of its grid, or of the coarse one where it bends through that.
    fn nodes(&self) -> Vec<Vector> {
        let SoftForm::Solid { cells: Some(cells), .. } = self.form else { return self.points.clone() };
        let (low, high) = bounds(&self.points);
        // One at each corner, and one half-way.
        let steps = cells.map(|count| 2 * count);
        let mut nodes = Vec::new();
        for i in 0..=steps[0] {
            for j in 0..=steps[1] {
                for k in 0..=steps[2] {
                    let at = [i, j, k];
                    let place = |axis: usize| f64::from(at[axis]) / f64::from(steps[axis]);
                    nodes.push(std::array::from_fn(|axis| low[axis] + (high[axis] - low[axis]) * place(axis)));
                }
            }
        }
        nodes
    }
}

/// Whether a point is in a shape, or no further from it than `near`.
fn within(form: &Form, point: Vector, near: f64) -> bool {
    match form {
        Form::Box(half) => {
            let out: Vector = std::array::from_fn(|i| (point[i].abs() - half[i]).max(0.0));
            length(out) <= near
        }
        // Not quite the distance, unless it is a ball.
        Form::Ellipsoid(radii) => length(std::array::from_fn(|i| point[i] / (radii[i] + near))) <= 1.0,
        Form::Cylinder(radius, half) => {
            let out = [(point[0].hypot(point[1]) - radius).max(0.0), (point[2].abs() - half).max(0.0)];
            out[0].hypot(out[1]) <= near
        }
        Form::Capsule(radius, half) => {
            let along = point[2].clamp(-half, *half);
            length([point[0], point[1], point[2] - along]) <= radius + near
        }
        Form::Plane => point[2] <= near,
        Form::Mesh(surface) => in_surface(surface, point, near),
    }
}

fn in_surface(surface: &Surface, point: Vector, near: f64) -> bool {
    let (low, high) = bounds(&surface.points);
    if (0..3).any(|i| point[i] < low[i] - near || point[i] > high[i] + near) {
        return false;
    }
    // How much of all that can be seen from the point the surface takes up. It is all of it from inside.
    let mut seen = 0.0;
    for triangle in &surface.triangles {
        let [a, b, c] = triangle.map(|i| less(surface.points[i as usize], point));
        if length(nearest([a, b, c])) <= near {
            return true;
        }
        let [x, y, z] = [length(a), length(b), length(c)];
        let round = dot(a, cross(b, c));
        seen += 2.0 * round.atan2(x * y * z + dot(a, b) * z + dot(b, c) * x + dot(c, a) * y);
    }
    seen.abs() > std::f64::consts::TAU
}

/// The point of a triangle that is nearest to the origin.
fn nearest([a, b, c]: [Vector; 3]) -> Vector {
    let on_edge = |from: Vector, to: Vector| {
        let way = less(to, from);
        let share = (-dot(from, way) / dot(way, way).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
        add(from, times(way, share))
    };
    let normal = cross(less(b, a), less(c, a));
    if let Some(normal) = unit(normal) {
        let foot = times(normal, dot(normal, a));
        let is_inside = |from: Vector, to: Vector| dot(cross(less(to, from), less(foot, from)), normal) >= 0.0;
        if is_inside(a, b) && is_inside(b, c) && is_inside(c, a) {
            return foot;
        }
    }
    let edges = [on_edge(a, b), on_edge(b, c), on_edge(c, a)];
    edges.into_iter().min_by(|a, b| length(*a).total_cmp(&length(*b))).unwrap_or(a)
}
