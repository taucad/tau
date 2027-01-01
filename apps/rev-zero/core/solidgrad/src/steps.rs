//! Each kind of step that makes a solid.

use std::sync::Arc;

use serde_json::Value;
use solidgrad_kernel::{self as kernel, Affine, Along, Draft, Frame, Op, Shape as Blend, Solid, Step, SweepPath, Var};

use crate::read::{Sheet, cross, dot, indices, length, lengths, list, missing, number, numbers, ring, rings, vars, vector};
use crate::{HERE, Made, Placed, Session, Shape, hex, then};

/// What the person reads when a step cannot be made. The kernel's own words come after ours.
fn because(what: &str) -> impl Fn(kernel::Error) -> String {
    move |error| match error {
        kernel::Error::Tangent { at } => format!("SolidGrad could not {what}: two surfaces only just touch{}", near(at)),
        kernel::Error::Touching { what: part, at } => format!("SolidGrad could not {what}: {part} only just touches{}", near(at)),
        kernel::Error::Inconsistent(why) | kernel::Error::InvalidInput(why) => format!("SolidGrad could not {what}: {why}"),
        kernel::Error::Stopped => format!("SolidGrad gave up before it could {what}"),
    }
}

fn near([x, y, z]: [f64; 3]) -> String {
    let round = |it: f64| (it * 100.0).round() / 100.0 + 0.0;
    format!(" near ({}, {}, {})", round(x), round(y), round(z))
}

/// Straight up along `way` from `at`, as a cylinder is made.
fn upright(at: [f64; 3], way: [f64; 3]) -> Made<Placed> {
    let long = dot(way, way).sqrt();
    if !(long > 1e-12) {
        return Err("A direction has no length".to_owned());
    }
    let z = way.map(|it| it / long);
    let least = (0..3).min_by(|a, b| z[*a].abs().total_cmp(&z[*b].abs())).unwrap_or(0);
    let beside: [f64; 3] = std::array::from_fn(|axis| f64::from(u8::from(axis == least)));
    let x = if z == [0.0, 0.0, 1.0] { [1.0, 0.0, 0.0] } else { cross(beside, z) };
    let long = dot(x, x).sqrt();
    let x = x.map(|it| it / long);
    let y = cross(z, x);
    Ok(Sheet { origin: at, x, y, z }.placed())
}

fn shape(session: &Session, step: &Value, name: &str) -> Made<Arc<Shape>> {
    step[name].as_str().and_then(|title| session.shape(title)).ok_or_else(|| missing(name))
}

pub fn make(session: &Session, step: &Value, name: [u8; 16]) -> Made<Shape> {
    let feature = &hex(name)[..12];
    let here = |solid: Solid| Shape::new(Arc::new(solid), name, HERE);
    let kind = step["op"].as_str().unwrap_or_default();
    match kind {
        "box" => {
            let size = vector(step, "size")?;
            let solid = kernel::block(feature, lengths(size)).map_err(because("make this box"))?;
            Ok(here(solid))
        }
        "cylinder" => {
            let [radius, height] = [number(step, "radius")?, number(step, "height")?];
            let solid = kernel::cylinder(feature, length(radius), length(height)).map_err(because("make this cylinder"))?;
            Ok(here(solid))
        }
        "sphere" => {
            let radius = number(step, "radius")?;
            Ok(here(kernel::sphere(feature, length(radius)).map_err(because("make this ball"))?))
        }
        "extrude" => {
            let along = lengths(vector(step, "along")?);
            let solid = kernel::extrude(feature, &Frame::ground(), &rings(step)?, &along);
            Ok(here(solid.map_err(because("extrude this outline"))?))
        }
        "revolve" => {
            let [at, axis] = [lengths(vector(step, "at")?), vars(vector(step, "axis")?)];
            let angle = Var::from(number(step, "angle")?);
            let solid = kernel::revolve(feature, &Frame::ground(), &ring(&step["ring"])?, &at, &axis, &angle);
            Ok(here(solid.map_err(because("revolve this outline"))?))
        }
        "loft" => loft(step, feature).map(here),
        "sweep" => sweep(step, feature).map(here),
        "place" => {
            let base = shape(session, step, "shape")?;
            let rows = list(step, "to")?;
            let [Some(x), Some(y), Some(z)] = [rows.first(), rows.get(1), rows.get(2)] else {
                return Err(missing("to"));
            };
            let to = [numbers(x)?, numbers(y)?, numbers(z)?];
            Ok(Shape::new(Arc::clone(&base.base), base.name, then(&base.placed, &to)))
        }
        "stretch" => {
            let base = shape(session, step, "shape")?;
            let [x, y, z] = vector(step, "by")?;
            let axes = [[x, 0.0, 0.0], [0.0, y, 0.0], [0.0, 0.0, z]].map(vars);
            let solid = base.solid().mapped(&Affine { axes, shift: vars([0.0; 3]) });
            Ok(here(solid.map_err(because("stretch this shape"))?))
        }
        "union" | "cut" | "common" => {
            let [a, b] = [shape(session, step, "a")?, shape(session, step, "b")?];
            let (op, what) = match kind {
                "union" => (Op::Union, "join these shapes"),
                "cut" => (Op::Difference, "cut this shape"),
                _ => (Op::Intersection, "find what these shapes share"),
            };
            Ok(here(kernel::boolean(&a.solid(), &b.solid(), op).map_err(because(what))?))
        }
        "blend" => blend(session, step, feature).map(here),
        "shell" => shell(session, step, feature).map(here),
        "draft" => {
            let solid = shape(session, step, "shape")?.solid();
            let draft = Draft {
                pull: vars(vector(step, "pull")?),
                neutral: lengths(vector(step, "at")?),
                angle: Var::from(number(step, "angle")?),
            };
            Ok(here(solid.drafted(feature, &indices(step, "faces")?, &draft).map_err(because("slant these faces"))?))
        }
        _ => Err(format!("SolidGrad has no step “{kind}”")),
    }
}

