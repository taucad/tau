//! Writes a model or an assembly for other programs.
//!
//! USDZ keeps what the author wrote: structure, names, materials in any language, physics and
//! attributes all pass through composition untouched. So does what the datasheet of a part from the warehouse says: a file has
//! the labels of its choices beside its values, and no variant is left to choose. What is added is geometry, under each prim
//! that stood for a model and beside each tendon, and for a rigid body the boxes it rests on and its mass. Every shape is
//! stored once however often it is placed.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Cursor;
use std::sync::Arc;

use openrscad_geom::{Kernel as _, Mesh};
use openusd::gf::{Mat4d, Quatd, Quatf, Vec2f, Vec3d, Vec3f, quatd, vec2f, vec3f};
use openusd::sdf::{self, ChildrenKey, Data, LayerOffset, ListOp, Path, Reference, SpecType, Specifier};
use openusd::tf::Token;
use openusd::usd::{PrimPredicate, Stage};
use openusd::usdc::CrateWriter;
use openusd::usdz::ArchiveWriter;
use openusd::vt::{Dictionary, Value};
use openusd_schemas::geom::XformCache;

use super::mapper::{self, PARAMETERS, SOURCE};
use super::{Checked, Scripts, Space, failed, joints, jumpers, look, open_checked, shown, source_of, stuff, tendons, used};
use crate::engine::{EngineError, ExportFormat};
use crate::bulk::Bulk;
use crate::contact::{self, Contacts, Together};
use crate::inspect::{self, Claimed, Depth, MAXIMUM_TRIANGLES, Measured, Place, Point, Surface};
use crate::kernel::{Input, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces, no_flat_pattern};
use crate::listing::{Look, Piece};
use crate::matrix::Matrix;
use crate::memo::Memo;
use crate::mesh::PartMesh;
use crate::parts::DisplayMode;
use crate::reads::{Digest, Files, Planner, Recorder};
use crate::solids::Solids;
use crate::source::ParameterOverride;
use crate::store::{Kind, Store};
use crate::warehouse::datasheet::{Used, used_at};
use crate::warehouse::json;
use crate::world::{PIECES_BUDGET, Pose, Told, Unread, World, fit, floor, join, mjcf_file, names};

/// The assembly written around a model that is not one.
const WRAPPER: &str = "#export.usda";
/// Holds each shape once, below the default prim so that whoever refers to the file gets them.
const SHAPES: &str = "GeneratedShapes";
const LOOKS: &str = "GeneratedLooks";
const COLLIDER: &str = "Collider_";
/// What a shape without a colour looks like, as the viewer has it in daylight (`Palette.light.part`). Apple's
/// viewer paints a shape without a material bright pink.
const UNPAINTED: [f32; 4] = [0.83, 0.85, 0.85, 1.0];
/// The box that holds nothing yet.
const NOWHERE: (Point, Point) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);

/// The project with one more file.
struct With {
    files: Arc<dyn Files>,
    text: Arc<[u8]>,
}

impl Files for With {
    fn read(&self, path: &str) -> Option<Arc<[u8]>> {
        if path == WRAPPER { Some(Arc::clone(&self.text)) } else { self.files.read(path) }
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        // Used for one export and never compared.
        if path == WRAPPER { Some([0; 32]) } else { self.files.digest(path) }
    }
}

/// An assembly of one part: the model in `path`, with the values set by hand.
fn wrapper(path: &str, overrides: &[ParameterOverride]) -> String {
    let values: String = overrides
        .iter()
        .filter_map(|entry| mapper::declaration(&entry.name, &entry.literal))
        .map(|line| format!("        {line}\n"))
        .collect();
    format!(
        "#usda 1.0\n(\n    defaultPrim = \"Model\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\n\
         def Xform \"Model\" (\n    kind = \"component\"\n)\n{{\n    def Xform \"Part\" (\n        \
         prepend payload = @/{path}@\n    )\n    {{\n{values}    }}\n}}\n"
    )
}

/// Everything about one export that its steps share.
struct Writer<'a> {
    data: Data,
    root: Path,
    planner: &'a Planner,
    files: Recorder,
    stop: &'a Stop,
    spaces: Spaces,
    /// The regions of each shape, by the prim that holds it.
    shapes: HashSet<Path>,
    looks: BTreeMap<[u8; 4], Path>,
    built: HashMap<ShapeKey, Arc<Vec<Region>>>,
    /// Where each prim is, as the exported pose has it.
    places: HashMap<Path, Mat4d>,
    /// The prims whose material has a picture, which needs to know where on the surface it goes.
    pictured: HashSet<Path>,
    /// The colour each prim has from its author, from a material or without one.
    colors: HashMap<Path, [f32; 4]>,
    /// What a cube of the unit of length weighs, for each prim that stands for a model and says what it is made of.
    densities: HashMap<Path, f64>,
    bodies: BTreeMap<Path, Body>,
}

/// What a rigid body is made of, in its own coordinates.
struct Body {
    /// `None` once something in it has no density.
    mass: Option<f64>,
    low: Point,
    high: Point,
}

/// A tendon, a rope, a spring or a jumper as it is drawn. USD has only its path, which other programs show nothing of.
struct Cord {
    tendon: Path,
    /// What the shape goes into, beside the tendon.
    owner: Path,
    /// Where it goes in there, from millimetres.
    place: Matrix,
    shape: tendons::Cord,
    color: Option<[f32; 4]>,
}

/// Every tendon and every jumper of the stage that is shown. What is wrong with the others is said where the model is.
fn cords(stage: &Stage, files: &Recorder, spaces: &Spaces, stop: &Stop) -> Result<Vec<Cord>, EngineError> {
    let mut places = XformCache::default();
    let mut found = Vec::new();
    // A circuit that cannot be read has no jumpers to show, and the model says why.
    let to_ours = spaces.all.inverse().unwrap_or(Matrix::IDENTITY);
    let mut jumpers: HashMap<Path, tendons::Cord> =
        jumpers::shapes(stage, &to_ours)?.unwrap_or_default().into_iter().map(|(prim, cord)| (prim.path().clone(), cord)).collect();
    let all = PrimPredicate::DEFAULT.with_instance_proxies(true);
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(all).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let jumper = jumpers.remove(prim.path());
        if jumper.is_none() && (!tendons::is_one(&prim)? || !shown(&prim)?) {
            continue;
        }
        stop.check()?;
        // Seen from its item, so that a coil or a cord keeps its shape to the corner wherever the item is put.
        let from_ours = match spaces.item(prim.path()).filter(|_| jumper.is_none()) {
            Some(item) => {
                let top = stage.prim(item.prim.clone()).map_err(failed)?;
                super::matrix(places.local_to_world_transform(&top).map_err(failed)?).then_inside(&item.from_ours)
            }
            None => spaces.all,
        };
        let Some(to_ours) = from_ours.inverse() else { continue };
        let millimetres = spaces.from_ours(prim.path()).determinant().abs().cbrt().recip();
        let shape = match jumper {
            Some(jumper) => jumper,
            None => {
                let Ok(shape) = tendons::read(stage, &prim, &to_ours, millimetres, &mut places, &|_| None)?.map(|drawn| tendons::shaped(&drawn)) else { continue };
                shape
            }
        };
        let mut owner = prim.path().parent();
        // Nothing can be put into an instance, so what is in one gets its shape beside the instance, unless an earlier
        // export gave it one. Anywhere else the new shape takes the place of the old one.
        if prim.is_instance_proxy().map_err(failed)?
            && let (Some(holder), Some(name)) = (&owner, prim.path().name())
            && let Ok(known) = holder.append_path(format!("{}{name}", tendons::DRAWN).as_str())
            && stage.prim(known).map_err(failed)?.is_valid().map_err(failed)?
        {
            continue;
        }
        while let Some(path) = &owner {
            let holder = stage.prim(path.clone()).map_err(failed)?;
            if !holder.is_instance().map_err(failed)? && !holder.is_instance_proxy().map_err(failed)? {
                let world = super::matrix(places.local_to_world_transform(&holder).map_err(failed)?);
                // A holder that is scaled to nothing shows nothing.
                if let Some(back) = world.inverse() {
                    let color = look::of(&prim, files).map_err(failed)?.color;
                    let place = back.then_inside(&from_ours);
                    found.push(Cord { tendon: prim.path().clone(), owner: path.clone(), place, shape, color });
                }
                break;
            }
            owner = path.parent();
        }
    }
    Ok(found)
}

