//! Writes a scene of several items for other programs: each item from a stage of its own, where the scene has it.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write as _;
use std::io::Cursor;
use std::sync::Arc;

use openusd::sdf::{Data, Path};
use openusd::usdc::CrateWriter;
use openusd::vt::Value;

use super::export::{self, ItemPrim, Spaces, Stood};
use super::{Checked, Scripts, Space, controls, failed, joints, look, mapper, open, open_checked, open_set};
use crate::engine::{EngineError, ExportFormat};
use crate::kernel::{Input, Plan, Stop};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::{Digest, Files, Planner, Recorder};
use crate::source::ParameterOverride;

/// Where the files are that one export needs and the project does not have. No project has a folder of this name.
const OURS: &str = "#scene";
const SCENE: &str = "Scene";
/// Where the live layer is in a project, and the way back up from there. No file of a model can be in it, because no name
/// of one begins with a dot.
const LIVE: &str = ".tau/scene";
const UP: &str = "../../";

pub(crate) struct Exported {
    /// What people call it, also in an error.
    pub name: String,
    pub file: String,
    pub values: Vec<ParameterOverride>,
    /// `None` leaves it where its file puts its own root.
    pub place: Option<Matrix>,
    pub material: Option<Material>,
}

/// One finish for the whole of an item.
pub(crate) struct Material {
    /// Red, green and blue as the screen has them.
    pub color: [f64; 3],
    pub metalness: f64,
    pub roughness: f64,
    pub picture: Option<Pictured>,
}

pub(crate) struct Pictured {
    pub bytes: Arc<[u8]>,
    pub scale: f64,
    /// In degrees.
    pub turn: f64,
}

/// The project with the files of one export.
struct With {
    files: Arc<dyn Files>,
    ours: BTreeMap<String, Arc<[u8]>>,
}

impl Files for With {
    fn read(&self, path: &str) -> Option<Arc<[u8]>> {
        self.ours.get(path).cloned().or_else(|| self.files.read(path))
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        // Used for one export and never compared.
        if self.ours.contains_key(path) { Some([0; 32]) } else { self.files.digest(path) }
    }
}

fn of_item(name: &str) -> impl Fn(EngineError) -> EngineError {
    move |error| match error {
        EngineError::Cancelled | EngineError::Unfinished { .. } | EngineError::Internal { .. } => error,
        error => EngineError::Geometry { reason: format!("“{name}”: {error}") },
    }
}

/// The scene as one file. A scene of one item that is as its file has it gives the file that the model alone would.
/// An item with nothing solid is passed over, and one that is not whole stops the export: a file for a printer must
/// not be incomplete without a word.
pub(crate) fn package(
    planner: &Planner,
    files: &Arc<dyn Files>,
    items: &[Exported],
    format: ExportFormat,
    stop: &Stop,
) -> Result<Vec<u8>, EngineError> {
    let mut whole = Plan::default();
    let mut solid: Vec<(&Exported, BTreeSet<Arc<str>>)> = Vec::new();
    let mut stood = Vec::new();
    for item in items {
        let planned = planner.plan(&item.file, &item.values, files, stop).map_err(of_item(&item.name))?;
        let plan = &planned.plan;
        if let Some(problem) = plan.errors.first() {
            return Err(of_item(&item.name)(EngineError::Geometry { reason: problem.clone() }));
        }
        let mut drawn = plan.parts.iter().filter(|part| part.mode != DisplayMode::Background).peekable();
        if drawn.peek().is_none() {
            continue;
        }
        let prims = plan.parts.iter().filter(|part| part.mode != DisplayMode::Background);
        solid.push((item, prims.filter_map(|part| part.name.clone()).collect()));
        // The place of the item stands for what its file gives its own root.
        let moved = match (item.place, plan.root) {
            (Some(place), Some(root)) => root.inverse().map_or(place, |back| place.then_inside(&back)),
            (Some(place), None) => place,
            (None, _) => Matrix::IDENTITY,
        };
        stood.push(Stood { name: &item.name, file: &item.file, values: &item.values, moved });
        for part in drawn {
            let mut part = part.clone();
            part.transform = moved.then_inside(&part.transform);
            whole.parts.push(part);
        }
    }
    // A finish does not matter to how a thing moves.
    if format == ExportFormat::Mjcf && !stood.is_empty() {
        return export::simulated(planner, files, &stood, stop);
    }
    if let [only] = items
        // Where a sheet stands does not matter to its flat pattern.
        && (format == ExportFormat::Dxf || (only.place.is_none() && only.material.is_none()))
    {
        if format == ExportFormat::Usdz {
            return export::package(planner, files, &only.file, &only.values, stop);
        }
        let files = Recorder::new(files);
        let input = Input { path: &only.file, files: &files, overrides: &only.values, planner };
        return planner.kernel(&only.file)?.export(&input, format, stop);
    }
    if format == ExportFormat::Step {
        let reason = "Only a single exact model that has not been moved can be shared as STEP".to_owned();
        return Err(EngineError::Geometry { reason });
    }
    if solid.is_empty() && matches!(format, ExportFormat::Usdz | ExportFormat::Mjcf) {
        return Err(EngineError::Geometry { reason: "There is no solid to export".to_owned() });
    }
    if format != ExportFormat::Usdz {
        return export::fused(&whole, format, stop);
    }
    composed(planner, files, &solid, stop)
}

