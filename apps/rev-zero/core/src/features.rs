//! A part as a list of features, for a model too small to write OpenSCAD. Fixed code turns the list
//! (`rev0-features/1`) into a program in the house style, or says in sentences what is wrong with it.
//!
//! The features and their meaning come from the compiler in Prompt to Bench (MIT; its notice is in
//! `licences/`). Where a list can be read in two ways, this one takes the reading that leaves a usable
//! object, and refuses what would silently cut nothing.
//!
//! - A cut is measured from the middle of its body: from (0, 0) when the body is around it, and otherwise
//!   from the middle of its biggest solid. A handle then does not move the hole in a mug, and the
//!   holes in a lid follow the lid. Heights are measured from the ground, or from the bottom of a body
//!   that is off the ground.
//! - An outline keeps its own origin, so a silhouette drawn upwards from 0 and turned by 90° stands on
//!   the ground.
//! - A shell hollows the biggest box, cylinder, cone or outline of its body. Solids wholly inside that
//!   one stay, as posts and dividers; the rest of the hollow is kept clear.

use std::collections::{BTreeMap, HashSet};
use std::f64::consts::PI;
use std::fmt::Write;

use serde_json::Value;

const MARK: &str = "// rev0-features/1 ";
/// How far a cut reaches past the surface it opens.
const OVER: f64 = 0.01;
/// Copies of solids and cuts in one list. A phone has to fuse them all.
const MAXIMUM_COPIES: usize = 1_000;
const MAXIMUM_PROBLEMS: usize = 8;

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct FeatureModel {
    pub source: String,
    /// Pieces it should come apart into.
    pub bodies: u32,
}

#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq)]
pub enum FeatureError {
    #[error("{}", .problems.join("\n"))]
    Problems { problems: Vec<String> },
}

/// A feature list as OpenSCAD in the house style. Any text gives a model or sentences.
#[uniffi::export]
pub fn features_to_openscad(json: String) -> Result<FeatureModel, FeatureError> {
    compile(&json).map_err(|mut problems| {
        let more = problems.len().saturating_sub(MAXIMUM_PROBLEMS);
        if more > 0 {
            problems.truncate(MAXIMUM_PROBLEMS);
            problems.push(format!("And {more} more problems."));
        }
        FeatureError::Problems { problems }
    })
}

/// The list a model was made from, when its text is still exactly what that list compiles to.
#[uniffi::export]
pub fn features_of(source: String) -> Option<String> {
    let list = source.lines().next()?.strip_prefix(MARK)?;
    (compile(list).ok()?.source == source).then(|| list.to_owned())
}

/// The JSON schema of a feature list. The compiler checks lists against the same table.
#[uniffi::export]
pub fn features_schema() -> String {
    let mut out = String::new();
    LIST.schema(&mut out);
    out
}

// What a list may hold.

enum Form {
    Text,
    Number(f64, f64),
    Whole(u32, u32),
    OneOf(&'static [&'static str]),
    /// What an item is called, what it is, and how many there may be.
    Many(&'static str, &'static Form, usize, usize),
    Object(&'static [Field]),
    /// The key that names the kind, and the fields of each.
    Kinds(&'static str, &'static [(&'static str, &'static [Field])]),
}

struct Field {
    name: &'static str,
    form: &'static Form,
    in_schema: Need,
}

#[derive(Clone, Copy, PartialEq)]
enum Need {
    Required,
    /// Asked of a model, but plain enough to do without.
    Asked,
    Optional,
}

const fn required(name: &'static str, form: &'static Form) -> Field {
    Field { name, form, in_schema: Need::Required }
}
const fn asked(name: &'static str, form: &'static Form) -> Field {
    Field { name, form, in_schema: Need::Asked }
}
const fn optional(name: &'static str, form: &'static Form) -> Field {
    Field { name, form, in_schema: Need::Optional }
}

const SIZE: Form = Form::Number(0.1, 2_000.0);
/// May be nothing: the tip of a cone, or the spacing of a single row.
const LENGTH: Form = Form::Number(0.0, 2_000.0);
const PLACE: Form = Form::Number(-2_000.0, 2_000.0);
const TURN: Form = Form::Number(-360.0, 360.0);
const COUNT: Form = Form::Whole(1, 200);
const SIZE_2: Form = Form::Many("", &SIZE, 2, 2);
const SIZE_3: Form = Form::Many("", &SIZE, 3, 3);
const PLACE_2: Form = Form::Many("", &PLACE, 2, 2);
const PLACE_3: Form = Form::Many("", &PLACE, 3, 3);
const TURN_3: Form = Form::Many("", &TURN, 3, 3);
const OUTLINE: Form = Form::Many("", &PLACE_2, 3, 100);
const GRID: Form = Form::Object(&[
    required("nx", &COUNT),
    required("ny", &COUNT),
    asked("pitch_x", &LENGTH),
    asked("pitch_y", &LENGTH),
]);
const CIRCLE: Form = Form::Object(&[required("count", &COUNT), required("radius", &SIZE), optional("start_deg", &TURN)]);

const AT_2: Field = asked("at", &PLACE_2);
const AT_3: Field = asked("at", &PLACE_3);
const ROTATE: Field = optional("rotate", &TURN_3);
const IN_GRID: Field = optional("grid", &GRID);
const IN_CIRCLE: Field = optional("circle", &CIRCLE);
const DEPTH: Field = optional("depth", &SIZE);