/// Any model of the project as one USDZ file.
pub(crate) fn package(
    planner: &Planner,
    files: &Arc<dyn Files>,
    entry: &str,
    overrides: &[ParameterOverride],
    stop: &Stop,
) -> Result<Vec<u8>, EngineError> {
    let (files, entry) = if mapper::is_layer(entry) {
        (Arc::clone(files), entry)
    } else {
        let text = wrapper(entry, overrides).into_bytes().into();
        (Arc::new(With { files: Arc::clone(files), text }) as Arc<dyn Files>, WRAPPER)
    };
    let files = Recorder::new(&files);
    let is_assembly = mapper::is_layer(entry) && entry != WRAPPER;
    let overrides = if is_assembly { overrides } else { &[] };
    let scripts = Scripts::until(stop);
    let Checked { stage, mut used, .. } = open_checked(entry, &files, &planner.kernels, overrides, &scripts)?;
    scripts.all_hold()?;
    used::models(&stage, &mut used, &Input { path: entry, files: &files, overrides, planner }, stop)?;
    // Others cannot see that something is missing.
    if let Some((one, fault)) = used.iter().find_map(|one| Some((one, one.faults.first()?))) {
        return Err(EngineError::Geometry { reason: format!("{}: {}", one.name, fault.told) });
    }
    if is_assembly {
        joints::complete(&stage)?;
        joints::pose(&stage)?;
    }
    let given = given(planner, &files, &stage, &used)?;
    write(planner, files, &stage, Spaces { given, ..Spaces::one(Space::of(&stage)?.from_ours) }, stop)
}

/// Every use of a part of the warehouse in an assembly, as the assistant reads it.
pub(crate) fn uses(planner: &Planner, files: &Arc<dyn Files>, entry: &str, overrides: &[ParameterOverride]) -> Result<String, EngineError> {
    if !mapper::is_layer(entry) {
        return Ok("[]".to_owned());
    }
    let files = Recorder::new(files);
    let Checked { stage, mut used, .. } = open_checked(entry, &files, &planner.kernels, overrides, &Scripts::default())?;
    used::models(&stage, &mut used, &Input { path: entry, files: &files, overrides, planner }, &Stop::default())?;
    let prims = used.into_iter().map(|one| Ok((stage.prim(one.name.as_str()).map_err(failed)?, one)));
    Ok(json::uses(&prims.collect::<Result<Vec<_>, EngineError>>()?).to_string())
}

/// A model of a part from the warehouse as it is built here.
#[derive(Clone)]
pub(super) struct Given {
    file: String,
    values: Vec<ParameterOverride>,
}

/// What each model of a part from the warehouse is built with, by its prim: the file that this device reads, and the checked
/// values in the model's own units, as in the build ([`mapper::given`]). The stage has the values of the datasheet.
pub(super) fn given(
    planner: &Planner,
    files: &Recorder,
    stage: &Stage,
    used: &[Arc<Used>],
) -> Result<HashMap<Path, Given>, EngineError> {
    let mut found = HashMap::new();
    if used.is_empty() {
        return Ok(found);
    }
    let all = PrimPredicate::DEFAULT.with_instance_proxies(true);
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(all).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let (Some(one), Some(source)) = (used_at(used, prim.path().as_str()), source_of(&prim.attribute(SOURCE))) else { continue };
        let Ok(source) = used::model(&prim, source, one, &planner.kernels)? else { continue };
        let (Some(kernel), Some(bytes)) = (planner.kernels.reading(&source), files.read(&source)) else { continue };
        let Ok(text) = std::str::from_utf8(&bytes) else { continue };
        let (values, _) = mapper::given(&kernel.parameters(text), one, &used::own_values(&prim, one)?);
        found.insert(prim.path().clone(), Given { file: source, values });
    }
    Ok(found)
}

/// A model and how it was moved from where its file has it.
pub(crate) struct Stood<'a> {
    /// What people call it.
    pub name: &'a str,
    pub file: &'a str,
    pub values: &'a [ParameterOverride],
    pub moved: Matrix,
}