/// `upright` for the script side, which has no matrices of its own.
pub fn standing(step: &Value) -> Made<Value> {
    Ok(serde_json::json!(upright(vector(step, "at")?, vector(step, "way")?)?))
}

fn loft(step: &Value, feature: &str) -> Made<Solid> {
    let read = |section: &Value| Ok((Sheet::read(&section["on"])?.frame(), ring(&section["ring"])?));
    let sections: Vec<_> = list(step, "sections")?.iter().map(read).collect::<Made<_>>()?;
    let is_smooth = step["smooth"].as_bool() == Some(true);
    let made = if is_smooth { kernel::smooth_loft } else { kernel::loft }(feature, &sections, false);
    made.map_err(because("loft between these outlines"))
}

fn sweep(step: &Value, feature: &str) -> Made<Solid> {
    let read = |it: &Value| -> Made<Step> {
        let optional = |name: &str| if it[name].is_array() { vector(it, name).map(|it| Some(vars(it))) } else { Ok(None) };
        if let Some(points) = it["points"].as_array() {
            let points = points.iter().map(|point| numbers::<3>(point).map(lengths)).collect::<Made<_>>()?;
            return Ok(Step::Curve { points, start: optional("from")?, end: optional("until")? });
        }
        let to = lengths(vector(it, "to")?);
        Ok(if it["through"].is_array() { Step::Arc { through: Some(lengths(vector(it, "through")?)), to } } else { Step::Line { to, round: None } })
    };
    let path = SweepPath {
        start: lengths(vector(step, "start")?),
        steps: list(step, "steps")?.iter().map(read).collect::<Made<_>>()?,
        closed: step["closed"].as_bool() == Some(true),
    };
    let sizes = step["sizes"].as_array().map_or(Ok(Vec::new()), |all| all.iter().map(|it| numbers::<2>(it).map(vars)).collect())?;
    let change = Along { twist: Var::from(step["twist"].as_f64().unwrap_or(0.0)), sizes };
    let frame = Sheet::read(&step["on"])?.frame();
    kernel::sweep(feature, &frame, &rings(step)?, &path, &change).map_err(because("sweep this outline"))
}

fn blend(session: &Session, step: &Value, feature: &str) -> Made<Solid> {
    let solid = shape(session, step, "shape")?.solid();
    let mut sets = Vec::new();
    for set in list(step, "sets")? {
        let kind = if let Some(radius) = set["round"].as_f64() {
            Blend::Round(length(radius))
        } else if let Some(size) = set["flat"].as_f64() {
            Blend::Flat(length(size))
        } else {
            let face = indices(set, "face")?;
            let face = face.first().and_then(|face| solid.faces.get(*face)).ok_or_else(|| missing("face"))?;
            Blend::Uneven(lengths(numbers::<2>(&set["uneven"])?), solid.surfaces[face.surface].name.clone())
        };
        sets.push((indices(set, "edges")?, kind));
    }
    let what = if sets.iter().all(|(_, kind)| matches!(kind, Blend::Round(_))) { "round these edges" } else { "bevel these edges" };
    let made = match &sets[..] {
        [] => return Ok(Solid::clone(&solid)),
        [(edges, kind)] => solid.blended(feature, edges, kind),
        sets => solid.blended_each(feature, sets),
    };
    made.map_err(because(what))
}

/// A positive thickness goes inwards and a negative one outwards, as in Replicad.
fn shell(session: &Session, step: &Value, feature: &str) -> Made<Solid> {
    let solid = shape(session, step, "shape")?.solid();
    let (thickness, open) = (number(step, "thickness")?, indices(step, "open")?);
    let what = because("hollow out this shape");
    if thickness > 0.0 {
        return solid.shelled(feature, &length(thickness), &open).map_err(what);
    }
    let walls: Vec<usize> = (0..solid.faces.len()).filter(|face| !open.contains(face)).collect();
    let outside = solid.offset_faces(feature, &walls, &length(-thickness)).map_err(&what)?;
    kernel::boolean(&outside, &solid, Op::Difference).map_err(what)
}
