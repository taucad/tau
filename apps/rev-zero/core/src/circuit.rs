//! Finished circuit boards, from the Circuit JSON that tscircuit writes.
//!
//! The file is a flat list of what is on the board and where. Nothing of tscircuit runs here: this
//! turns the list into OpenSCAD's operations, and `openrscad` builds them. The names of the fields
//! are the format's own (<https://github.com/tscircuit/circuit-json>).
//!
//! The board is centred on its own thickness, with its top facing up, as tscircuit places it. A
//! component without a model in the project is drawn as a plain body the size its pads allow.

use std::collections::HashMap;
use std::sync::Arc;

use openrscad_ir::{FragmentSpec, Node};
use serde_json::Value;

use crate::claims::exactly::Skin;
use crate::engine::{EngineError, ExportFormat, Finish};
use crate::inspect::{Depth, Measured};
use crate::kernel::{ExactShape, Identity, Input, Kernel, Part, Plan, Stop};
use crate::materials::{self, MadeOf};
use crate::protocol::PartWay;
use crate::matrix::Matrix;
use crate::openrscad::{Kept, Subtree};
use crate::parts::DisplayMode;
use crate::reads::{Files as _, folder, resolve};
use crate::source::Parameter;

/// What the name of each part of a board begins with.
pub(crate) const ROOT: &str = "/Circuit/";
const IDENTITY: Identity = Identity { id: "circuit", version: "2" };
const COPPER: f64 = 0.035;
const INK: f64 = 0.012;
/// Copper on the wall of a plated hole.
const PLATING: f64 = 0.025;
/// Sides of a full circle. A pad is a few millimetres at most.
const ROUND: FragmentSpec = FragmentSpec { fn_: 32.0, fa: 12.0, fs: 2.0 };

const GREEN: [f32; 3] = [0.133, 0.322, 0.122];
const GOLD: [f32; 3] = [1.0, 0.889, 0.615];
const POLISHED: Finish = Finish { metalness: 1.0, roughness: 0.45, texture: None };
const WHITE: [f32; 3] = [0.93, 0.93, 0.9];
const BODY: [f32; 3] = [0.13, 0.13, 0.14];

type Point = [f64; 2];

#[derive(Default)]
pub(crate) struct Circuit {
    kept: Arc<Kept>,
}

/// One entry of the list.
#[derive(Clone, Copy)]
struct Item<'a>(&'a Value);

impl<'a> Item<'a> {
    fn text(self, field: &str) -> &'a str {
        self.0[field].as_str().unwrap_or_default()
    }

    /// Zero when it is not there, which the format means by leaving out a turn or an offset.
    fn number(self, field: &str) -> f64 {
        self.0[field].as_f64().unwrap_or_default()
    }

    /// The first of these that is there.
    fn first(self, fields: [&str; 2]) -> f64 {
        fields.iter().find_map(|field| self.0[*field].as_f64()).unwrap_or_default()
    }

    fn point(self) -> Point {
        [self.number("x"), self.number("y")]
    }

    fn center(self) -> Point {
        Item(&self.0["center"]).point()
    }

    fn list(self, field: &str) -> impl Iterator<Item = Item<'a>> {
        self.0[field].as_array().into_iter().flatten().map(Item)
    }

    fn points(self, field: &str) -> Vec<Point> {
        self.list(field).map(Item::point).collect()
    }

    fn is_on(self, side: Side) -> bool {
        self.text("layer") == side.name() || self.list("layers").any(|layer| layer.0 == side.name())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Top,
    Bottom,
}

impl Side {
    fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }
}

// Flat shapes. A size of nothing gives an empty shape, which a union passes over.

fn placed([x, y]: Point, degrees: f64, child: Node) -> Node {
    let child = if degrees == 0.0 { child } else { Node::Rotate { deg: [0.0, 0.0, degrees], child: Box::new(child) } };
    Node::Translate { v: [x, y, 0.0], child: Box::new(child) }
}

fn circle(diameter: f64) -> Node {
    if diameter > 0.0 { Node::Circle { r: diameter / 2.0, frags: ROUND } } else { Node::Empty }
}