/// Models as one file for MuJoCo, on one floor, with their hollow parts hollow. What is left out is said at the top of it.
pub(crate) fn simulated(planner: &Planner, files: &Arc<dyn Files>, items: &[Stood<'_>], stop: &Stop) -> Result<Vec<u8>, EngineError> {
    let (mut world, mut problems) = (World::default(), Vec::new());
    // Several of the same share their shapes.
    let mut known: Vec<(&Stood<'_>, World)> = Vec::new();
    let mut needs_floor = false;
    for (index, item) in items.iter().enumerate() {
        stop.check()?;
        let wrong = |reason: String| EngineError::Geometry { reason: if items.len() > 1 { format!("“{}”: {reason}", item.name) } else { reason } };
        if !item.moved.is_move() {
            return Err(wrong("it is shown larger, smaller or mirrored, and such a thing cannot be shared for MuJoCo".to_owned()));
        }
        let prefix = if index == 0 { String::new() } else { format!("/Item{}", index + 1) };
        if index > 0 {
            problems.push(format!("The names of “{}” begin with {prefix}", item.name));
        }
        let same = known.iter().find(|(other, _)| other.file == item.file && other.values == item.values);
        let one = if let Some((_, one)) = same {
            one.clone()
        } else {
            let read = super::world(planner, files, item.file, item.values, stop);
            let (one, said) = read.map_err(|error| match error {
                EngineError::Geometry { reason } => wrong(reason),
                error => error,
            })?;
            problems.extend(said.into_iter().map(|said| if items.len() > 1 { format!("“{}”: {said}", item.name) } else { said.to_string() }));
            known.push((item, one.clone()));
            one
        };
        needs_floor |= one.floor.is_some();
        join(&mut world, one, &Pose::of(&item.moved).0, &prefix);
    }
    if world.bodies.is_empty() && world.softs.is_empty() {
        return Err(failed("there is nothing solid in it"));
    }
    if needs_floor {
        world.floor = floor(&world);
    }
    stop.check()?;
    problems.extend(fit(&mut world, &Solids::new(PIECES_BUDGET)).iter().map(Told::to_string));
    let set = world.bodies.iter().filter(|body| matches!(body.kind, crate::world::Kind::Moved(_)));
    problems.extend(set.map(|body| Told { of: body.name.clone(), more: 0, what: Unread::NoKeyframes }.to_string()));
    let file = mjcf_file(&world).map_err(|refusal| EngineError::Geometry { reason: format!("This cannot be shared for MuJoCo. {refusal}") })?;
    // Two dashes in a row would end a comment.
    let said = problems.iter().map(|problem| format!("<!-- {} -->\n", problem.replace('-', "\u{2010}")));
    Ok((said.collect::<String>() + &file).into_bytes())
}

/// Where geometry in millimetres with Z up goes in the units of the file around it. A scene has files that measure
/// differently side by side, each below a prim of its own.
pub(super) struct Spaces {
    pub all: Matrix,
    pub items: Vec<ItemPrim>,
    /// [`given`] of the stage as it was put together.
    pub given: HashMap<Path, Given>,
}

/// An item of a scene in the stage that is written out.
pub(super) struct ItemPrim {
    pub prim: Path,
    pub from_ours: Matrix,
    /// What was set for a model that the prim itself stands for. USD cannot name every value, `$fn` for one.
    pub values: Option<Vec<ParameterOverride>>,
    /// Whether it has a material of its own, which goes over everything in it.
    pub covered: bool,
}

impl Spaces {
    fn one(all: Matrix) -> Self {
        Self { all, items: Vec::new(), given: HashMap::new() }
    }

    fn item(&self, prim: &Path) -> Option<&ItemPrim> {
        self.items.iter().find(|item| prim.has_prefix(&item.prim))
    }

    fn from_ours(&self, prim: &Path) -> Matrix {
        self.item(prim).map_or(self.all, |item| item.from_ours)
    }
}

/// The stage as one file, with the geometry of every model in it.
pub(super) fn write(
    planner: &Planner,
    files: Recorder,
    stage: &Stage,
    spaces: Spaces,
    stop: &Stop,
) -> Result<Vec<u8>, EngineError> {
    let (mut places, mut pictured, mut colors) = (HashMap::new(), HashSet::new(), HashMap::new());
    let mut densities = HashMap::new();
    let mut known = XformCache::default();
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let look = look::of(&prim, &files).map_err(failed)?;
        if look.picture.is_some() {
            pictured.insert(prim.path().clone());
        }
        if let Some(color) = look.color {
            colors.insert(prim.path().clone(), color);
        }
        if super::source_of(&prim.attribute(SOURCE)).is_some() {
            let cube = spaces.from_ours(prim.path()).determinant().abs().recip();
            let unit = stuff::density_unit(stage, cube).map_err(failed)?;
            if let Some(made_of) = stuff::of(&prim, unit).map_err(failed)? {
                densities.insert(prim.path().clone(), made_of.density * unit);
            }
        }
        places.insert(prim.path().clone(), known.local_to_world_transform(&prim).map_err(failed)?);
    }
    let cords = cords(stage, &files, &spaces, stop)?;
    let flat = stage.flatten().map_err(failed)?;
    let data = Data::from_abstract(flat.data()).map_err(failed)?;
    let root = root_prim(&data).ok_or_else(|| failed("there is nothing in it"))?;
    drop(flat);

    let mut writer = Writer {
        data,
        root,
        planner,
        files,
        stop,
        spaces,
        shapes: HashSet::new(),
        looks: BTreeMap::new(),
        built: HashMap::new(),
        places,
        pictured,
        colors,
        densities,
        bodies: BTreeMap::new(),
    };
    writer.fill()?;
    for cord in cords {
        writer.cord(cord)?;
    }
    writer.weigh()?;
    writer.uncover();
    writer.stand_up()?;
    let extra = writer.assets();

    let mut crate_file = Cursor::new(Vec::new());
    CrateWriter::write(&writer.data, &mut crate_file).map_err(failed)?;
    let mut archive = ArchiveWriter::new(Cursor::new(Vec::new()));
    archive.add_layer("model.usdc", crate_file.get_ref()).map_err(failed)?;
    for (name, bytes) in extra {
        archive.add_layer(&name, &bytes).map_err(failed)?;
    }
    Ok(archive.finish().map_err(failed)?.into_inner())
}

/// The default prim, or the first one there is.
fn root_prim(data: &Data) -> Option<Path> {
    let top = data.spec(&Path::abs_root())?;
    let first = || match top.get(ChildrenKey::PrimChildren.as_ref()) {
        Some(Value::TokenVec(names)) => names.first().cloned(),
        _ => None,
    };
    let name = match top.get("defaultPrim") {
        Some(Value::Token(name)) => Some(name.clone()),
        _ => first(),
    }?;
    Path::abs_root().append_path(name.as_str()).ok()
}

/// Our column matrix as USD's row matrix.
fn row_matrix(m: &Matrix) -> Value {
    let rows: [[f64; 4]; 4] = std::array::from_fn(|row| std::array::from_fn(|column| m.0[column][row]));
    Value::Matrix4d(Mat4d::from(rows))
}

fn widen((low, high): &mut (Point, Point), point: &Point) {
    for axis in 0..3 {
        low[axis] = low[axis].min(point[axis]);
        high[axis] = high[axis].max(point[axis]);
    }
}

fn token(text: &str) -> Value {
    Value::Token(Token::from(text))
}

fn vectors(bytes: &[u8], stride: usize, offset: usize) -> Vec<Vec3f> {
    let number = |b: &[u8]| f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
    bytes
        .chunks_exact(stride)
        .map(|v| &v[offset..])
        .map(|v| vec3f(number(v), number(&v[4..]), number(&v[8..])))
        .collect()
}

fn indices(mesh: &PartMesh) -> impl Iterator<Item = u32> {
    mesh.indices.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

/// Where each corner of each triangle lies in a picture that is laid on from the six sides, counted in
/// pictures. The viewer's shader does the same.
fn laid_on(mesh: &PartMesh) -> Vec<Vec2f> {
    let points: Vec<[f64; 3]> = vectors(&mesh.vertices, 24, 0).into_iter().map(|p| <[f32; 3]>::from(p).map(f64::from)).collect();
    let corners: Vec<usize> = indices(mesh).map(|index| index as usize).collect();
    let mut places = Vec::with_capacity(corners.len());
    for triangle in corners.chunks_exact(3) {
        let [a, b, c] = [points[triangle[0]], points[triangle[1]], points[triangle[2]]];
        let (u, v): (Point, Point) = (std::array::from_fn(|i| b[i] - a[i]), std::array::from_fn(|i| c[i] - a[i]));
        let normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let [x, y, z] = normal.map(f64::abs);
        for [px, py, pz] in [a, b, c] {
            let (s, t) = if z >= x && z >= y {
                (px, py * normal[2].signum())
            } else if x >= y {
                (py * normal[0].signum(), pz)
            } else {
                (-px * normal[1].signum(), pz)
            };
            places.push(vec2f((s / look::COVERS) as f32, (t / look::COVERS) as f32));
        }
    }
    places
}

impl Writer<'_> {
    fn list(&mut self, owner: &Path, field: &str, name: &str) {
        let Some(spec) = self.data.spec_mut(owner) else { return };
        let mut names = match spec.get(field) {
            Some(Value::TokenVec(names)) => names.clone(),
            _ => Vec::new(),
        };
        if !names.iter().any(|known| known == name) {
            names.push(name.into());
            spec.add(field, Value::TokenVec(names));
        }
    }

    fn prim(&mut self, parent: &Path, name: &str, specifier: Specifier, kind: &str) -> Result<Path, EngineError> {
        let path = parent.append_path(name).map_err(failed)?;
        let spec = self.data.create_spec(path.clone(), SpecType::Prim);
        spec.add("specifier", Value::Specifier(specifier));
        spec.add("typeName", token(kind));
        self.list(parent, ChildrenKey::PrimChildren.as_ref(), name);
        Ok(path)
    }

    fn attribute(&mut self, prim: &Path, name: &str, kind: &str, value: Value) -> Result<Path, EngineError> {
        let path = prim.append_property(name).map_err(failed)?;
        let spec = self.data.create_spec(path.clone(), SpecType::Attribute);
        spec.add("typeName", token(kind));
        spec.add("default", value);
        self.list(prim, ChildrenKey::PropertyChildren.as_ref(), name);
        Ok(path)
    }

    fn bind(&mut self, prim: &Path, material: Path) -> Result<(), EngineError> {
        if let Some(spec) = self.data.spec_mut(prim) {
            spec.add("apiSchemas", Value::TokenListOp(ListOp::prepended(vec!["MaterialBindingAPI".into()])));
        }
        let path = prim.append_property("material:binding").map_err(failed)?;
        let spec = self.data.create_spec(path, SpecType::Relationship);
        spec.add("targetPaths", Value::PathListOp(ListOp::explicit(vec![material])));
        spec.add("variability", Value::Variability(sdf::Variability::Uniform));
        self.list(prim, ChildrenKey::PropertyChildren.as_ref(), "material:binding");
        Ok(())
    }

    fn material(&mut self, parent: &Path, name: &str, color: [f32; 4]) -> Result<Path, EngineError> {
        let material = self.prim(parent, name, Specifier::Def, "Material")?;
        let surface = self.prim(&material, "Surface", Specifier::Def, "Shader")?;
        let [r, g, b] = look::light(color);
        let id = self.attribute(&surface, "info:id", "token", token("UsdPreviewSurface"))?;
        if let Some(spec) = self.data.spec_mut(&id) {
            spec.add("variability", Value::Variability(sdf::Variability::Uniform));
        }
        self.attribute(&surface, "inputs:diffuseColor", "color3f", Value::Vec3f(vec3f(r, g, b)))?;
        self.attribute(&surface, "inputs:roughness", "float", Value::Float(0.45))?;
        self.attribute(&surface, "inputs:metallic", "float", Value::Float(0.0))?;
        self.attribute(&surface, "inputs:opacity", "float", Value::Float(color[3]))?;
        for (prim, connected) in [(&surface, None), (&material, Some(surface.append_property("outputs:surface")))] {
            let path = prim.append_property("outputs:surface").map_err(failed)?;
            let spec = self.data.create_spec(path, SpecType::Attribute);
            spec.add("typeName", token("token"));
            if let Some(target) = connected {
                spec.add("connectionPaths", Value::PathListOp(ListOp::explicit(vec![target.map_err(failed)?])));
            }
            self.list(prim, ChildrenKey::PropertyChildren.as_ref(), "outputs:surface");
        }
        Ok(material)
    }

    /// A look every part of this colour shares.
    fn look(&mut self, color: [f32; 4]) -> Result<Path, EngineError> {
        let bytes = color.map(|c| (c.clamp(0.0, 1.0) * 255.0).round() as u8);
        if let Some(path) = self.looks.get(&bytes) {
            return Ok(path.clone());
        }
        let holder = self.root.append_path(LOOKS).map_err(failed)?;
        if self.data.spec(&holder).is_none() {
            let root = self.root.clone();
            self.prim(&root, LOOKS, Specifier::Def, "Scope")?;
        }
        let name = bytes.iter().fold("Look_".to_owned(), |name, byte| format!("{name}{byte:02x}"));
        let path = self.material(&holder, &name, color)?;
        self.looks.insert(bytes, path.clone());
        Ok(path)
    }

    /// Whether the author gave this prim a material, or one above it.
    fn painted(&self, prim: &Path) -> bool {
        let mut at = Some(prim.clone());
        while let Some(path) = at {
            if path.append_property("material:binding").is_ok_and(|binding| self.data.spec(&binding).is_some()) {
                return true;
            }
            at = path.parent();
        }
        false
    }

    /// The prim that holds a shape. `plain` leaves out the colours of its regions, because a
    /// colour inside would win over the material the author bound outside.
    fn shape(
        &mut self,
        key: ShapeKey,
        regions: &[Region],
        plain: bool,
        pictured: bool,
    ) -> Result<Path, EngineError> {
        let holder = self.root.append_path(SHAPES).map_err(failed)?;
        let name = format!("Shape_{key:?}{}{}", if plain { "_plain" } else { "" }, if pictured { "_pictured" } else { "" });
        let path = holder.append_path(name.as_str()).map_err(failed)?;
        if !self.shapes.insert(path.clone()) {
            return Ok(path);
        }
        if self.data.spec(&holder).is_none() {
            let root = self.root.clone();
            self.prim(&root, SHAPES, Specifier::Class, "Scope")?;
        }
        self.prim(&holder, &name, Specifier::Def, "Xform")?;
        for (index, region) in regions.iter().enumerate() {
            let mesh = self.prim(&path, &format!("Region_{index}"), Specifier::Def, "Mesh")?;
            let points = vectors(&region.mesh.vertices, 24, 0);
            let (mut lo, mut hi) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
            for point in &points {
                for (axis, v) in <[f32; 3]>::from(*point).into_iter().enumerate() {
                    lo[axis] = lo[axis].min(v);
                    hi[axis] = hi[axis].max(v);
                }
            }
            let counts = vec![3; region.mesh.triangle_count as usize];
            let corners = indices(&region.mesh).map(|i| i as i32).collect();
            self.attribute(&mesh, "extent", "float3[]", Value::Vec3fVec(vec![lo.into(), hi.into()]))?;
            self.attribute(&mesh, "faceVertexCounts", "int[]", Value::IntVec(counts))?;
            self.attribute(&mesh, "faceVertexIndices", "int[]", Value::IntVec(corners))?;
            self.attribute(&mesh, "points", "point3f[]", Value::Vec3fVec(points))?;
            let normals = Value::Vec3fVec(vectors(&region.mesh.vertices, 24, 12));
            let normals = self.attribute(&mesh, "normals", "normal3f[]", normals)?;
            if let Some(spec) = self.data.spec_mut(&normals) {
                spec.add("interpolation", token("vertex"));
            }
            if pictured {
                let places = Value::Vec2fVec(laid_on(&region.mesh));
                let places = self.attribute(&mesh, "primvars:st", "texCoord2f[]", places)?;
                if let Some(spec) = self.data.spec_mut(&places) {
                    spec.add("interpolation", token("faceVarying"));
                }
            }
            let smooth = self.attribute(&mesh, "subdivisionScheme", "token", token("none"))?;
            if let Some(spec) = self.data.spec_mut(&smooth) {
                spec.add("variability", Value::Variability(sdf::Variability::Uniform));
            }
            if let (Some(color), false) = (region.color, plain) {
                let look = self.material(&path, &format!("Look_{index}"), color)?;
                self.bind(&mesh, look)?;
            }
        }
        Ok(path)
    }

    /// Put geometry under every prim that stands for a model.
    fn fill(&mut self) -> Result<(), EngineError> {
        // The file each prim stands for, and the values it sets.
        let mut models: BTreeMap<Path, (Option<String>, Vec<(String, Value)>)> = BTreeMap::new();
        for (path, spec) in self.data.iter() {
            let (Some((prim, name)), Some(value)) = (path.split_property(), spec.get("default")) else { continue };
            if let (SOURCE, Value::AssetPath(source)) = (name, value) {
                models.entry(prim).or_default().0 = Some(mapper::project_path(&source.authored_path).to_owned());
            } else if let Some(name) = name.strip_prefix(PARAMETERS) {
                models.entry(prim).or_default().1.push((name.to_owned(), value.clone()));
            }
        }
        for (prim, (source, values)) in models {
            if let Some(source) = source {
                self.model(&prim, &source, values)?;
            }
        }
        Ok(())
    }

    fn model(&mut self, prim: &Path, source: &str, values: Vec<(String, Value)>) -> Result<(), EngineError> {
        self.stop.check()?;
        let given = self.spaces.given.get(prim).cloned();
        let source = given.as_ref().map_or(source, |given| &given.file);
        let kernel = self.planner.kernel(source)?;
        let text = self.files.read(source).ok_or_else(|| failed(format!("“{source}” is not there yet")))?;
        let text = std::str::from_utf8(&text).map_err(failed)?;
        let set = self.spaces.items.iter().find(|item| item.prim == *prim).and_then(|item| item.values.clone());
        let overrides = set.or_else(|| given.as_ref().map(|given| given.values.clone())).unwrap_or_else(|| mapper::overrides(&kernel.parameters(text), values).0);
        let from_ours = self.spaces.from_ours(prim);
        let plan = self.planner.plan_within(source, &overrides, &self.files, self.stop)?;
        let painted = self.painted(prim);
        let body = self.body(prim);
        // An author's own colliders are better than ours.
        let bare = body.as_ref().is_some_and(|body| !self.collides(body));
        let mut volume = 0.0;
        for (index, part) in plan.parts.iter().enumerate() {
            if part.mode == DisplayMode::Background {
                continue;
            }
            let key = part.recipe.key();
            let regions = match self.built.get(&key) {
                Some(regions) => Arc::clone(regions),
                None => {
                    let shape = part.recipe.build(self.stop)?;
                    if let Some(problem) = shape.errors.into_iter().next() {
                        return Err(EngineError::Geometry { reason: format!("“{source}”: {problem}") });
                    }
                    let regions: Arc<Vec<_>> = Arc::new(shape.regions.into_iter().filter(is_solid).collect());
                    self.built.insert(key, Arc::clone(&regions));
                    regions
                }
            };
            let shape = self.shape(key, &regions, painted, self.pictured.contains(prim))?;
            let place = self.put(prim, &format!("Part_{index}"), shape, &from_ours.then_inside(&part.transform))?;
            // The colours of its regions lie further in, so they win over this one.
            if !painted {
                let color = part.color.or_else(|| self.colors.get(prim).copied()).unwrap_or(UNPAINTED);
                let look = self.look(color)?;
                self.bind(&place, look)?;
            }
            if body.is_some() {
                let own: f64 = regions.iter().map(|region| solid(&region.mesh).signed_volume()).sum();
                volume += own * from_ours.then_inside(&part.transform).determinant().abs();
            }
            if let Some(body) = &body {
                self.surround(body, prim, index, &regions, &part.transform, bare)?;
            }
        }
        if let Some(body) = body {
            let mass = self.densities.get(prim).map(|density| density * volume);
            if let Some(known) = self.bodies.get_mut(&body) {
                known.mass = known.mass.zip(mass).map(|(known, mass)| known + mass);
            }
        }
        // Say where the geometry came from, without naming a file the package does not hold.
        let named = prim.append_property(SOURCE).map_err(failed)?;
        if let Some(spec) = self.data.spec_mut(&named) {
            spec.add("typeName", token("string"));
            spec.add("default", Value::String(source.to_owned()));
        }
        Ok(())
    }

    /// A prim that shows a shape at a place.
    fn put(&mut self, owner: &Path, name: &str, shape: Path, at: &Matrix) -> Result<Path, EngineError> {
        let place = self.prim(owner, name, Specifier::Def, "Xform")?;
        if let Some(spec) = self.data.spec_mut(&place) {
            spec.add("instanceable", Value::Bool(true));
            spec.add(
                "references",
                Value::ReferenceListOp(ListOp::prepended(vec![Reference {
                    asset_path: "".into(),
                    prim_path: shape,
                    layer_offset: LayerOffset::IDENTITY,
                    custom_data: Dictionary::new(),
                }])),
            );
        }
        self.attribute(&place, "xformOp:transform", "matrix4d", row_matrix(at))?;
        self.order(&place, vec!["xformOp:transform".into()])?;
        Ok(place)
    }

    /// Put the shape of a tendon beside it. Not into it: a program that does not know tendons may pass over all that is in one.
    fn cord(&mut self, cord: Cord) -> Result<(), EngineError> {
        let regions = cord.shape.build(self.stop)?.regions;
        // The pale end of a muscle would win over a material that goes over everything.
        let covered = self.spaces.item(&cord.tendon).is_some_and(|item| item.covered);
        let shape = self.shape(cord.shape.key(), &regions, covered, self.pictured.contains(&cord.tendon))?;
        let within = cord.tendon.as_str().strip_prefix(cord.owner.as_str()).unwrap_or_default();
        let name = format!("{}{}", tendons::DRAWN, within.trim_start_matches('/').replace('/', "_"));
        let place = self.put(&cord.owner, &name, shape, &cord.place)?;
        let own = cord.tendon.append_property("material:binding").map_err(failed)?;
        if let Some(Value::PathListOp(bound)) = self.data.spec(&own).and_then(|spec| spec.get("targetPaths")) {
            let bound = bound.explicit_items().iter().chain(bound.prepended_items()).next().cloned();
            if let Some(material) = bound {
                self.bind(&place, material)?;
            }
        } else if !self.painted(&cord.tendon) {
            let look = self.look(cord.color.unwrap_or(UNPAINTED))?;
            self.bind(&place, look)?;
        }
        Ok(())
    }

    fn applies(&self, prim: &Path, schema: &str) -> bool {
        match self.data.spec(prim).and_then(|spec| spec.get("apiSchemas")) {
            Some(Value::TokenListOp(list)) => {
                list.explicit_items()
                    .iter()
                    .chain(list.prepended_items())
                    .chain(list.appended_items())
                    .chain(list.added_items())
                    .any(|name| name == schema)
            }
            _ => false,
        }
    }

    /// Add an applied schema to those a prim has.
    fn apply(&mut self, prim: &Path, schema: &str) {
        if self.applies(prim, schema) {
            return;
        }
        let Some(spec) = self.data.spec_mut(prim) else { return };
        // The layer is flat, so what it lists is all there is.
        let mut names: Vec<Token> = match spec.get("apiSchemas") {
            Some(Value::TokenListOp(list)) => {
                [list.explicit_items(), list.prepended_items(), list.added_items(), list.appended_items()].concat()
            }
            _ => Vec::new(),
        };
        names.push(schema.into());
        spec.add("apiSchemas", Value::TokenListOp(ListOp::prepended(names)));
    }

    /// The rigid body a prim is part of.
    fn body(&self, prim: &Path) -> Option<Path> {
        let mut at = Some(prim.clone());
        while let Some(path) = at {
            if self.applies(&path, "PhysicsRigidBodyAPI") {
                return Some(path);
            }
            at = path.parent();
        }
        None
    }

    /// Whether the author gave a body colliders. Ours are named, so they do not count.
    fn collides(&self, body: &Path) -> bool {
        self.data.iter().any(|(path, _)| {
            path.has_prefix(body)
                && !path.name().is_some_and(|name| name.starts_with(COLLIDER))
                && self.applies(path, "PhysicsCollisionAPI")
        })
    }

    /// Put one piece inside the box of its body, and give it a box of its own unless the author made colliders.
    fn surround(
        &mut self,
        body: &Path,
        prim: &Path,
        index: usize,
        regions: &[Region],
        at: &Matrix,
        bare: bool,
    ) -> Result<(), EngineError> {
        let mut own = NOWHERE;
        for corner in regions.iter().flat_map(|region| &region.corners) {
            widen(&mut own, corner);
        }
        let (low, high) = own;
        if !(0..3).all(|axis| high[axis] > low[axis]) {
            return Ok(());
        }
        let middle = std::array::from_fn(|axis| (low[axis] + high[axis]) / 2.0);
        let size = std::array::from_fn(|axis| high[axis] - low[axis]);
        let place = self.spaces.from_ours(prim).then_inside(at).then_inside(&Matrix::translate(middle)).then_inside(&Matrix::scale(size));
        if bare {
            self.collider(prim, index, &place)?;
        }
        let (Some(here), Some(there)) = (self.places.get(prim), self.places.get(body).and_then(|place| place.inverse())) else {
            return Ok(());
        };
        let known = self.bodies.entry(body.clone()).or_insert(Body { mass: Some(0.0), low: NOWHERE.0, high: NOWHERE.1 });
        let mut all = (known.low, known.high);
        for corner in 0..8 {
            let corner = std::array::from_fn(|axis| if corner >> axis & 1 == 0 { -0.5 } else { 0.5 });
            let world = here.transform_affine(Vec3d::from(place.apply(corner)));
            widen(&mut all, &there.transform_affine(world).into());
        }
        (known.low, known.high) = all;
        Ok(())
    }

    /// The box around one piece, in USD's own form, which simulators read.
    fn collider(&mut self, prim: &Path, index: usize, place: &Matrix) -> Result<(), EngineError> {
        let path = self.prim(prim, &format!("{COLLIDER}{index}"), Specifier::Def, "Cube")?;
        self.apply(&path, "PhysicsCollisionAPI");
        self.attribute(&path, "size", "double", Value::Double(1.0))?;
        self.attribute(&path, "extent", "float3[]", Value::Vec3fVec(vec![vec3f(-0.5, -0.5, -0.5), vec3f(0.5, 0.5, 0.5)]))?;
        // Part of the model, but never drawn.
        let purpose = self.attribute(&path, "purpose", "token", token("guide"))?;
        self.uniform(&purpose);
        self.attribute(&path, "xformOp:transform", "matrix4d", row_matrix(place))?;
        self.order(&path, vec!["xformOp:transform".into()])
    }

    /// Give each body the mass of its real shape. The boxes alone would make a hollow part solid.
    fn weigh(&mut self) -> Result<(), EngineError> {
        for (path, body) in std::mem::take(&mut self.bodies) {
            let known = path.append_property("physics:mass").map_err(failed)?;
            let given = match self.data.spec(&known).and_then(|spec| spec.get("default")) {
                Some(Value::Float(mass)) => Some(f64::from(*mass)),
                _ => None,
            };
            let mass = given.or(body.mass).filter(|mass| *mass > 0.0);
            if let (Some(mass), None) = (mass, given) {
                self.apply(&path, "PhysicsMassAPI");
                self.attribute(&path, "physics:mass", "float", Value::Float(mass as f32))?;
            }
            self.settle(&path, &body, mass)?;
        }
        Ok(())
    }

    /// The body once more in RealityKit's form, because RealityKit passes over USD's.
    ///
    /// It takes one shape for a body, so that is the box around all of it. The body stays where it
    /// is put: a viewer without a floor would let anything else drop out of sight.
    fn settle(&mut self, path: &Path, body: &Body, mass: Option<f64>) -> Result<(), EngineError> {
        let [middle, size] = [
            std::array::from_fn(|axis| (body.low[axis] + body.high[axis]) / 2.0),
            std::array::from_fn(|axis| body.high[axis] - body.low[axis]),
        ];
        let triple = |[x, y, z]: Point| Value::Vec3f(vec3f(x as f32, y as f32, z as f32));

        let collider = self.component(path, "Collider")?;
        self.attribute(&collider, "group", "uint", Value::Uint(1))?;
        self.attribute(&collider, "mask", "uint", Value::Uint(u32::MAX))?;
        self.attribute(&collider, "type", "token", token("Default"))?;
        let shape = self.prim(&collider, "Shape", Specifier::Def, "RealityKitStruct")?;
        self.attribute(&shape, "shapeType", "token", token("Box"))?;
        self.attribute(&shape, "extent", "float3", triple(size))?;
        let pose = self.prim(&shape, "pose", Specifier::Def, "RealityKitStruct")?;
        self.attribute(&pose, "position", "float3", triple(middle))?;

        let rigid = self.component(path, "RigidBody")?;
        self.attribute(&rigid, "motionType", "token", token("Kinematic"))?;
        if let Some(mass) = mass {
            let frame = self.prim(&rigid, "massFrame", Specifier::Def, "RealityKitStruct")?;
            self.attribute(&frame, "m_mass", "float", Value::Float(mass as f32))?;
        }
        Ok(())
    }

    /// Takes away what is bound inside an item that has a material of its own. It has done its part: it said what the
    /// item weighs.
    fn uncover(&mut self) {
        let covered = |path: &Path| self.spaces.item(path).is_some_and(|item| item.covered && *path != item.prim);
        let binds = |name: &str| name.starts_with("material:binding") || name.starts_with("primvars:displayColor");
        let bound = self.data.iter().filter_map(|(path, _)| path.split_property()).filter(|(_, name)| binds(name));
        let bound: Vec<(Path, String)> =
            bound.filter(|(prim, _)| covered(prim)).map(|(prim, name)| (prim, name.to_owned())).collect();
        for (prim, name) in bound {
            if let Ok(path) = prim.append_property(name.as_str()) {
                self.data.erase_spec(&path);
            }
            if let Some(spec) = self.data.spec_mut(&prim)
                && let Some(Value::TokenVec(names)) = spec.get(ChildrenKey::PropertyChildren.as_ref())
            {
                let left = names.iter().filter(|known| known.as_str() != name).cloned().collect();
                spec.add(ChildrenKey::PropertyChildren.as_ref(), Value::TokenVec(left));
            }
        }
    }

    fn component(&mut self, owner: &Path, name: &str) -> Result<Path, EngineError> {
        let path = self.prim(owner, &format!("Generated{name}"), Specifier::Def, "RealityKitComponent")?;
        let id = self.attribute(&path, "info:id", "token", token(&format!("RealityKit.{name}")))?;
        self.uniform(&id);
        Ok(path)
    }

    fn uniform(&mut self, attribute: &Path) {
        if let Some(spec) = self.data.spec_mut(attribute) {
            spec.add("variability", Value::Variability(sdf::Variability::Uniform));
        }
    }

    fn order(&mut self, prim: &Path, names: Vec<Token>) -> Result<(), EngineError> {
        let order = self.attribute(prim, "xformOpOrder", "token[]", Value::TokenVec(names))?;
        if let Some(spec) = self.data.spec_mut(&order) {
            spec.add("variability", Value::Variability(sdf::Variability::Uniform));
        }
        Ok(())
    }

    /// iPhones expect a USDZ with Y up. Turn the model instead of leaving it on its back.
    fn stand_up(&mut self) -> Result<(), EngineError> {
        let top = Path::abs_root();
        let Some(spec) = self.data.spec_mut(&top) else { return Ok(()) };
        if !matches!(spec.get("upAxis"), Some(Value::Token(axis)) if axis == "Z") {
            return Ok(());
        }
        spec.add("upAxis", token("Y"));
        let root = self.root.clone();
        let order = root.append_property("xformOpOrder").map_err(failed)?;
        let mut ops: Vec<Token> = match self.data.spec(&order).and_then(|spec| spec.get("default")) {
            Some(Value::TokenVec(ops)) => ops.clone(),
            _ => Vec::new(),
        };
        // First in the list is applied last, around everything the author placed.
        ops.insert(0, "xformOp:rotateX:standing".into());
        self.attribute(&root, "xformOp:rotateX:standing", "double", Value::Double(-90.0))?;
        self.order(&root, ops)?;
        let gravity: Vec<Path> = self
            .data
            .iter()
            .filter(|(path, _)| path.split_property().is_some_and(|(_, name)| name == "physics:gravityDirection"))
            .map(|(path, _)| path.clone())
            .collect();
        for path in gravity {
            if let Some(spec) = self.data.spec_mut(&path)
                && let Some(Value::Vec3f(direction)) = spec.get("default")
            {
                let [x, y, z] = <[f32; 3]>::from(*direction);
                spec.add("default", Value::Vec3f(vec3f(x, z, -y)));
            }
        }
        self.turn_ground()
    }

    /// A joint between a part and the ground says where it is in the world, which now has another way up.
    fn turn_ground(&mut self) -> Result<(), EngineError> {
        let kind = |name: &Token| name.starts_with("Physics") && name.ends_with("Joint");
        let joints = self.data.iter().filter(|(_, spec)| matches!(spec.get("typeName"), Some(Value::Token(name)) if kind(name)));
        let joints: Vec<Path> = joints.map(|(path, _)| path.clone()).collect();
        for joint in joints {
            for side in names::SIDES {
                let known = |name: &str| self.data.spec(&joint.append_property(name).ok()?);
                let is_on_ground = match known(side.body).and_then(|spec| spec.get("targetPaths")) {
                    Some(Value::PathListOp(targets)) => {
                        targets.explicit_items().is_empty() && targets.prepended_items().is_empty()
                    }
                    _ => true,
                };
                if !is_on_ground {
                    continue;
                }
                let [x, y, z] = match known(side.at).and_then(|spec| spec.get("default")) {
                    Some(Value::Vec3f(at)) => <[f32; 3]>::from(*at),
                    _ => [0.0; 3],
                };
                let turn = match known(side.turn).and_then(|spec| spec.get("default")) {
                    Some(Value::Quatf(turn)) => *turn,
                    _ => Quatf::IDENTITY,
                };
                let half = std::f64::consts::FRAC_1_SQRT_2;
                let turn = (quatd(half, -half, 0.0, 0.0) * Quatd::from(turn)).to_f32();
                self.attribute(&joint, side.at, "point3f", Value::Vec3f(vec3f(x, z, -y)))?;
                self.attribute(&joint, side.turn, "quatf", Value::Quatf(turn))?;
            }
        }
        Ok(())
    }

    /// Textures and other files the layers name, renamed to where the package keeps them.
    fn assets(&mut self) -> BTreeMap<String, Arc<[u8]>> {
        let mut found = BTreeMap::new();
        let named: Vec<Path> = self
            .data
            .iter()
            .filter(|(_, spec)| matches!(spec.get("default"), Some(Value::AssetPath(_))))
            .map(|(path, _)| path.clone())
            .collect();
        for path in named {
            let Some(spec) = self.data.spec_mut(&path) else { continue };
            let Some(Value::AssetPath(asset)) = spec.get("default") else { continue };
            let name = mapper::project_path(&asset.authored_path).to_owned();
            if let Some(bytes) = self.files.read(&name) {
                spec.add("default", Value::AssetPath(name.as_str().into()));
                found.insert(name, bytes);
            }
        }
        found
    }
}

/// Whether a region is of the model. A faint one only shows what is around it, also inside a cut body.
fn is_solid(region: &Region) -> bool {
    region.mode != DisplayMode::Background
}

/// All of a shape that is of the model, as one surface.
pub(super) fn whole(regions: &[Region]) -> Mesh {
    regions.iter().filter(|region| is_solid(region)).fold(Mesh::new(), |mut all, region| {
        append(&mut all, solid(&region.mesh));
        all
    })
}

/// A shape that was built once for all that are of it.
#[derive(Default)]
struct Known {
    meshes: Vec<Mesh>,
    errors: Vec<String>,
    warnings: Vec<String>,
    /// What the list of parts tells each of its regions by.
    regions: Vec<(u64, Option<[f32; 4]>, Option<Bulk>)>,
}

/// The surfaces of the parts, each shape built once.
#[derive(Default)]
pub(crate) struct Placed<'a> {
    known: HashMap<ShapeKey, Known>,
    store: Option<&'a Store>,
}