fn prim_name(index: usize) -> String {
    format!("Item_{index}")
}

/// The root of the scene as text: a prim for each item, whose file hangs under it as a payload.
#[derive(Default)]
struct Root {
    prims: String,
    looks: String,
}

impl Root {
    /// `values` are lines for the prim. A picture of its material goes into `folder`, among `ours`.
    fn item(
        &mut self,
        index: usize,
        item: &Exported,
        payload: &str,
        op: Option<&Matrix>,
        values: &str,
        folder: &str,
        ours: &mut BTreeMap<String, Arc<[u8]>>,
    ) {
        let (prims, name) = (&mut self.prims, prim_name(index));
        // Writing to a string cannot fail.
        let _ = writeln!(prims, "    def Xform \"{name}\" (\n        displayName = {}", quoted(&item.name));
        if item.material.is_some() {
            let _ = writeln!(prims, "        prepend apiSchemas = [\"MaterialBindingAPI\"]");
        }
        let _ = writeln!(prims, "        prepend payload = @{payload}@\n    )\n    {{");
        if let Some(op) = op {
            let _ = writeln!(prims, "        matrix4d xformOp:transform = {}", rows(op));
            let _ = writeln!(prims, "        uniform token[] xformOpOrder = [\"xformOp:transform\"]");
        }
        prims.push_str(values);
        if let Some(material) = &item.material {
            let _ = writeln!(
                prims,
                "        rel material:binding = </{SCENE}/Looks/Look_{index}> (\n            \
                 bindMaterialAs = \"strongerThanDescendants\"\n        )"
            );
            self.looks.push_str(&described(material, index, folder, ours));
        }
        prims.push_str("    }\n");
    }

    fn text(self) -> String {
        let Root { mut prims, looks } = self;
        if !looks.is_empty() {
            prims = format!("{prims}    def Scope \"Looks\"\n    {{\n{looks}    }}\n");
        }
        format!(
            "#usda 1.0\n(\n    defaultPrim = \"{SCENE}\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\n\
             def Xform \"{SCENE}\" (\n    kind = \"assembly\"\n)\n{{\n{prims}}}\n"
        )
    }
}

/// The live layer: the scene as a stage of files that hang together, for other programs and for people who read it. It is
/// written into the project and never read back. A path in it is relative to where it lies, `folder`, as deep as [`LIVE`].
pub(crate) fn live(
    planner: &Planner,
    files: &Arc<dyn Files>,
    items: &[Exported],
) -> Result<BTreeMap<String, Arc<[u8]>>, EngineError> {
    let (mut ours, mut root) = (BTreeMap::new(), Root::default());
    for (index, item) in items.iter().enumerate() {
        let file = format!("{UP}{}", item.file);
        if !mapper::is_layer(&item.file) {
            let values = item.values.iter().filter_map(|entry| mapper::declaration(&entry.name, &entry.literal));
            let values: String = values.map(|line| format!("        {line}\n")).collect();
            root.item(index, item, &file, item.place.as_ref(), &values, LIVE, &mut ours);
            continue;
        }
        let (name, layer) = (format!("item-{index}.usda"), small(planner, files, item).map_err(of_item(&item.name))?);
        let op = item.place.map_or(layer.placed, |place| place.then_inside(&layer.space.to_ours));
        ours.insert(format!("{LIVE}/{name}"), layer.bytes.into());
        root.item(index, item, &format!("./{name}"), Some(&op), "", LIVE, &mut ours);
    }
    ours.insert(format!("{LIVE}/scene.usda"), root.text().into_bytes().into());
    Ok(ours)
}