const SOLID: Form = Form::Kinds(
    "shape",
    &[
        ("box", &[required("size", &SIZE_3), AT_3, ROTATE, IN_GRID, IN_CIRCLE]),
        ("cylinder", &[required("d", &SIZE), required("h", &SIZE), AT_3, ROTATE, IN_GRID, IN_CIRCLE]),
        (
            "cone",
            &[
                required("d_bottom", &LENGTH),
                required("d_top", &LENGTH),
                required("h", &SIZE),
                AT_3,
                ROTATE,
                IN_GRID,
                IN_CIRCLE,
            ],
        ),
        (
            "tube",
            &[
                required("d_outer", &SIZE),
                required("d_inner", &SIZE),
                required("h", &SIZE),
                AT_3,
                ROTATE,
                IN_GRID,
                IN_CIRCLE,
            ],
        ),
        ("revolve", &[required("profile", &OUTLINE), AT_3, ROTATE, IN_GRID, IN_CIRCLE]),
        ("extrude", &[required("outline", &OUTLINE), required("h", &SIZE), AT_3, ROTATE, IN_GRID, IN_CIRCLE]),
    ],
);
const CUT: Form = Form::Kinds(
    "cut",
    &[
        ("hole", &[required("d", &SIZE), DEPTH, AT_2, IN_GRID, IN_CIRCLE]),
        ("d_hole", &[required("d", &SIZE), required("flat", &SIZE), DEPTH, AT_2, IN_GRID, IN_CIRCLE]),
        (
            "slot",
            &[
                required("width", &SIZE),
                required("length", &SIZE),
                DEPTH,
                optional("angle", &TURN),
                AT_2,
                IN_GRID,
                IN_CIRCLE,
            ],
        ),
        ("pocket", &[required("size", &SIZE_2), DEPTH, AT_2, IN_GRID, IN_CIRCLE]),
        (
            "side_hole",
            &[
                required("d", &SIZE),
                required("axis", &Form::OneOf(&["x", "y"])),
                required("z", &PLACE),
                AT_2,
                IN_GRID,
                IN_CIRCLE,
            ],
        ),
        ("box", &[required("size", &SIZE_3), AT_3, IN_GRID, IN_CIRCLE]),
        (
            "ring_groove",
            &[required("d_outer", &SIZE), required("depth", &SIZE), required("width", &SIZE), required("z", &PLACE), AT_2],
        ),
        ("shell", &[required("wall", &SIZE), required("open", &Form::OneOf(&["top", "bottom", "none"]))]),
    ],
);
const COLOURS: [(&str, &str); 8] = [
    ("blue", "#3D7DD8"),
    ("orange", "#F08A3C"),
    ("green", "#4FA66A"),
    ("yellow", "#F2C744"),
    ("red", "#D64B45"),
    ("grey", "#8E959C"),
    ("white", "#F2F2EE"),
    ("black", "#2B2D30"),
];
const BODY: Form = Form::Object(&[
    required("name", &Form::Text),
    optional("colour", &Form::OneOf(&["blue", "orange", "green", "yellow", "red", "grey", "white", "black"])),
    required("solids", &Form::Many("solid", &SOLID, 1, 16)),
    asked("cuts", &Form::Many("cut", &CUT, 0, 32)),
]);
const LIST: Form = Form::Object(&[
    required("name", &Form::Text),
    required("size", &SIZE_3),
    required("bodies", &Form::Many("body", &BODY, 1, 8)),
]);