impl<'a> Placed<'a> {
    /// Shapes that an earlier build left on disk are taken from there.
    pub fn from(store: Option<&'a Store>) -> Self {
        Self { known: HashMap::new(), store }
    }

    fn shape(&mut self, part: &Part, stop: &Stop) -> Result<&Known, EngineError> {
        let key = part.recipe.key();
        Ok(match self.known.entry(key) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(place) => {
                stop.check()?;
                let kept = self.store.and_then(|store| store.read(Kind::Shape, key, Shape::decode));
                let shape = kept.map_or_else(|| part.recipe.build(stop), Ok)?;
                let mut known = Known { errors: shape.errors, warnings: shape.warnings, ..Known::default() };
                for (index, region) in shape.regions.iter().enumerate().filter(|(_, region)| is_solid(region)) {
                    known.meshes.push(solid(&region.mesh));
                    known.regions.push((key.mesh_key(index), region.color, region.bulk));
                }
                place.insert(known)
            }
        })
    }

    /// A part where it stands, and what went wrong in making it.
    pub fn part(&mut self, part: &Part, stop: &Stop) -> Result<(Mesh, &[String]), EngineError> {
        let Known { meshes, errors, .. } = self.shape(part, stop)?;
        let mirrored = part.transform.determinant() < 0.0;
        let mut placed = Mesh::new();
        for mesh in meshes.iter() {
            let base = placed.verts.len() as u32;
            placed.verts.extend(mesh.verts.iter().map(|v| part.transform.apply(*v)));
            placed.tris.extend(
                mesh.tris.iter().map(|[a, b, c]| if mirrored { [*a, *c, *b] } else { [*a, *b, *c] }.map(|i| i + base)),
            );
        }
        Ok((placed, errors))
    }

    /// What a part that was asked for before says of itself, such as a file that it could not open.
    pub fn warnings(&self, part: &Part) -> &[String] {
        self.known.get(&part.recipe.key()).map_or(&[], |known| &known.warnings)
    }

    /// The same as the list of parts compares it, piece by piece. Without any there is nothing of it.
    pub fn listed(&mut self, part: &Part, stop: &Stop) -> Result<Vec<Piece>, EngineError> {
        let Known { errors, regions, .. } = self.shape(part, stop)?;
        if let Some(problem) = errors.first() {
            return Err(EngineError::Geometry { reason: problem.clone() });
        }
        let one = |(mesh_key, color, bulk): &(u64, Option<[f32; 4]>, Option<Bulk>)| Piece {
            mesh_key: *mesh_key,
            transform: part.transform,
            look: Look { color: color.or(part.color), finish: part.finish, mode: part.mode },
            bulk: *bulk,
        };
        Ok(regions.iter().map(one).collect())
    }
}