/// How the parts of one item are called in the live layer.
pub(crate) enum ItemPrims {
    /// There is no such layer, so they are called as in the item's own file.
    Own,
    /// One model is one prim, however many shapes it has.
    Model(String),
    /// What is inside `top` of its file is inside `prim`.
    Assembly { top: String, prim: String },
    /// Its file cannot be read.
    Lost,
}

impl ItemPrims {
    pub fn of(&self, name: Option<&str>) -> Option<String> {
        match self {
            ItemPrims::Own => name.map(str::to_owned),
            ItemPrims::Model(prim) => Some(prim.clone()),
            ItemPrims::Assembly { top, prim } => {
                let rest = name?.strip_prefix(top.as_str()).filter(|rest| rest.is_empty() || rest.starts_with('/'))?;
                Some(format!("{prim}{rest}"))
            }
            ItemPrims::Lost => None,
        }
    }
}

/// `index` counts the items as [`live`] is given them.
pub(crate) fn prims(planner: &Planner, files: &Arc<dyn Files>, index: usize, file: &str, is_alone: bool) -> ItemPrims {
    if is_alone {
        return ItemPrims::Own;
    }
    let prim = format!("/{SCENE}/{}", prim_name(index));
    if !mapper::is_layer(file) {
        return ItemPrims::Model(prim);
    }
    let top = open(file, &Recorder::new(files), &planner.kernels, &Scripts::default()).ok().and_then(|stage| controls::top(&stage));
    top.map_or(ItemPrims::Lost, |top| ItemPrims::Assembly { top: top.as_str().to_owned(), prim })
}

/// A layer over the file of an assembly, with the values that its item has for it. A reference inside a file sees only that
/// file's own layers, so an opinion from outside would not reach a part that is there twice.
fn small(planner: &Planner, files: &Arc<dyn Files>, item: &Exported) -> Result<ItemLayer, EngineError> {
    let stage = open(&item.file, &Recorder::new(files), &planner.kernels, &Scripts::default())?;
    let space = Space::of(&stage)?;
    let top = controls::top(&stage).ok_or_else(|| failed("there is nothing in it"))?;
    let units = openusd_schemas::geom::stage_meters_per_unit(&stage).map_err(failed)?;
    let axis = match openusd_schemas::geom::stage_up_axis(&stage).map_err(failed)? {
        openusd_schemas::geom::UpAxis::Z => "Z",
        _ => "Y",
    };
    let text = format!(
        "#usda 1.0\n(\n    defaultPrim = \"{}\"\n    metersPerUnit = {units}\n    upAxis = \"{axis}\"\n    \
         subLayers = [@{UP}{}@]\n)\n",
        top.name().unwrap_or_default(),
        item.file,
    );
    let entry = format!("{LIVE}/item.usda");
    let ours = BTreeMap::from([(entry.clone(), text.into_bytes().into())]);
    let with = Arc::new(With { files: Arc::clone(files), ours }) as Arc<dyn Files>;
    // What is set by hand is written into the layer in front, which is this one.
    let (stage, _) = open_set(&entry, &Recorder::new(&with), &planner.kernels, &item.values, &Scripts::default())?;
    let world = openusd_schemas::geom::XformCache::default()
        .local_to_world_transform(&stage.prim(top).map_err(failed)?)
        .map_err(failed)?;
    let placed = space.to_ours.then_inside(&super::matrix(world));
    let bytes = stage.root_layer().export_to_string().map_err(failed)?.into_bytes();
    Ok(ItemLayer { bytes, space, placed, given: Vec::new() })
}

