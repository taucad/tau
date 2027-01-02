//! What a script can ask about a shape.

use serde_json::{Value, json};
use solidgrad_kernel::{Body, Coedge, Fold, Kind, Path, Solid};

use crate::read::{indices, missing, number, vector};
use crate::{Made, Session, steps};

/// For each surface, the largest radius that anything on its faces can have.
pub fn radii(solid: &Solid) -> Vec<f64> {
    let mut radii = vec![0.0_f64; solid.surfaces.len()];
    for face in &solid.faces {
        let surface = &solid.surfaces[face.surface].shape;
        let radius = match surface.kind {
            Kind::Plane => 0.0,
            Kind::Cylinder | Kind::Sphere => surface.a,
            Kind::Torus => surface.a + surface.b,
            Kind::Cone | Kind::Helix | Kind::Spline => face.bounds.diagonal() / 2.0,
        };
        radii[face.surface] = radii[face.surface].max(radius);
    }
    radii
}

pub fn bounds(solid: &Solid) -> Made<[[f64; 3]; 2]> {
    let said = |error: solidgrad_kernel::Error| error.to_string();
    let extent = Body::new(solid).and_then(|body| body.extent()).map_err(said)?;
    // Both ends of the shortest line to a plane beyond the solid: the first is on the solid.
    Ok([0, 1].map(|end| std::array::from_fn(|axis| extent[axis][end].ends[0][axis])))
}

fn kind(kind: Kind) -> &'static str {
    match kind {
        Kind::Plane => "PLANE",
        Kind::Cylinder => "CYLINDRE",
        Kind::Cone => "CONE",
        Kind::Sphere => "SPHERE",
        Kind::Torus => "TORUS",
        Kind::Helix | Kind::Spline => "BSPLINE_SURFACE",
    }
}

/// The answer, if `step` is a question and not a step that makes a shape.
pub fn answer(session: &Session, step: &Value) -> Option<Made<Value>> {
    let asked = step["op"].as_str()?;
    if asked == "standing" {
        return Some(steps::standing(step));
    }
    let answer: fn(&Solid, &Value) -> Made<Value> = match asked {
        "edges" => edges,
        "faces" => faces,
        "measure" => measure,
        "bounds" => |solid, _| Ok(json!(bounds(solid)?)),
        "away" => away,
        "along" => along,
        "normal" => normal,
        "outline" => outline,
        "apart" => return Some(apart(session, step)),
        _ => return None,
    };
    let shape = step["shape"].as_str().and_then(|title| session.shape(title));
    Some(shape.ok_or_else(|| missing("shape")).and_then(|shape| answer(&shape.solid(), step)))
}

fn said(error: solidgrad_kernel::Error) -> String {
    format!("SolidGrad cannot tell: {error}")
}

fn edges(solid: &Solid, _: &Value) -> Made<Value> {
    let all = solid.describe_edges().map_err(said)?;
    let each = all.iter().zip(&solid.edges).map(|(it, edge)| {
        let start = solid.sample(edge, edge.range.0).map_err(said)?;
        let end = solid.sample(edge, edge.range.1).map_err(said)?;
        Ok(json!({
            "kind": match it.kind { Path::Line => "LINE", Path::Circle => "CIRCLE", Path::Other => "OTHER_CURVE" },
            "smooth": it.fold == Fold::Smooth,
            "length": it.length,
            "center": it.center,
            "way": start.tangent,
            "from": start.p,
            "to": end.p,
            "faces": it.faces,
        }))
    });
    each.collect()
}

fn faces(solid: &Solid, _: &Value) -> Made<Value> {
    let all = solid.describe_faces().map_err(said)?;
    let each = all.iter().map(|it| {
        json!({
            "kind": kind(it.kind),
            "area": it.area,
            "center": it.center,
            "normal": it.normal,
            "radius": it.radius,
            "edges": it.edges,
        })
    });
    Ok(each.collect())
}

fn measure(solid: &Solid, _: &Value) -> Made<Value> {
    let it = solid.measure().map_err(said)?;
    Ok(json!({ "volume": it.volume.value, "area": it.area.value, "center": it.centroid.map(|at| at.value) }))
}

/// How far a point is from one edge or face.
fn away(solid: &Solid, step: &Value) -> Made<Value> {
    let point = vector(step, "point")?;
    let one = |name: &str| indices(step, name).ok().and_then(|all| all.first().copied());
    if let Some(edge) = one("edge").filter(|edge| *edge < solid.edges.len()) {
        return solid.distance_to_edge(edge, &point).map(Value::from).map_err(said);
    }
    let face = one("face").filter(|face| *face < solid.faces.len()).ok_or_else(|| missing("face"))?;
    solid.distance_to_face(face, &point).map(Value::from).map_err(said)
}