fn append(whole: &mut Mesh, part: Mesh) {
    let base = whole.verts.len() as u32;
    whole.verts.extend(part.verts);
    whole.tris.extend(part.tris.into_iter().map(|triangle| triangle.map(|i| i + base)));
}

/// The parts side by side in one file, for programs that know nothing of assemblies.
pub(crate) fn fused(plan: &Plan, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
    if let Some(problem) = plan.errors.first() {
        return Err(EngineError::Geometry { reason: problem.clone() });
    }
    let (mut whole, mut shapes) = (Mesh::new(), Placed::default());
    for part in plan.parts.iter().filter(|part| part.mode != DisplayMode::Background) {
        let (mesh, errors) = shapes.part(part, stop)?;
        if let Some(problem) = errors.first() {
            return Err(EngineError::Geometry { reason: problem.clone() });
        }
        append(&mut whole, mesh);
    }
    if whole.is_empty() {
        return Err(EngineError::Geometry { reason: "There is no solid to export".to_owned() });
    }
    match format {
        ExportFormat::Stl => Ok(whole.to_binary_stl()),
        ExportFormat::ThreeMf => Ok(whole.to_3mf()),
        ExportFormat::Obj => Ok(whole.to_obj().into_bytes()),
        ExportFormat::Step => Err(no_exact_surfaces()),
        ExportFormat::Dxf => Err(no_flat_pattern()),
        ExportFormat::Usdz | ExportFormat::Mjcf => Err(failed("it is packaged another way")),
    }
}