/// A rectangle with round corners. A radius of half its width makes a pill.
fn rectangle([width, height]: Point, radius: f64) -> Node {
    let radius = radius.min(width / 2.0).min(height / 2.0);
    if !(width > 0.0 && height > 0.0) {
        return Node::Empty;
    }
    if radius <= 0.0 {
        return Node::Square { size: [width, height], center: true };
    }
    let (x, y) = (width / 2.0 - radius, height / 2.0 - radius);
    let corners = [[x, y], [-x, y], [-x, -y], [x, -y]];
    Node::Hull(corners.map(|at| placed(at, 0.0, circle(radius * 2.0))).into())
}

fn polygon(points: Vec<Point>) -> Node {
    if points.len() < 3 { Node::Empty } else { Node::Polygon { points, paths: None } }
}

/// A line drawn with a round pen.
fn stroke(points: &[Point], width: f64) -> Vec<Node> {
    let line = |ends: &[Point]| Node::Hull(ends.iter().map(|end| placed(*end, 0.0, circle(width))).collect());
    points.windows(2).map(line).collect()
}

/// A ring whose sides may be arcs. `bulge` is the tangent of a quarter of the angle the arc turns.
fn ring(ring: Item<'_>) -> Node {
    let vertices: Vec<(Point, f64)> = ring.list("vertices").map(|v| (v.point(), v.number("bulge"))).collect();
    let mut points = Vec::new();
    for (index, (from, bulge)) in vertices.iter().enumerate() {
        points.push(*from);
        let Some((to, _)) = vertices.get((index + 1) % vertices.len()).filter(|_| *bulge != 0.0) else { continue };
        let (dx, dy) = (to[0] - from[0], to[1] - from[1]);
        let off = (1.0 - bulge * bulge) / (4.0 * bulge);
        let center = [(from[0] + to[0]) / 2.0 - dy * off, (from[1] + to[1]) / 2.0 + dx * off];
        let (x, y) = (from[0] - center[0], from[1] - center[1]);
        let sweep = 4.0 * bulge.atan();
        let steps = (sweep.abs() / std::f64::consts::TAU * ROUND.fn_).ceil();
        points.extend((1..steps as u32).map(|step| {
            let (sin, cos) = (sweep * f64::from(step) / steps).sin_cos();
            [center[0] + x * cos - y * sin, center[1] + x * sin + y * cos]
        }));
    }
    polygon(points)
}

/// The copper around a hole, or a pad.
fn pad(it: Item<'_>) -> Node {
    let corner = it.first(["corner_radius", "rect_border_radius"]);
    let size = [it.number("width"), it.number("height")];
    let turned = it.number("ccw_rotation");
    let at = it.point();
    match it.text("shape") {
        "circle" if it.text("type") == "pcb_smtpad" => placed(at, 0.0, circle(it.number("radius") * 2.0)),
        "circle" => placed(at, 0.0, circle(it.number("outer_diameter"))),
        "rect" | "rotated_rect" => placed(at, turned, rectangle(size, corner)),
        "pill" | "rotated_pill" if it.text("type") == "pcb_smtpad" => {
            placed(at, turned, rectangle(size, f64::INFINITY))
        }
        "oval" | "pill" => {
            placed(at, turned, rectangle([it.number("outer_width"), it.number("outer_height")], f64::INFINITY))
        }
        "polygon" => polygon(it.points("points")),
        "hole_with_polygon_pad" => placed(at, turned, polygon(it.points("pad_outline"))),
        // Every other shape is a hole in a rectangle.
        _ => {
            let size = [it.number("rect_pad_width"), it.number("rect_pad_height")];
            placed(at, it.number("rect_ccw_rotation"), rectangle(size, corner))
        }
    }
}

/// What a drill or a mill takes out, made smaller by `less` on every side.
fn hole(it: Item<'_>, less: f64) -> Node {
    let less = less * 2.0;
    let [x, y] = it.point();
    let at = [x + it.number("hole_offset_x"), y + it.number("hole_offset_y")];
    let across = it.number("hole_diameter");
    if it.text("hole_shape") == "square" {
        return placed(at, 0.0, rectangle([across - less, across - less], 0.0));
    }
    if across > 0.0 {
        return placed(at, 0.0, circle(across - less));
    }
    let size = [it.number("hole_width") - less, it.number("hole_height") - less];
    let round = if it.text("hole_shape") == "rect" { 0.0 } else { f64::INFINITY };
    placed(at, it.first(["hole_ccw_rotation", "ccw_rotation"]), rectangle(size, round))
}