/// The point and the direction at a share of an edge's length.
fn along(solid: &Solid, step: &Value) -> Made<Value> {
    let edge = solid.edges.get(number(step, "edge")? as usize).ok_or_else(|| missing("edge"))?;
    let at = edge.range.0 + number(step, "share")? * (edge.range.1 - edge.range.0);
    let sample = solid.sample(edge, at).map_err(said)?;
    Ok(json!([sample.p, sample.tangent]))
}

/// The direction out of a face at the point of it that is nearest to `point`.
fn normal(solid: &Solid, step: &Value) -> Made<Value> {
    let face = solid.faces.get(number(step, "face")? as usize).ok_or_else(|| missing("face"))?;
    let found = solid.surfaces[face.surface].shape.project(&vector(step, "point")?);
    Ok(json!(found.normal.map(|it| it * face.sense)))
}

fn apart(session: &Session, step: &Value) -> Made<Value> {
    let shape = |name: &str| step[name].as_str().and_then(|title| session.shape(title)).ok_or_else(|| missing(name));
    let (a, b) = (shape("a")?.solid(), shape("b")?.solid());
    let found = Body::new(&a).and_then(|a| a.distance(&Body::new(&b)?)).map_err(said)?;
    Ok(json!(found.size))
}

/// The outlines of the flat top of a drawing that was made one millimetre thick. Each is an outline and its holes.
fn outline(solid: &Solid, _: &Value) -> Made<Value> {
    let top = 1.0;
    let mut found = Vec::new();
    for face in &solid.faces {
        let surface = &solid.surfaces[face.surface].shape;
        if surface.kind != Kind::Plane || surface.z[2] * face.sense < 0.5 || (surface.origin[2] - top).abs() > 1e-6 {
            continue;
        }
        let mut rings = Vec::new();
        for ring in &face.loops {
            let sides = ring.iter().map(|coedge| side(solid, face.surface, coedge)).collect::<Made<Vec<_>>>()?;
            let reach = ring.iter().map(|it| solid.edges[it.edge].curve.length()).sum::<f64>();
            rings.push((ring_size(solid, ring)?, reach, sides));
        }
        // The outer one is the only one that reaches all around the others.
        rings.sort_by(|a, b| b.0.total_cmp(&a.0));
        found.push(rings.into_iter().map(|(_, _, sides)| Value::from(sides)).collect::<Vec<_>>());
    }
    Ok(json!(found))
}

/// The diagonal of the box around some points of a ring.
fn ring_size(solid: &Solid, ring: &[Coedge]) -> Made<f64> {
    let (mut low, mut high) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for coedge in ring {
        let edge = &solid.edges[coedge.edge];
        for part in 0..=8 {
            let at = edge.range.0 + f64::from(part) / 8.0 * (edge.range.1 - edge.range.0);
            let point = solid.sample(edge, at).map_err(said)?.p;
            for axis in [0, 1] {
                low[axis] = low[axis].min(point[axis]);
                high[axis] = high[axis].max(point[axis]);
            }
        }
    }
    Ok((high[0] - low[0]).hypot(high[1] - low[1]))
}

fn side(solid: &Solid, top: usize, coedge: &Coedge) -> Made<Value> {
    let edge = &solid.edges[coedge.edge];
    let (from, to) = if coedge.forward { edge.range } else { (edge.range.1, edge.range.0) };
    let [start, middle, end] = [from, (from + to) / 2.0, to].map(|at| solid.sample(edge, at).map(|it| [it.p[0], it.p[1]]));
    let (start, middle, end) = (start.map_err(said)?, middle.map_err(said)?, end.map_err(said)?);
    let wall = edge.between.iter().find(|surface| **surface != top).ok_or_else(|| missing("wall"))?;
    let wall = &solid.surfaces[*wall].shape;
    match wall.kind {
        Kind::Plane => Ok(json!({ "s": start, "e": end })),
        Kind::Cylinder => {
            let center = [wall.origin[0], wall.origin[1]];
            // Which way round the middle lies says which way the arc runs. A whole circle is told by its first quarter.
            let quarter = solid.sample(edge, from + (to - from) / 4.0).map_err(said)?.p;
            let (a, b) = ([start[0] - center[0], start[1] - center[1]], [quarter[0] - center[0], quarter[1] - center[1]]);
            let _ = middle;
            Ok(json!({ "s": start, "e": end, "c": center, "ccw": a[0] * b[1] - a[1] * b[0] > 0.0 }))
        }
        _ => Err("SolidGrad cannot combine drawings with free curves here. Extrude them first and combine the solids".to_owned()),
    }
}