/// An assembly for the check of a finished model. Parts that touch stay separate bodies, as they are in the hand.
pub(crate) fn measured(plan: &Plan, contacts: &Contacts, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
    let place = |name: Option<&str>| Place { name: name.map_or("Model", within).to_owned(), line: 0, span: None };
    if depth != Depth::Claims {
        return contact::measured(plan, contacts, Together::Assembled, depth, place, stop);
    }
    let measured = contact::measured(plan, contacts, Together::Assembled, Depth::Quick, &place, stop)?;
    Ok(Measured { claimed: side_by_side(plan, place, stop)?, ..measured })
}

/// Triangles of the solids that are united into one part. More is too slow on a phone.
const COMBINED: usize = 60_000;

/// The surfaces of the parts side by side, for what is claimed about them. `None` when there is too much of it.
fn side_by_side(plan: &Plan, name: impl Fn(Option<&str>) -> Place, stop: &Stop) -> Result<Option<Claimed>, EngineError> {
    let (mut whole, mut shapes, steps) = (Mesh::new(), Placed::default(), Memo::default());
    let steps = steps.until(stop);
    let mut own = Vec::new();
    let drawn: Vec<&Part> = plan.parts.iter().filter(|part| part.mode != DisplayMode::Background).collect();
    // A model of several statements is still one part of the assembly.
    for pieces in drawn.chunk_by(|a, b| a.name == b.name) {
        let mut meshes = Vec::with_capacity(pieces.len());
        for part in pieces {
            meshes.push(shapes.part(part, stop)?.0);
        }
        meshes.retain(|mesh| !mesh.is_empty());
        let small = meshes.iter().map(|mesh| mesh.tris.len()).sum::<usize>() <= COMBINED;
        // Pieces of one part that touch are one body. If they cannot be united they are shown side by side.
        let united = (small && meshes.len() > 1).then(|| steps.union(meshes.clone()).ok()).flatten();
        stop.check()?;
        let start = whole.verts.len();
        match united.filter(|mesh| !mesh.is_empty()) {
            Some(mesh) => append(&mut whole, mesh),
            None => meshes.into_iter().for_each(|mesh| append(&mut whole, mesh)),
        }
        if whole.tris.len() > MAXIMUM_TRIANGLES {
            return Ok(None);
        }
        if whole.verts.len() > start {
            own.push((name(pieces.first().and_then(|part| part.name.as_deref())).name, start..whole.verts.len()));
        }
    }
    let mesh = Surface { verts: whole.verts, tris: whole.tris };
    let (_, owner) = inspect::pieces(&mesh);
    let parts = own.into_iter().map(|(name, own)| {
        let mut bodies: Vec<usize> = owner[own].iter().copied().filter(|id| *id != usize::MAX).collect();
        bodies.sort_unstable();
        bodies.dedup();
        (name, bodies)
    });
    Ok(Some(Claimed { parts: parts.collect(), mesh, is_assembly: true }))
}