impl Form {
    fn schema(&self, out: &mut String) {
        match self {
            Self::Text => out.push_str(r#"{"type":"string"}"#),
            // The grammar downloaded models are held to (XGrammar 0.1.30) lets 0.1 as a bound also be written "0,1", which
            // is another number in the list. So the bound is whole here, and `check` refuses what is too small.
            Self::Number(min, max) => {
                let min = min.floor();
                put(out, format_args!(r#"{{"type":"number","minimum":{min},"maximum":{max}}}"#));
            }
            Self::Whole(min, max) => put(out, format_args!(r#"{{"type":"integer","minimum":{min},"maximum":{max}}}"#)),
            Self::OneOf(options) => put(out, format_args!(r#"{{"type":"string","enum":{options:?}}}"#)),
            Self::Many(_, item, least, most) => {
                out.push_str(r#"{"type":"array","items":"#);
                item.schema(out);
                put(out, format_args!(r#","minItems":{least},"maxItems":{most}}}"#));
            }
            Self::Object(fields) => object_schema(None, fields, out),
            Self::Kinds(key, kinds) => {
                out.push_str(r#"{"anyOf":["#);
                for (index, (kind, fields)) in kinds.iter().enumerate() {
                    out.push_str(if index > 0 { "," } else { "" });
                    object_schema(Some((key, kind)), fields, out);
                }
                out.push_str("]}");
            }
        }
    }

    /// Say what is wrong with `value`. `place` is the feature it is in and `field` its name there.
    fn check(&self, value: &Value, place: &str, field: &str, problems: &mut Vec<String>) {
        let mut fault = |text: String| problems.push(if place.is_empty() { text } else { format!("{place}: {text}") });
        let named = match field {
            "" if place.is_empty() => "The list",
            "" => "it",
            _ => field,
        };
        match self {
            Self::Text if value.is_string() => {}
            Self::Text => fault(format!("{named} must be text.")),
            Self::Number(min, max) => match value.as_f64() {
                Some(number) if (*min..=*max).contains(&number) => {}
                Some(number) if number.abs() < 1e9 => fault(format!("{named} is {number}; it must be from {min} to {max}.")),
                _ => fault(format!("{named} must be a number from {min} to {max}.")),
            },
            Self::Whole(min, max) => match value.as_f64() {
                Some(number) if number.fract() == 0.0 && (f64::from(*min)..=f64::from(*max)).contains(&number) => {}
                _ => fault(format!("{named} must be a whole number from {min} to {max}.")),
            },
            Self::OneOf(options) => {
                if !value.as_str().is_some_and(|text| options.contains(&text)) {
                    fault(format!("{named} must be one of {}.", options.join(", ")));
                }
            }
            Self::Many(called, item, least, most) => {
                let Some(items) = value.as_array() else {
                    return fault(format!("{named} must be a list."));
                };
                if !(*least..=*most).contains(&items.len()) {
                    let wanted = if least == most { least.to_string() } else { format!("{least} to {most}") };
                    return fault(format!("{named} has {} items; it needs {wanted}.", items.len()));
                }
                for (index, value) in items.iter().enumerate() {
                    let number = index + 1;
                    match (*called, place) {
                        ("", _) => item.check(value, place, &format!("{named} item {number}"), problems),
                        ("body", _) => item.check(value, &format!("Body {number}"), "", problems),
                        _ => item.check(value, &format!("{place}, {called} {number}"), "", problems),
                    }
                }
            }
            Self::Object(fields) => match value.as_object() {
                Some(_) => check_fields(None, named, fields, value, place, field, problems),
                None => fault(format!("{named} must be an object.")),
            },
            Self::Kinds(key, kinds) => {
                let kind = value.get(key).and_then(Value::as_str);
                match kinds.iter().find(|(name, _)| Some(*name) == kind) {
                    Some((name, fields)) => {
                        let article = if name.starts_with('e') { "an" } else { "a" };
                        check_fields(Some(key), &format!("{article} {name}"), fields, value, place, field, problems);
                    }
                    None => {
                        let names: Vec<&str> = kinds.iter().map(|(name, _)| *name).collect();
                        fault(format!("{key} must be one of {}.", names.join(", ")));
                    }
                }
            }
        }
    }
}

fn check_fields(
    key: Option<&str>,
    owner: &str,
    fields: &[Field],
    value: &Value,
    place: &str,
    path: &str,
    problems: &mut Vec<String>,
) {
    let before = if place.is_empty() { String::new() } else { format!("{place}: ") };
        for field in fields {
        match given(value, field.name) {
            Some(value) => {
                let name = if path.is_empty() { field.name.to_owned() } else { format!("{path} {}", field.name) };
                field.form.check(value, place, &name, problems);
            }
            None if field.in_schema == Need::Required => problems.push(format!("{before}{owner} needs {}.", field.name)),
            None => {}
        }
    }
    // A misspelt depth would cut right through, so nothing is passed over.
    for (name, value) in value.as_object().into_iter().flatten() {
        // The instruction gives every cut an "at", and a shell has no use for one.
        let is_spare = value.is_null() || Some(name.as_str()) == key || (owner == "a shell" && name == "at");
        if !is_spare && !fields.iter().any(|field| field.name == name) {
            let names: Vec<&str> = fields.iter().map(|field| field.name).collect();
            let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
            problems.push(format!("{before}{owner} has no {name}. It has {}.", names.join(", ")));
        }
    }
}

fn object_schema(kind: Option<(&str, &str)>, fields: &[Field], out: &mut String) {
    out.push_str(r#"{"type":"object","properties":{"#);
    let mut needed: Vec<&str> = Vec::new();
    if let Some((key, kind)) = kind {
        put(out, format_args!(r#""{key}":{{"const":"{kind}"}},"#));
        needed.push(key);
    }
    for (index, field) in fields.iter().enumerate() {
        put(out, format_args!(r#"{}"{}":"#, if index > 0 { "," } else { "" }, field.name));
        field.form.schema(out);
    }
    needed.extend(fields.iter().filter(|field| field.in_schema != Need::Optional).map(|field| field.name));
    put(out, format_args!(r#"}},"required":{needed:?}}}"#));
}

/// Writing to a `String` cannot fail.
fn put(out: &mut String, text: std::fmt::Arguments<'_>) {
    let _ = out.write_fmt(text);
}

/// Compact JSON with sorted keys, plain numbers and no nulls: one text for one list.
fn canonical(value: &Value, out: &mut String) {
    match value {
        // `+ 0.0` turns -0 into 0.
        Value::Number(number) => put(out, format_args!("{}", number.as_f64().unwrap_or_default() + 0.0)),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                out.push_str(if index > 0 { "," } else { "" });
                canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(fields) => {
            let fields: BTreeMap<&String, &Value> = fields.iter().filter(|(_, value)| !value.is_null()).collect();
            out.push('{');
            for (index, (name, value)) in fields.into_iter().enumerate() {
                put(out, format_args!("{}{}:", if index > 0 { "," } else { "" }, Value::from(name.as_str())));
                canonical(value, out);
            }
            out.push('}');
        }
        Value::Null | Value::Bool(_) | Value::String(_) => put(out, format_args!("{value}")),
    }
}

// Reading a list that passed the check. What is missing is 0.

/// A field, unless it is missing or null.
fn given<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    value.get(name).filter(|value| !value.is_null())
}

fn number(value: &Value, name: &str) -> f64 {
    value.get(name).and_then(Value::as_f64).unwrap_or_default()
}

fn numbers<const N: usize>(value: Option<&Value>) -> [f64; N] {
    std::array::from_fn(|index| value.and_then(|value| value.get(index)).and_then(Value::as_f64).unwrap_or_default())
}

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    value.get(name).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(value: &'a Value, name: &str) -> &'a [Value] {
    value.get(name).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

// Shapes and where they stand.

type Point = [f64; 3];

#[derive(Clone)]
enum Shape {
    Box(Point),
    /// Diameters at the bottom and the top, and the height. A cylinder has the same twice.
    Cone(f64, f64, f64),
    /// Outer and inner diameter, and the height.
    Tube(f64, f64, f64),
    Revolve(Vec<[f64; 2]>),
    /// An outline, how far its edge moves inwards, and the height.
    Extrude(Vec<[f64; 2]>, f64, f64),
    /// Diameter, depth of the flat side, and height.
    DHole(f64, f64, f64),
    /// Width, length and height.
    Slot(f64, f64, f64),
    /// A cylinder lying along X or Y, centred: diameter and length.
    Rod(char, f64, f64),
}

#[derive(Clone)]
enum Array {
    None,
    Grid { count: [usize; 2], pitch: [f64; 2] },
    Circle { count: usize, radius: f64, start: f64 },
}

#[derive(Clone)]
struct Piece {
    shape: Shape,
    at: Point,
    turn: Point,
    array: Array,
}

#[derive(Clone, Copy)]
struct Bounds {
    min: Point,
    max: Point,
}

impl Bounds {
    const NOTHING: Self = Self { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3] };

    fn with(self, other: Self) -> Self {
        Self {
            min: std::array::from_fn(|axis| self.min[axis].min(other.min[axis])),
            max: std::array::from_fn(|axis| self.max[axis].max(other.max[axis])),
        }
    }

    fn overlaps(&self, other: &Self, axes: std::ops::Range<usize>) -> bool {
        axes.into_iter().all(|axis| self.min[axis] < other.max[axis] - 1e-6 && other.min[axis] < self.max[axis] - 1e-6)
    }
}

/// OpenSCAD's order: about X, then Y, then Z.
fn rotation([x, y, z]: Point) -> [Point; 3] {
    let ((sx, cx), (sy, cy), (sz, cz)) =
        (x.to_radians().sin_cos(), y.to_radians().sin_cos(), z.to_radians().sin_cos());
    [
        [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
        [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
        [-sy, cy * sx, cy * cx],
    ]
}

impl Array {
    fn read(value: &Value) -> Self {
        if let Some(grid) = given(value, "grid") {
            Self::Grid {
                count: [number(grid, "nx") as usize, number(grid, "ny") as usize],
                pitch: [number(grid, "pitch_x"), number(grid, "pitch_y")],
            }
        } else if let Some(circle) = given(value, "circle") {
            Self::Circle {
                count: number(circle, "count") as usize,
                radius: number(circle, "radius"),
                start: number(circle, "start_deg"),
            }
        } else {
            Self::None
        }
    }

    fn count(&self) -> usize {
        match self {
            Self::None => 1,
            Self::Grid { count, .. } => count[0] * count[1],
            Self::Circle { count, .. } => *count,
        }
    }

    /// Where each copy stands from the middle, and how far it is turned.
    fn copies(&self) -> Vec<([f64; 2], f64)> {
        match self {
            Self::None => vec![([0.0; 2], 0.0)],
            Self::Grid { count: [nx, ny], pitch } => {
                let along = |index: usize, count: usize, pitch: f64| (index as f64 - (count - 1) as f64 / 2.0) * pitch;
                (0..nx * ny)
                    .map(|i| ([along(i % nx, *nx, pitch[0]), along(i / nx, *ny, pitch[1])], 0.0))
                    .collect()
            }
            Self::Circle { count, radius, start } => (0..*count)
                .map(|index| {
                    let degrees = start + 360.0 * index as f64 / *count as f64;
                    let (sin, cos) = degrees.to_radians().sin_cos();
                    ([radius * cos, radius * sin], degrees)
                })
                .collect(),
        }
    }
}

impl Shape {
    /// Discs, flat in the shape's own X and Y, whose outline holds the shape: a centre and a radius.
    fn discs(&self) -> Vec<(Point, f64)> {
        let corners = |x: f64, y: f64, h: f64| {
            (0..8)
                .map(|i| {
                    let side = |bit: usize| if i >> bit & 1 == 0 { -0.5 } else { 0.5 };
                    ([x * side(0), y * side(1), h * (side(2) + 0.5)], 0.0)
                })
                .collect()
        };
        match self {
            Self::Box([x, y, z]) => corners(*x, *y, *z),
            Self::Cone(bottom, top, h) => vec![([0.0; 3], bottom / 2.0), ([0.0, 0.0, *h], top / 2.0)],
            Self::Tube(d, _, h) | Self::DHole(d, _, h) => vec![([0.0; 3], d / 2.0), ([0.0, 0.0, *h], d / 2.0)],
            Self::Revolve(profile) => profile.iter().map(|[r, z]| ([0.0, 0.0, *z], *r)).collect(),
            Self::Extrude(outline, _, h) => {
                outline.iter().flat_map(|[x, y]| [([*x, *y, 0.0], 0.0), ([*x, *y, *h], 0.0)]).collect()
            }
            Self::Slot(width, length, h) => corners(*length, *width, *h),
            Self::Rod(axis, d, length) => {
                let (x, y) = if *axis == 'x' { (*length, *d) } else { (*d, *length) };
                let mut found: Vec<(Point, f64)> = corners(x, y, *d);
                found.iter_mut().for_each(|(point, _)| point[2] -= d / 2.0);
                found
            }
        }
    }

    fn volume(&self) -> f64 {
        match self {
            Self::Box([x, y, z]) => x * y * z,
            Self::Cone(a, b, h) => PI * h / 12.0 * (a * a + a * b + b * b),
            Self::Tube(outer, inner, h) => PI * h / 4.0 * (outer * outer - inner * inner),
            // Pappus, for a thin slice between each edge and the axis.
            Self::Revolve(profile) => edges(profile)
                .map(|(a, b)| PI / 3.0 * (b[1] - a[1]) * (a[0] * a[0] + a[0] * b[0] + b[0] * b[0]))
                .sum::<f64>()
                .abs(),
            Self::Extrude(outline, _, h) => area(outline).abs() * h,
            Self::DHole(..) | Self::Slot(..) | Self::Rod(..) => 0.0,
        }
    }

    fn openscad(&self) -> String {
        match self {
            Self::Box([x, y, z]) => {
                format!("translate({}) cube({});", vector(&[-x / 2.0, -y / 2.0, 0.0]), vector(&[*x, *y, *z]))
            }
            Self::Cone(bottom, top, h) if bottom == top => format!("cylinder(d = {}, h = {});", n(*bottom), n(*h)),
            Self::Cone(bottom, top, h) => format!("cylinder(d1 = {}, d2 = {}, h = {});", n(*bottom), n(*top), n(*h)),
            Self::Tube(outer, inner, h) => block(
                "difference()",
                vec![
                    format!("cylinder(d = {}, h = {});", n(*outer), n(*h)),
                    format!("translate([0, 0, {}]) cylinder(d = {}, h = {});", n(-OVER), n(*inner), n(h + 2.0 * OVER)),
                ],
            ),
            Self::Revolve(profile) => format!("rotate_extrude() polygon({});", points(profile)),
            Self::Extrude(outline, inset, h) => {
                let inset = if *inset > 0.0 { format!("offset(delta = {}) ", n(-inset)) } else { String::new() };
                format!("linear_extrude(height = {}) {inset}polygon({});", n(*h), points(outline))
            }
            Self::DHole(d, flat, h) => block(
                "difference()",
                vec![
                    format!("cylinder(d = {}, h = {});", n(*d), n(*h)),
                    format!(
                        "translate({}) cube({});",
                        vector(&[d / 2.0 - flat, -d, -1.0]),
                        vector(&[*d, 2.0 * d, h + 2.0])
                    ),
                ],
            ),
            Self::Slot(width, length, h) => {
                let ends = (length - width) / 2.0;
                format!(
                    "hull() for (x = [{}, {}]) translate([x, 0, 0]) cylinder(d = {}, h = {});",
                    n(-ends),
                    n(ends),
                    n(*width),
                    n(*h)
                )
            }
            Self::Rod(axis, d, length) => {
                let turn = if *axis == 'x' { "[0, 90, 0]" } else { "[90, 0, 0]" };
                format!("rotate({turn}) cylinder(d = {}, h = {}, center = true);", n(*d), n(*length))
            }
        }
    }
}

impl Piece {
    fn read(value: &Value, shape: Shape) -> Self {
        let at = numbers(value.get("at"));
        Self { shape, at, turn: numbers(value.get("rotate")), array: Array::read(value) }
    }

    /// The box around each copy.
    fn boxes(&self) -> Vec<Bounds> {
        let discs = self.shape.discs();
        self.array
            .copies()
            .into_iter()
            .map(|([x, y], degrees)| {
                let rows = rotation(self.turn);
                let around = rotation([0.0, 0.0, degrees]);
                let rows: [Point; 3] =
                    around.map(|row| std::array::from_fn(|k| (0..3).map(|j| row[j] * rows[j][k]).sum()));
                let place = [self.at[0] + x, self.at[1] + y, self.at[2]];
                discs.iter().fold(Bounds::NOTHING, |found, (center, radius)| {
                    let middle: Point =
                        std::array::from_fn(|i| place[i] + (0..3).map(|k| rows[i][k] * center[k]).sum::<f64>());
                    let reach: Point = std::array::from_fn(|i| radius * rows[i][0].hypot(rows[i][1]));
                    found.with(Bounds {
                        min: std::array::from_fn(|i| middle[i] - reach[i]),
                        max: std::array::from_fn(|i| middle[i] + reach[i]),
                    })
                })
            })
            .collect()
    }

    fn bounds(&self) -> Bounds {
        self.boxes().into_iter().fold(Bounds::NOTHING, Bounds::with)
    }

    fn is_upright(&self) -> bool {
        self.turn[0] == 0.0 && self.turn[1] == 0.0
    }

    fn openscad(&self) -> String {
        let [x, y, z] = self.at;
        let turn = if self.turn == [0.0; 3] { String::new() } else { format!("rotate({}) ", vector(&self.turn)) };
        let place = |at: Point| if at == [0.0; 3] { String::new() } else { format!("translate({}) ", vector(&at)) };
        let shape = self.shape.openscad();
        match &self.array {
            Array::None => format!("{}{turn}{shape}", place(self.at)),
            Array::Grid { count, pitch } => {
                let along = |name: &str, middle: f64, count: usize, pitch: f64| {
                    let start = middle - (count - 1) as f64 / 2.0 * pitch;
                    if count == 1 { n(start) } else { format!("{} + {name} * {}", n(start), n(pitch)) }
                };
                format!(
                    "for (i = [0:{}], j = [0:{}]) translate([{}, {}, {}]) {turn}{shape}",
                    count[0] - 1,
                    count[1] - 1,
                    along("i", x, count[0], pitch[0]),
                    along("j", y, count[1], pitch[1]),
                    n(z)
                )
            }
            Array::Circle { count, radius, start } => format!(
                "{}for (i = [0:{}]) rotate([0, 0, {} + i * 360 / {count}]) translate([{}, 0, 0]) {turn}{shape}",
                place(self.at),
                count - 1,
                n(*start),
                n(*radius)
            ),
        }
    }
}

fn edges(outline: &[[f64; 2]]) -> impl Iterator<Item = ([f64; 2], [f64; 2])> {
    outline.iter().copied().zip(outline.iter().copied().cycle().skip(1))
}

fn area(outline: &[[f64; 2]]) -> f64 {
    edges(outline).map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0
}

/// The points of an outline without repeats, or what is wrong with it.
fn outline(value: Option<&Value>, name: &str) -> Result<Vec<[f64; 2]>, String> {
    let mut points: Vec<[f64; 2]> =
        value.and_then(Value::as_array).into_iter().flatten().map(|point| numbers(Some(point))).collect();
    points.dedup();
    // Many close an outline by repeating its first point.
    if points.len() > 1 && points.first() == points.last() {
        points.pop();
    }
    if points.len() < 3 || area(&points).abs() < 0.01 {
        return Err(format!("its {name} encloses nothing. List the corners in order around the shape."));
    }
    let side = |a: [f64; 2], b: [f64; 2], p: [f64; 2]| {
        let turn = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        if turn.abs() < 1e-9 { 0 } else if turn > 0.0 { 1 } else { -1 }
    };
    let holds = |a: [f64; 2], b: [f64; 2], p: [f64; 2]| {
        (0..2).all(|axis| a[axis].min(b[axis]) <= p[axis] && p[axis] <= a[axis].max(b[axis]))
    };
    let sides: Vec<_> = edges(&points).collect();
    for (i, &(a, b)) in sides.iter().enumerate() {
        for (j, &(c, d)) in sides.iter().enumerate().skip(i + 1) {
            let (from_ab, from_cd) = ((side(a, b, c), side(a, b, d)), (side(c, d, a), side(c, d, b)));
            let is_next = j == i + 1 || (i == 0 && j == sides.len() - 1);
            let crosses = if is_next {
                // Neighbours share a corner. They may only not double back.
                let (far, near) = if j == i + 1 { (d, a) } else { (c, b) };
                from_ab == (0, 0) && (holds(a, b, far) || holds(c, d, near))
            } else {
                (from_ab.0 != from_ab.1 && from_cd.0 != from_cd.1)
                    || (from_ab.0 == 0 && holds(a, b, c))
                    || (from_ab.1 == 0 && holds(a, b, d))
                    || (from_cd.0 == 0 && holds(c, d, a))
                    || (from_cd.1 == 0 && holds(c, d, b))
            };
            if crosses {
                return Err(format!(
                    "its {name} crosses or touches itself between corner {} and corner {}. List the corners in order around the shape.",
                    i + 1,
                    j + 1
                ));
            }
        }
    }
    Ok(points)
}

// Text.

/// A number as OpenSCAD, to a ten-thousandth.
fn n(value: f64) -> String {
    ((value * 10_000.0).round() / 10_000.0 + 0.0).to_string()
}

fn vector(values: &[f64]) -> String {
    format!("[{}]", values.iter().map(|value| n(*value)).collect::<Vec<_>>().join(", "))
}

fn points(outline: &[[f64; 2]]) -> String {
    format!("[{}]", outline.iter().map(|point| vector(point)).collect::<Vec<_>>().join(", "))
}

/// Statements under one operation. A single one needs none.
fn block(operation: &str, mut statements: Vec<String>) -> String {
    if statements.len() == 1 {
        return statements.pop().unwrap_or_default();
    }
    format!("{operation} {{\n{}\n}}", indent(&statements.join("\n")))
}

fn indent(text: &str) -> String {
    text.lines().map(|line| format!("  {line}")).collect::<Vec<_>>().join("\n")
}

/// Names a module must not take: it would replace what the program is made with.
const TAKEN: &str = " assert circle color cube cylinder difference each echo else false for function hull if import \
    include intersection intersection_for let linear_extrude minkowski mirror module multmatrix offset polygon \
    polyhedron projection render resize rotate rotate_extrude scale sphere square surface text translate true undef \
    union use children group ";

/// A module name from what the model called the body.
fn module(name: &str, index: usize, used: &mut HashSet<String>) -> String {
    let words: Vec<String> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    let mut name: String = words.join("_").chars().take(40).collect();
    if name.is_empty() {
        name = format!("body_{}", index + 1);
    } else if name.starts_with(|c: char| c.is_ascii_digit()) {
        name.insert_str(0, "body_");
    } else if TAKEN.contains(&format!(" {name} ")) {
        name.push_str("_body");
    }
    let mut number = 1;
    let mut unique = name.clone();
    while !used.insert(unique.clone()) {
        number += 1;
        unique = format!("{name}_{number}");
    }
    unique
}

// The compiler.

fn compile(json: &str) -> Result<FeatureModel, Vec<String>> {
    let list: Value = serde_json::from_str(json).map_err(|error| vec![format!("The list is not JSON: {error}.")])?;
    let mut problems = Vec::new();
    LIST.check(&list, "", "", &mut problems);
    if !problems.is_empty() {
        return Err(problems);
    }
    let bodies = items(&list, "bodies");
    let copies: usize = bodies
        .iter()
        .flat_map(|body| items(body, "solids").iter().chain(items(body, "cuts")))
        .map(|feature| Array::read(feature).count())
        .sum();
    if copies > MAXIMUM_COPIES {
        return Err(vec![format!("The list has {copies} copies of solids and cuts; {MAXIMUM_COPIES} is the most.")]);
    }

    let mut source = MARK.to_owned();
    canonical(&list, &mut source);
    source.push_str("\n$fn = 64;\n");
    let mut calls = String::new();
    let mut used = HashSet::new();
    for (index, body) in bodies.iter().enumerate() {
        let name = module(text(body, "name"), index, &mut used);
        let colour = COLOURS.iter().find(|(name, _)| *name == text(body, "colour")).unwrap_or(&COLOURS[index % 8]).1;
        let code = compile_body(body, &format!("Body {}", index + 1), &mut problems);
        put(&mut source, format_args!("\nmodule {name}() {{\n{}\n}}\n", indent(&code)));
        put(&mut calls, format_args!("color(\"{colour}\") {name}();\n"));
    }
    source.push('\n');
    source.push_str(&calls);
    if problems.is_empty() { Ok(FeatureModel { source, bodies: bodies.len() as u32 }) } else { Err(problems) }
}

fn compile_body(body: &Value, place: &str, problems: &mut Vec<String>) -> String {
    let faults = problems.len();
    let mut solids = Vec::new();
    for (index, solid) in items(body, "solids").iter().enumerate() {
        let found = check_array(solid).and_then(|()| read_solid(solid));
        match found {
            Ok(shape) => solids.push(Piece::read(solid, shape)),
            Err(text) => problems.push(format!("{place}, solid {}: {text}", index + 1)),
        }
    }
    let Some(biggest) = biggest(&solids, |_| true).filter(|_| problems.len() == faults) else {
        return String::new();
    };
    let whole = solids.iter().map(Piece::bounds).fold(Bounds::NOTHING, Bounds::with);
    // (0, 0) at a corner is the mark of a box placed by its corner, with its cuts still meant from its middle.
    let has_zero = |slack: f64| (0..2).filter(|axis| whole.min[*axis] < slack && whole.max[*axis] > -slack).count();
    let is_centred = solids.iter().any(|solid| solid.at[0] == 0.0 && solid.at[1] == 0.0)
        || (has_zero(OVER) == 2 && has_zero(-OVER) > 0);
    let around = biggest.bounds();
    let middle: [f64; 2] = std::array::from_fn(|axis| {
        let (low, at, high) = (around.min[axis], biggest.at[axis], around.max[axis]);
        // An outline drawn from its corner, or a solid tipped over, stands at its edge.
        let is_within = low + OVER < at && at < high - OVER;
        if is_centred { 0.0 } else if is_within { at } else { (low + high) / 2.0 }
    });
    let frame = Frame { whole, origin: [middle[0], middle[1], whole.min[2].max(0.0)] };

    let boxes: Vec<Bounds> = solids.iter().flat_map(Piece::boxes).collect();
    let mut cuts = Vec::new();
    let mut shell = None;
    for (index, cut) in items(body, "cuts").iter().enumerate() {
        let found = check_array(cut).and_then(|()| {
            if text(cut, "cut") != "shell" {
                let piece = frame.cut(cut, &solids)?;
                frame.meets(&piece, given(cut, "depth").is_some(), &boxes)?;
                cuts.push(piece.openscad());
            } else if shell.is_some() {
                return Err("a body has one shell at most.".to_owned());
            } else {
                shell = Some(hollow(&solids, number(cut, "wall"), text(cut, "open"))?);
            }
            Ok(())
        });
        if let Err(text) = found {
            problems.push(format!("{place}, cut {}: {text}", index + 1));
        }
    }

    let code = |pieces: &[&Piece]| pieces.iter().map(|piece| piece.openscad()).collect::<Vec<_>>();
    let mut solid = match &shell {
        None => block("union()", code(&solids.iter().collect::<Vec<_>>())),
        Some(shell) => {
            let (kept, outer): (Vec<_>, Vec<_>) =
                solids.iter().enumerate().partition(|(index, _)| shell.kept.contains(index));
            let pieces = |list: Vec<(usize, &Piece)>| {
                list.into_iter().map(|(_, piece)| piece.openscad()).collect::<Vec<String>>()
            };
            let mut hollowed = vec![block("union()", pieces(outer))];
            hollowed.extend(code(&shell.space.iter().collect::<Vec<_>>()));
            let mut joined = vec![block("difference()", hollowed)];
            joined.extend(pieces(kept));
            block("union()", joined)
        }
    };
    if !cuts.is_empty() {
        cuts.insert(0, solid);
        solid = block("difference()", cuts);
    }
    solid
}

fn check_array(feature: &Value) -> Result<(), String> {
    match (given(feature, "grid"), given(feature, "circle")) {
        (Some(_), Some(_)) => Err("it has both grid and circle; use one.".to_owned()),
        (Some(grid), None) => {
            for (count, pitch) in [("nx", "pitch_x"), ("ny", "pitch_y")] {
                if number(grid, count) > 1.0 && number(grid, pitch) == 0.0 {
                    return Err(format!("grid {pitch} is 0, so its copies are in one place."));
                }
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn read_solid(solid: &Value) -> Result<Shape, String> {
    let get = |name| number(solid, name);
    Ok(match text(solid, "shape") {
        "box" => Shape::Box(numbers(solid.get("size"))),
        "cylinder" => Shape::Cone(get("d"), get("d"), get("h")),
        "cone" => {
            if get("d_bottom").max(get("d_top")) < 0.1 {
                return Err("a cone needs d_bottom or d_top greater than 0.".to_owned());
            }
            Shape::Cone(get("d_bottom"), get("d_top"), get("h"))
        }
        "tube" => {
            if get("d_inner") > get("d_outer") - 0.1 {
                return Err("a tube needs d_inner smaller than d_outer.".to_owned());
            }
            Shape::Tube(get("d_outer"), get("d_inner"), get("h"))
        }
        "revolve" => {
            let profile = outline(solid.get("profile"), "profile")?;
            if profile.iter().any(|point| point[0] < 0.0) {
                return Err("a revolve needs every r in its profile to be 0 or more.".to_owned());
            }
            Shape::Revolve(profile)
        }
        _ => Shape::Extrude(outline(solid.get("outline"), "outline")?, 0.0, get("h")),
    })
}

fn biggest(solids: &[Piece], fits: impl Fn(&Piece) -> bool) -> Option<&Piece> {
    // The first of equals.
    solids.iter().filter(|solid| fits(solid)).fold(None, |best: Option<&Piece>, solid| match best {
        Some(best) if best.shape.volume() >= solid.shape.volume() => Some(best),
        _ => Some(solid),
    })
}

/// What the cuts of a body are measured from.
struct Frame {
    whole: Bounds,
    origin: Point,
}

impl Frame {
    fn cut(&self, cut: &Value, solids: &[Piece]) -> Result<Piece, String> {
        let get = |name| number(cut, name);
        let (bottom, top) = (self.whole.min[2], self.whole.max[2]);
        // From `low`, up through the top of the body.
        let depth = given(cut, "depth").and_then(Value::as_f64).unwrap_or(f64::INFINITY);
        let low = if depth >= top - bottom - OVER { bottom - OVER } else { top - depth };
        let h = top + OVER - low;
        let [x, y, z]: Point = numbers(cut.get("at"));
        let mut at = [self.origin[0] + x, self.origin[1] + y, low];
        let mut turn = [0.0; 3];
        let array = Array::read(cut);
        let shape = match text(cut, "cut") {
            "hole" => Shape::Cone(get("d"), get("d"), h),
            "d_hole" => {
                if get("flat") >= get("d") {
                    return Err("a d_hole needs flat smaller than d.".to_owned());
                }
                Shape::DHole(get("d"), get("flat"), h)
            }
            "slot" => {
                if get("length") < get("width") {
                    return Err("a slot needs length to be at least its width. Turn it with angle.".to_owned());
                }
                turn[2] = get("angle");
                Shape::Slot(get("width"), get("length"), h)
            }
            "pocket" => {
                let [x, y] = numbers(cut.get("size"));
                Shape::Box([x, y, h])
            }
            "side_hole" => {
                at[2] = self.origin[2] + get("z");
                let far = |[x, y]: [f64; 2]| x.hypot(y);
                let copy = array.copies().into_iter().map(|(copy, _)| far([at[0] + copy[0], at[1] + copy[1]]));
                let corner = far(std::array::from_fn(|i| self.whole.min[i].abs().max(self.whole.max[i].abs())));
                let length = 2.0 * (copy.fold(0.0, f64::max) + corner + 1.0).ceil();
                Shape::Rod(if text(cut, "axis") == "x" { 'x' } else { 'y' }, get("d"), length)
            }
            "ring_groove" => {
                let (outer, inner) = (get("d_outer"), get("d_outer") - 2.0 * get("depth"));
                at[2] = self.origin[2] + get("z") - get("width") / 2.0;
                let across = |z: f64| widest(solids, [at[0], at[1], z]);
                if let Some(d) = across(at[2] + get("width") / 2.0).filter(|d| outer < d - 0.05 || inner > d - 0.05) {
                    return Err(format!("the body is {} mm across there; give the ring_groove that as d_outer.", n(d)));
                }
                if inner < 0.1 {
                    return Err("a ring_groove needs a depth less than half of d_outer.".to_owned());
                }
                let edge = [at[2], at[2] + get("width")].into_iter().filter_map(across).fold(outer, f64::max);
                Shape::Tube(edge + 2.0, inner, get("width"))
            }
            _ => {
                at[2] = self.origin[2] + z;
                let mut size: Point = numbers(cut.get("size"));
                // Where it ends exactly at a face of the body it goes through that face.
                let axes = if matches!(array, Array::None) { 0..3 } else { 2..3 };
                for axis in axes {
                    let near = if axis == 2 { at[2] } else { at[axis] - size[axis] / 2.0 };
                    let low = if (near - self.whole.min[axis]).abs() < OVER / 2.0 { OVER } else { 0.0 };
                    let high = if (near + size[axis] - self.whole.max[axis]).abs() < OVER / 2.0 { OVER } else { 0.0 };
                    size[axis] += low + high;
                    at[axis] += if axis == 2 { -low } else { (high - low) / 2.0 };
                }
                Shape::Box(size)
            }
        };
        Ok(Piece { shape, at, turn, array })
    }

    /// Whether a cut can remove anything at all.
    fn meets(&self, cut: &Piece, has_depth: bool, solids: &[Bounds]) -> Result<(), String> {
        let copies = cut.boxes();
        let meets = |axes: std::ops::Range<usize>| {
            let copies = &copies;
            solids.iter().filter(move |solid| copies.iter().any(|copy| copy.overlaps(solid, axes.clone())))
        };
        if meets(0..3).next().is_some() {
            return Ok(());
        }
        let top = self.whole.max[2];
        let under = meets(0..2).map(|solid| solid.max[2]).fold(f64::NEG_INFINITY, f64::max);
        Err(if has_depth && under.is_finite() {
            format!(
                "it removes nothing. Depth goes down from the top of the whole body, and here the body is {} mm lower. \
                 Add that to the depth.",
                n(top - under)
            )
        } else {
            let from = if self.origin == [0.0; 3] { "(0, 0) and the ground" } else { "the middle and the bottom of the body" };
            format!("it is outside the body, so it removes nothing. Its place is measured from {from}.")
        })
    }
}

/// The diameter of the widest round solid that stands around a point.
fn widest(solids: &[Piece], [x, y, z]: Point) -> Option<f64> {
    solids
        .iter()
        .filter(|solid| solid.is_upright() && matches!(solid.array, Array::None))
        .filter(|solid| (solid.at[0] - x).hypot(solid.at[1] - y) < 0.01)
        .filter_map(|solid| {
            let z = z - solid.at[2];
            match &solid.shape {
                Shape::Cone(bottom, top, h) if (0.0..=*h).contains(&z) => Some(bottom + (top - bottom) * z / h),
                Shape::Tube(outer, _, h) if (0.0..=*h).contains(&z) => Some(*outer),
                Shape::Revolve(profile) => edges(profile)
                    .filter(|(a, b)| a[1] != b[1] && a[1].min(b[1]) <= z && z <= a[1].max(b[1]))
                    .map(|(a, b)| 2.0 * (a[0] + (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1])))
                    .max_by(f64::total_cmp),
                _ => None,
            }
        })
        .max_by(f64::total_cmp)
}

struct Shell {
    /// What is taken out.
    space: Vec<Piece>,
    /// Solids that stand inside, by index.
    kept: Vec<usize>,
}

fn hollow(solids: &[Piece], wall: f64, open: &str) -> Result<Shell, String> {
    let can = |solid: &Piece| solid.is_upright() && matches!(solid.shape, Shape::Box(_) | Shape::Cone(..) | Shape::Extrude(..));
    let Some(main) = biggest(solids, can) else {
        return Err("a shell needs a box, cylinder, cone or extrude to hollow, one that is not tipped over.".to_owned());
    };
    let full = || format!("a wall of {} mm leaves no space inside.", n(wall));
    let height = match &main.shape {
        Shape::Box([_, _, h]) | Shape::Cone(_, _, h) | Shape::Extrude(_, _, h) => *h,
        _ => return Err(full()),
    };
    let mut low = if open == "bottom" { -OVER } else { wall };
    let mut high = if open == "top" { height + OVER } else { height - wall };
    if high - low < 0.1 {
        return Err(full());
    }
    // The space at a height, and the shape that carries it on through a rim.
    let (space, mouth): (Shape, Shape) = match &main.shape {
        Shape::Box([x, y, _]) => {
            let (x, y) = (x - 2.0 * wall, y - 2.0 * wall);
            if x.min(y) < 0.1 {
                return Err(full());
            }
            (Shape::Box([x, y, high - low]), Shape::Box([x, y, 0.0]))
        }
        Shape::Cone(bottom, top, h) => {
            // The wall is as thick across its slope as anywhere else.
            let slope = (top - bottom) / h;
            let inside = |z: f64| bottom + slope * z - 2.0 * wall * (slope / 2.0).hypot(1.0);
            // Towards a tip the space ends before the cone does.
            let end = |z: f64| if inside(z) < 0.1 { z + (0.1 - inside(z)) / slope } else { z };
            if inside(low).max(inside(high)) < 0.2 {
                return Err(full());
            }
            (low, high) = (end(low), end(high));
            let mouth = if open == "bottom" { inside(low) } else { inside(high) };
            (Shape::Cone(inside(low), inside(high), high - low), Shape::Cone(mouth, mouth, 0.0))
        }
        Shape::Extrude(outline, _, _) => {
            let around = main.bounds();
            if (0..2).any(|axis| around.max[axis] - around.min[axis] < 2.0 * wall + 0.1) {
                return Err(full());
            }
            (Shape::Extrude(outline.clone(), wall, high - low), Shape::Extrude(outline.clone(), wall, 0.0))
        }
        _ => return Err(full()),
    };
    let piece = |shape: Shape, z: f64| Piece { shape, at: [main.at[0], main.at[1], main.at[2] + z], ..main.clone() };
    let mut pieces = vec![piece(space, low)];

    // A rim or a plate across the opening is opened too; a handle that arches over it is not.
    let within = pieces[0].bounds();
    let (floor, ceiling) = (main.at[2], main.at[2] + height);
    let mut reach: f64 = 0.0;
    for solid in solids.iter().filter(|solid| can(solid) && matches!(solid.array, Array::None)) {
        let bounds = solid.bounds();
        let covers = (0..2).all(|axis| bounds.min[axis] <= within.min[axis] && bounds.max[axis] >= within.max[axis]);
        if covers && open == "top" && bounds.min[2] <= ceiling + OVER {
            reach = reach.max(bounds.max[2] - ceiling);
        } else if covers && open == "bottom" && bounds.max[2] >= floor - OVER {
            reach = reach.max(floor - bounds.min[2]);
        }
    }
    if reach > 0.0 {
        let tall = reach + 2.0 * OVER;
        let shape = match mouth {
            Shape::Box([x, y, _]) => Shape::Box([x, y, tall]),
            Shape::Cone(d, ..) => Shape::Cone(d, d, tall),
            Shape::Extrude(outline, inset, _) => Shape::Extrude(outline, inset, tall),
            other => other,
        };
        pieces.push(piece(shape, if open == "top" { height - OVER } else { -reach - OVER }));
    }

    let kept = solids
        .iter()
        .enumerate()
        .filter(|(_, solid)| !std::ptr::eq(*solid, main) && stands_inside(solid, main))
        .map(|(index, _)| index)
        .collect();
    Ok(Shell { space: pieces, kept })
}

/// Whether every copy of a solid is within some copy of `main`.
fn stands_inside(solid: &Piece, main: &Piece) -> bool {
    let homes = main.array.copies();
    let around = Piece { at: [0.0; 3], turn: [0.0; 3], array: Array::None, shape: main.shape.clone() }.bounds();
    solid.array.copies().iter().all(|(place, degrees)| {
        // A piece alone, with this copy's turn about Z after its own.
        let discs = solid.shape.discs();
        let (own, turned) = (rotation(solid.turn), rotation([0.0, 0.0, *degrees]));
        homes.iter().any(|(home, facing)| {
            let back = rotation([0.0, 0.0, -(facing + main.turn[2])]);
            discs.iter().all(|(center, radius)| {
                let apply = |rows: &[Point; 3], p: Point| -> Point {
                    std::array::from_fn(|i| (0..3).map(|k| rows[i][k] * p[k]).sum())
                };
                let point = apply(&turned, apply(&own, *center));
                let point = apply(
                    &back,
                    [
                        point[0] + solid.at[0] + place[0] - main.at[0] - home[0],
                        point[1] + solid.at[1] + place[1] - main.at[1] - home[1],
                        point[2] + solid.at[2] - main.at[2],
                    ],
                );
                let fits = |axis: usize| {
                    point[axis] - radius >= around.min[axis] - 1e-6 && point[axis] + radius <= around.max[axis] + 1e-6
                };
                let is_level = point[2] >= around.min[2] - 1e-6 && point[2] <= around.max[2] + 1e-6;
                is_level
                    && match &main.shape {
                        Shape::Cone(bottom, top, h) => {
                            2.0 * (point[0].hypot(point[1]) + radius) <= bottom + (top - bottom) * point[2] / h + 1e-6
                        }
                        _ => fits(0) && fits(1),
                    }
            })
        })
    })
}