fn cutout(it: Item<'_>) -> Vec<Node> {
    match it.text("shape") {
        "circle" => vec![placed(it.center(), 0.0, circle(it.number("radius") * 2.0))],
        "polygon" => vec![polygon(it.points("points"))],
        "path" => stroke(&it.points("route"), it.number("slot_width")),
        _ => {
            let size = [it.number("width"), it.number("height")];
            vec![placed(it.center(), it.number("rotation"), rectangle(size, it.number("corner_radius")))]
        }
    }
}

fn outline(board: Item<'_>) -> Node {
    let points = board.points("outline");
    if points.len() > 2 {
        return polygon(points);
    }
    placed(board.center(), 0.0, rectangle([board.number("width"), board.number("height")], 0.0))
}

/// The lines of a trace on one side. A wire ends where the next point is on another layer.
fn trace(it: Item<'_>, side: Side) -> Vec<Node> {
    let route: Vec<_> = it.list("route").collect();
    let wire = |point: &Item<'_>| point.text("route_type") == "wire" && point.is_on(side);
    let pairs = route.windows(2).filter(|pair| pair.iter().all(wire));
    pairs.flat_map(|pair| stroke(&[pair[0].point(), pair[1].point()], pair[0].number("width"))).collect()
}

fn pour(it: Item<'_>) -> Node {
    match it.text("shape") {
        "brep" => {
            let shape = Item(&it.0["brep_shape"]);
            let outer = ring(Item(&shape.0["outer_ring"]));
            Node::Difference(std::iter::once(outer).chain(shape.list("inner_rings").map(ring)).collect())
        }
        "polygon" => polygon(it.points("points")),
        _ => {
            let size = [it.number("width"), it.number("height")];
            placed(it.center(), it.number("rotation"), rectangle(size, 0.0))
        }
    }
}

fn ink(it: Item<'_>) -> Vec<Node> {
    let width = it.number("stroke_width");
    let ring = |whole: &dyn Fn(f64) -> Node| {
        let filled = it.0["is_filled"].as_bool() == Some(true);
        if filled { whole(0.0) } else { Node::Difference(vec![whole(width), whole(-width)]) }
    };
    match it.text("type") {
        "pcb_silkscreen_path" => stroke(&it.points("route"), width),
        "pcb_silkscreen_line" => {
            stroke(&[[it.number("x1"), it.number("y1")], [it.number("x2"), it.number("y2")]], width)
        }
        "pcb_silkscreen_circle" => {
            vec![placed(it.center(), 0.0, ring(&|more| circle(it.number("radius") * 2.0 + more)))]
        }
        "pcb_silkscreen_rect" => {
            let size = |more: f64| [it.number("width") + more, it.number("height") + more];
            let drawn = ring(&|more| rectangle(size(more), it.number("corner_radius")));
            vec![placed(it.center(), it.number("ccw_rotation"), drawn)]
        }
        _ => Vec::new(),
    }
}

fn raised(from: f64, height: f64, flat: Node) -> Node {
    let child = Node::LinearExtrude { height, center: false, twist: 0.0, scale: [1.0, 1.0], slices: 1, child: Box::new(flat) };
    Node::Translate { v: [0.0, 0.0, from], child: Box::new(child) }
}

/// `base` without `taken`, or nothing when there is no base.
fn without(base: Vec<Node>, taken: impl IntoIterator<Item = Node>) -> Option<Node> {
    (!base.is_empty()).then(|| Node::Difference(std::iter::once(Node::Union(base)).chain(taken).collect()))
}

/// A named colour or `#rrggbb`.
fn color(name: &str) -> Option<[f32; 3]> {
    Some(match name {
        "green" => GREEN,
        "red" => [0.55, 0.05, 0.05],
        "blue" => [0.03, 0.12, 0.42],
        "purple" => [0.27, 0.07, 0.42],
        "black" => [0.035, 0.035, 0.04],
        "white" => WHITE,
        "yellow" => [0.627, 0.514, 0.027],
        _ => {
            let bits = u32::from_str_radix(name.strip_prefix('#').filter(|hex| hex.len() == 6)?, 16).ok()?;
            [16, 8, 0].map(|shift| (bits >> shift & 0xFF) as f32 / 255.0)
        }
    })
}