/// The solid triangles of a shape, and what went wrong in making it.
pub(crate) fn drawn(shape: Shape) -> (Mesh, Vec<String>) {
    let mut whole = Mesh::new();
    for region in shape.regions.iter().filter(|region| is_solid(region)) {
        append(&mut whole, solid(&region.mesh));
    }
    (whole, shape.errors)
}

/// A part's path inside the assembly: `Top/Cap` for `/HeatExchanger/Top/Cap`.
fn within(path: &str) -> &str {
    let path = path.trim_start_matches('/');
    path.split_once('/').map_or(path, |(_, rest)| rest)
}

/// The surface alone: vertices split for shading are one again.
fn solid(mesh: &PartMesh) -> Mesh {
    let mut verts = Vec::new();
    let mut known: HashMap<[u32; 3], u32> = HashMap::new();
    let same: Vec<u32> = vectors(&mesh.vertices, 24, 0)
        .into_iter()
        .map(|point| {
            let point = <[f32; 3]>::from(point);
            // Adding zero makes the two zeros one.
            *known.entry(point.map(|v| (v + 0.0).to_bits())).or_insert_with(|| {
                verts.push(point.map(f64::from));
                verts.len() as u32 - 1
            })
        })
        .collect();
    let corners: Vec<u32> = indices(mesh).filter_map(|i| same.get(i as usize).copied()).collect();
    let tris = corners.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).filter(|[a, b, c]| a != b && b != c && a != c);
    let tris = tris.collect();
    Mesh { verts, tris }
}