/// A scene whose items are payloads, as the live layer has them, flattened and with its geometry.
fn composed(
    planner: &Planner,
    files: &Arc<dyn Files>,
    items: &[(&Exported, BTreeSet<Arc<str>>)],
    stop: &Stop,
) -> Result<Vec<u8>, EngineError> {
    let mut ours = BTreeMap::new();
    let mut spaces = Spaces { all: Matrix::IDENTITY, items: Vec::new(), given: HashMap::new() };
    let mut root = Root::default();
    for (index, (item, drawn)) in items.iter().enumerate() {
        stop.check()?;
        let (payload, op, from_ours, values) = if mapper::is_layer(&item.file) {
            let layer = layer(planner, files, item, drawn).map_err(of_item(&item.name))?;
            for (inside, values) in layer.given {
                let prim = Path::new(&format!("/{SCENE}/{}{inside}", prim_name(index))).map_err(failed)?;
                spaces.given.insert(prim, values);
            }
            let path = format!("{OURS}/item-{index}.usdc");
            ours.insert(path.clone(), layer.bytes.into());
            let op = match item.place {
                Some(place) => place.then_inside(&layer.space.to_ours),
                None => layer.placed,
            };
            (path, op, layer.space.from_ours, None)
        } else {
            let op = item.place.unwrap_or(Matrix::IDENTITY);
            (item.file.clone(), op, Matrix::IDENTITY, Some(item.values.clone()))
        };
        let prim = openusd::sdf::Path::new(&format!("/{SCENE}/{}", prim_name(index))).map_err(failed)?;
        spaces.items.push(ItemPrim { prim, from_ours, values, covered: item.material.is_some() });
        root.item(index, item, &format!("/{payload}"), Some(&op), "", OURS, &mut ours);
    }
    let text = root.text();
    let entry = format!("{OURS}/scene.usda");
    ours.insert(entry.clone(), text.into_bytes().into());
    let files = Recorder::new(&(Arc::new(With { files: Arc::clone(files), ours }) as Arc<dyn Files>));
    let stage = open(&entry, &files, &planner.kernels, &Scripts::default())?;
    if let Some(problem) = stage.composition_errors().first() {
        return Err(failed(problem));
    }
    export::write(planner, files, &stage, spaces, stop)
}

/// An assembly as its item has it: the controls set, the joints where they are, and everything in one layer.
struct ItemLayer {
    bytes: Vec<u8>,
    space: Space,
    /// Where the file puts its root, from its own units into millimetres with Z up.
    placed: Matrix,
    /// [`export::given`], by what comes after the root in the name of a prim.
    given: Vec<(String, export::Given)>,
}

/// `drawn` are the prims that its parts come from.
fn layer(
    planner: &Planner,
    files: &Arc<dyn Files>,
    item: &Exported,
    drawn: &BTreeSet<Arc<str>>,
) -> Result<ItemLayer, EngineError> {
    let files = Recorder::new(files);
    // That nothing is wrong with a part is asked of the plan, before this.
    let Checked { stage, used, .. } = open_checked(&item.file, &files, &planner.kernels, &item.values, &Scripts::default())?;
    let given = export::given(planner, &files, &stage, &used)?;
    joints::complete(&stage)?;
    joints::pose(&stage)?;
    let space = Space::of(&stage)?;
    let top = controls::top(&stage).ok_or_else(|| failed("there is nothing in it"))?;
    // A payload brings in the default prim and nothing beside it.
    let inside = |prim: &str| prim.strip_prefix(top.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    if let Some(beside) = drawn.iter().find(|prim| !inside(prim)) {
        return Err(EngineError::Geometry { reason: format!("“{beside}” would be missing, because it is outside “{top}”") });
    }
    let world = openusd_schemas::geom::XformCache::default()
        .local_to_world_transform(&stage.prim(top.clone()).map_err(failed)?)
        .map_err(failed)?;
    let placed = space.to_ours.then_inside(&super::matrix(world));
    let flat = stage.flatten().map_err(failed)?;
    let mut data = Data::from_abstract(flat.data()).map_err(failed)?;
    if let (Some(spec), Some(name)) = (data.spec_mut(&Path::abs_root()), top.name()) {
        spec.add("defaultPrim", Value::Token(name.into()));
    }
    turn_gravity(&mut data, &space);
    let inside_item = |(prim, values): (Path, _)| Some((prim.as_str().strip_prefix(top.as_str())?.to_owned(), values));
    let mut bytes = Cursor::new(Vec::new());
    CrateWriter::write(&data, &mut bytes).map_err(failed)?;
    Ok(ItemLayer { bytes: bytes.into_inner(), space, placed, given: given.into_iter().filter_map(inside_item).collect() })
}

/// Gravity points the way it did although the scene has Z up.
fn turn_gravity(data: &mut Data, space: &Space) {
    let points = |path: &Path| path.split_property().is_some_and(|(_, name)| name == "physics:gravityDirection");
    let found: Vec<Path> = data.iter().filter(|(path, _)| points(path)).map(|(path, _)| path.clone()).collect();
    for path in found {
        if let Some(spec) = data.spec_mut(&path)
            && let Some(Value::Vec3f(direction)) = spec.get("default")
        {
            let turned = space.to_ours.apply(<[f32; 3]>::from(*direction).map(f64::from));
            let length = turned.iter().map(|v| v * v).sum::<f64>().sqrt();
            // No direction at all means down, whichever way that is.
            if length > 0.0 {
                let [x, y, z] = turned.map(|v| (v / length) as f32);
                spec.add("default", Value::Vec3f(openusd::gf::vec3f(x, y, z)));
            }
        }
    }
}

/// A text as USD writes it.
fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for letter in text.chars() {
        match letter {
            '"' | '\\' => out.extend(['\\', letter]),
            letter if letter.is_control() => out.push(' '),
            letter => out.push(letter),
        }
    }
    out.push('"');
    out
}