/// Everything on the board, sorted by what it becomes.
struct Board<'a> {
    items: Vec<Item<'a>>,
    top: f64,
    parts: Vec<Part>,
    kept: &'a Arc<Kept>,
}

impl<'a> Board<'a> {
    fn of(&self, kinds: &'a [&'a str]) -> impl Iterator<Item = Item<'a>> {
        self.items.iter().copied().filter(move |it| kinds.contains(&it.text("type")))
    }

    /// `material` is a row of the table, or empty for the body of a component, which is made of many things.
    fn add(&mut self, name: &str, node: Node, transform: Matrix, [r, g, b]: [f32; 3], material: &str) {
        self.parts.push(Part {
            name: Some(format!("{ROOT}{name}").into()),
            within: None,
            recipe: Arc::new(Subtree::new(node, Arc::clone(self.kept))),
            transform,
            color: Some([r, g, b, 1.0]),
            finish: if [r, g, b] == GOLD { POLISHED } else { Finish::PLAIN },
            mode: DisplayMode::Solid,
            made_of: materials::material(material).map(MadeOf::from),
            // A board and what is on it are ordered.
            made: Some(PartWay::Bought),
            given: None,
            span: None,
        });
    }

    /// The board itself and what is printed on it.
    fn bare(&mut self, boards: &[Item<'a>], thickness: f64) {
        let holes: Vec<Node> = self
            .of(&["pcb_hole", "pcb_plated_hole", "pcb_via"])
            .map(|it| hole(it, 0.0))
            .chain(self.of(&["pcb_cutout"]).flat_map(cutout))
            .collect();
        let paint = |field: &str| boards.iter().find_map(|board| color(board.text(field)));
        let mask = paint("solder_mask_color").unwrap_or(GREEN);
        let outlines = Node::Union(boards.iter().map(|board| outline(*board)).collect());
        if let Some(flat) = without(vec![outlines.clone()], holes.iter().cloned()) {
            self.add("Board", raised(-self.top, thickness, flat), Matrix::IDENTITY, mask, "fr4");
        }

        let plated = &["pcb_plated_hole", "pcb_via"];
        let walls: Vec<Node> = self.of(plated).map(|it| hole(it, 0.0)).collect();
        if let Some(flat) = without(walls, self.of(plated).map(|it| hole(it, PLATING))) {
            self.add("Plating", raised(-self.top, thickness, flat), Matrix::IDENTITY, GOLD, "copper-c110");
        }

        for (side, word) in [(Side::Top, "top"), (Side::Bottom, "bottom")] {
            let on = move |it: &Item<'_>| it.is_on(side);
            let level = |height: f64| if side == Side::Top { self.top } else { -self.top - height };
            let covered = |it: &Item<'_>| it.0["is_covered_with_solder_mask"].as_bool() == Some(true);
            let (under, bare): (Vec<_>, Vec<_>) =
                self.of(&["pcb_smtpad", "pcb_plated_hole"]).filter(on).partition(covered);
            let pads: Vec<Node> = bare.into_iter().map(pad).collect();
            // The mask covers these, so they show as its colour, lighter over the copper.
            let vias = self.of(&["pcb_via"]).filter(on).map(|it| placed(it.point(), 0.0, circle(it.number("outer_diameter"))));
            let wires = self.of(&["pcb_trace"]).flat_map(|it| trace(it, side));
            let pours = self.of(&["pcb_copper_pour"]).filter(on).map(pour);
            let lines: Vec<Node> = wires.chain(pours).chain(vias).chain(under.into_iter().map(pad)).collect();
            let drawn: Vec<Node> = self
                .of(&["pcb_silkscreen_path", "pcb_silkscreen_line", "pcb_silkscreen_circle", "pcb_silkscreen_rect"])
                .filter(on)
                .flat_map(ink)
                .collect();

            let gone = || pads.iter().chain(&holes).cloned();
            let layers = [
                ("Traces", without(lines, gone()), COPPER, mask.map(|channel| channel + (1.0 - channel) * 0.12)),
                ("Markings", without(drawn, gone()), COPPER + INK, paint("silkscreen_color").unwrap_or(WHITE)),
                ("Pads", without(pads.clone(), holes.iter().cloned()), COPPER, GOLD),
            ];
            let layers = layers.map(|(name, flat, height, paint)| Some((name, raised(level(height), height, flat?), paint)));
            for (name, node, paint) in layers.into_iter().flatten() {
                let material = if name == "Markings" { "" } else { "copper-c110" };
                self.add(&format!("{name} {word}"), node, Matrix::IDENTITY, paint, material);
            }
        }
    }

    /// The bodies of the components, from the project's own models where it has them.
    fn components(&mut self, input: &Input<'_>, warnings: &mut Vec<String>) {
        let by = |kind: &'static str, id: &str| -> HashMap<&str, Item<'_>> {
            self.items.iter().filter(|it| it.text("type") == kind).map(|it| (it.text(id), *it)).collect()
        };
        let named = by("source_component", "source_component_id");
        let models = by("cad_component", "pcb_component_id");
        let mut pads: HashMap<&str, Vec<Item<'_>>> = HashMap::new();
        for it in self.of(&["pcb_smtpad", "pcb_plated_hole"]) {
            pads.entry(it.text("pcb_component_id")).or_default().push(it);
        }
        for component in self.of(&["pcb_component"]).collect::<Vec<_>>() {
            if component.0["do_not_place"].as_bool() == Some(true) {
                continue;
            }
            let id = component.text("pcb_component_id");
            let name = named.get(component.text("source_component_id")).map_or(id, |it| it.text("name"));
            let model = models.get(id);
            let paint = model.and_then(|it| color(it.text("color"))).unwrap_or(BODY);
            if let Some((node, transform)) = model.and_then(|it| file(*it, input, name, warnings)) {
                self.add(name, node, transform, paint, "");
                continue;
            }
            let Some((node, middle)) = body(component, pads.get(id).map_or(&[], Vec::as_slice), model) else { continue };
            let [x, y] = component.center();
            let bottom = component.is_on(Side::Bottom);
            let turned = Matrix::rotate([0.0, 0.0, component.number("rotation")]);
            let over = if bottom { Matrix::rotate([180.0, 0.0, 0.0]) } else { Matrix::IDENTITY };
            let lift = if bottom { -self.top - COPPER } else { self.top + COPPER };
            let inside = turned.then_inside(&Matrix::translate([middle[0], middle[1], 0.0]));
            self.add(name, node, Matrix::translate([x, y, lift]).then_inside(&inside).then_inside(&over), paint, "");
        }
    }
}

/// The model file a component names, when it is one of the project's.
fn file(it: Item<'_>, input: &Input<'_>, name: &str, warnings: &mut Vec<String>) -> Option<(Node, Matrix)> {
    for format in ["stl", "3mf", "obj"] {
        let url = it.text(&format!("model_{format}_url"));
        if url.is_empty() || url.contains("://") {
            continue;
        }
        let Some(data) = resolve(url, folder(input.path)).and_then(|path| input.files.read(&path)) else {
            warnings.push(format!("{name}: there is no file “{url}”"));
            continue;
        };
        let place = |field: &str| {
            let it = Item(&it.0[field]);
            [it.number("x"), it.number("y"), it.number("z")]
        };
        let unit = it.0["model_unit_to_mm_scale_factor"].as_f64().unwrap_or(1.0);
        let inner = Matrix::scale([unit; 3]).then_inside(&Matrix::translate(place("model_origin_position").map(|v| -v)));
        let at = Matrix::translate(place("position")).then_inside(&Matrix::rotate(place("rotation")));
        return Some((Node::Import { data: data.to_vec(), format: format.to_owned() }, at.then_inside(&inner)));
    }
    None
}

/// A plain body for a component, standing at zero, and the middle of it as the component sees it.
fn body(component: Item<'_>, pads: &[Item<'_>], model: Option<&Item<'_>>) -> Option<(Node, Point)> {
    let stand = |[width, depth, height]: [f64; 3]| {
        let node = Node::Cube { size: [width, depth, height], center: false };
        (width > 0.0 && depth > 0.0 && height > 0.0)
            .then(|| Node::Translate { v: [-width / 2.0, -depth / 2.0, 0.0], child: Box::new(node) })
    };
    if let Some(size) = model.map(|it| Item(&it.0["size"])).filter(|size| !size.0.is_null()) {
        return Some((stand([size.number("x"), size.number("y"), size.number("z")])?, [0.0; 2]));
    }
    // Without a model, the pads say how big it is: the body reaches their middles, and the leads
    // stick out over the rest.
    let turn = component.number("rotation");
    let (sin, cos) = (-turn).to_radians().sin_cos();
    let center = component.center();
    let (mut middles, mut edges) = ([[f64::MAX, f64::MIN]; 2], [[f64::MAX, f64::MIN]; 2]);
    for it in pads {
        let [x, y] = it.point();
        let (x, y) = (x - center[0], y - center[1]);
        let at = [x * cos - y * sin, x * sin + y * cos];
        let wide = ["width", "outer_width", "rect_pad_width", "outer_diameter"].map(|field| it.number(field));
        let high = ["height", "outer_height", "rect_pad_height", "outer_diameter"].map(|field| it.number(field));
        let largest = |sizes: [f64; 4]| sizes.into_iter().fold(it.number("radius") * 2.0, f64::max);
        let (wide, high) = (largest(wide), largest(high));
        let quarter = ((it.first(["ccw_rotation", "rect_ccw_rotation"]) - turn) / 90.0).round() as i64;
        let size = if quarter % 2 == 0 { [wide, high] } else { [high, wide] };
        for axis in 0..2 {
            let [low, top] = &mut middles[axis];
            (*low, *top) = (low.min(at[axis]), top.max(at[axis]));
            let [low, top] = &mut edges[axis];
            (*low, *top) = (low.min(at[axis] - size[axis] / 2.0), top.max(at[axis] + size[axis] / 2.0));
        }
    }
    if pads.is_empty() {
        return None;
    }
    let size = [0, 1].map(|axis| (middles[axis][1] - middles[axis][0]).max(0.65 * (edges[axis][1] - edges[axis][0])));
    let height = (size[0].min(size[1]) * 0.45).clamp(0.35, 1.6);
    Some((stand([size[0], size[1], height])?, edges.map(|[low, high]| (low + high) / 2.0)))
}