/// Our column matrix as USD writes its row matrix.
fn rows(matrix: &Matrix) -> String {
    let row = |column: usize| {
        let cells: Vec<String> = (0..4).map(|row| matrix.0[row][column].to_string()).collect();
        format!("({})", cells.join(", "))
    };
    format!("( {}, {}, {}, {} )", row(0), row(1), row(2), row(3))
}

fn described(material: &Material, index: usize, folder: &str, ours: &mut BTreeMap<String, Arc<[u8]>>) -> String {
    let [r, g, b] = look::light([material.color[0] as f32, material.color[1] as f32, material.color[2] as f32, 1.0]);
    let at = format!("/{SCENE}/Looks/Look_{index}");
    let mut out = format!(
        "        def Material \"Look_{index}\"\n        {{\n            \
         token outputs:surface.connect = <{at}/Surface.outputs:surface>\n            \
         def Shader \"Surface\"\n            {{\n                \
         uniform token info:id = \"UsdPreviewSurface\"\n                \
         float inputs:metallic = {}\n                float inputs:roughness = {}\n",
        material.metalness, material.roughness
    );
    let Some(picture) = &material.picture else {
        let _ = writeln!(out, "                color3f inputs:diffuseColor = ({r}, {g}, {b})");
        out.push_str("                token outputs:surface\n            }\n        }\n");
        return out;
    };
    let ending = if picture.bytes.starts_with(b"\x89PNG") { "png" } else { "jpg" };
    let name = format!("picture-{index}.{ending}");
    ours.insert(format!("{folder}/{name}"), Arc::clone(&picture.bytes));
    let _ = write!(
        out,
        "                color3f inputs:diffuseColor.connect = <{at}/Picture.outputs:rgb>\n                \
         token outputs:surface\n            }}\n            \
         def Shader \"Picture\"\n            {{\n                \
         uniform token info:id = \"UsdUVTexture\"\n                \
         asset inputs:file = @./{name}@\n                \
         float4 inputs:scale = ({r}, {g}, {b}, 1)\n                \
         token inputs:wrapS = \"repeat\"\n                token inputs:wrapT = \"repeat\"\n                \
         float2 inputs:st.connect = <{at}/Placed.outputs:result>\n                \
         float3 outputs:rgb\n            }}\n            \
         def Shader \"Placed\"\n            {{\n                \
         uniform token info:id = \"UsdTransform2d\"\n                \
         float2 inputs:scale = ({scale}, {scale})\n                float inputs:rotation = {turn}\n                \
         float2 inputs:in.connect = <{at}/Corner.outputs:result>\n                \
         float2 outputs:result\n            }}\n            \
         def Shader \"Corner\"\n            {{\n                \
         uniform token info:id = \"UsdPrimvarReader_float2\"\n                \
         string inputs:varname = \"st\"\n                \
         float2 outputs:result\n            }}\n        }}\n",
        scale = picture.scale,
        turn = picture.turn,
    );
    out
}