impl Kernel for Circuit {
    fn identity(&self) -> Identity {
        IDENTITY
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["circuit.json"]
    }

    fn parameters(&self, _text: &str) -> Vec<Parameter> {
        Vec::new()
    }

    fn plan(&self, input: &Input<'_>, _stop: &Stop) -> Result<Plan, EngineError> {
        let list: Vec<Value> = serde_json::from_str(&input.text()?)
            .map_err(|e| EngineError::Source { line: e.line() as u32, reason: format!("This is not a circuit: {e}") })?;
        let items: Vec<Item<'_>> = list.iter().map(Item).collect();
        let boards: Vec<Item<'_>> = items.iter().copied().filter(|it| it.text("type") == "pcb_board").collect();
        let Some(first) = boards.first() else {
            return Err(EngineError::Geometry { reason: "The circuit has no board".to_owned() });
        };
        let thickness = first.0["thickness"].as_f64().filter(|t| *t > 0.0).unwrap_or(1.6);
        let mut warnings = Vec::new();
        // Where things lie on the board says nothing of what it does.
        let wiring: Vec<&Value> = items.iter().filter(|it| it.text("type").starts_with("source_")).map(|it| it.0).collect();
        let circuits = serde_json::to_string(&wiring).into_iter().collect();
        let mut board = Board { items, top: thickness / 2.0, parts: Vec::new(), kept: &self.kept };
        board.bare(&boards, thickness);
        board.components(input, &mut warnings);
        Ok(Plan { parts: board.parts, warnings, circuits, ..Plan::default() })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        crate::usd::fused(&self.plan(input, stop)?, format, stop)
    }

    fn exact(&self, _input: &Input<'_>, _look: &mut dyn FnMut(&Skin) -> bool, _stop: &Stop) -> Result<ExactShape, EngineError> {
        Ok(ExactShape::None)
    }

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        crate::usd::measured(&*input.planner.plan_within(input.path, input.overrides, input.files, stop)?, &input.planner.contacts, depth, stop)
    }

    fn trim(&self, bytes: usize) {
        self.kept.trim(bytes);
    }

    fn clear(&self) {
        self.kept.clear();
    }
}
