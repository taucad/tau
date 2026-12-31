//! What a study of a solid part says, as the engine needs it: the material, what holds the part, and what pulls at it.
//! Strength, tones and buckling share it.
//!
//! Nothing here decides: it turns the words of a study into surfaces and forces, and the example `strength_studies` compares pushes,
//! twists, weight and spin with formulas.

use std::f64::consts::PI;

use super::{Study, StudyBody, StudyCause, StudyFault, StudyHold, StudyModel, StudyPlace, StudySurfaceCut};
use crate::analysis::{Body, Mesh, Touch};
use crate::materials::{Family, Material, material};
use crate::strength::{Loaded, Made, Pull, Rider, Stuff};

/// What a part is taken to be made of when nobody has said.
const USUAL: &str = "pla";
/// What slides has to face along an axis of the model, as near as this.
const STRAIGHT: f64 = 0.9999;

/// Whether something holds the part, and is not only fixed to it.
pub(crate) fn study_is_held(study: &Study) -> bool {
    study.held.iter().any(|held| matches!(held.how, StudyHold::Fixed | StudyHold::Slides))
}

/// What the part is made of, and a sentence for whatever nobody has said.
pub(crate) fn study_stuff(study: &Study, body: &StudyBody, assumed: &mut Vec<String>) -> Result<(Stuff, &'static Material), StudyFault> {
    let made_of: &'static Material = match (&study.material, body.material) {
        (Some(id), _) => material(id).ok_or_else(|| StudyFault::one(format!("There is no material “{id}” in the table.")))?,
        (None, Some(material)) => material,
        (None, None) => {
            let usual = material(USUAL).ok_or_else(|| StudyFault::one("The table of materials is empty."))?;
            assumed.push(format!("Nobody has said what {} is made of, so {} was taken.", body.called(), usual.name));
            usual
        }
    };
    let [low, high] = body.shape.bounds();
    let long = (0..3).max_by(|a, b| (high[*a] - low[*a]).total_cmp(&(high[*b] - low[*b]))).unwrap_or(0);
    let stuff = Stuff::new(made_of, [0.0, 0.0, 1.0], std::array::from_fn(|x| f64::from(u8::from(x == long))));
    let stuff = stuff.ok_or_else(|| StudyFault::one(format!("Nobody knows how stiff {} is. Name another material with “material”.", made_of.name)))?;
    match stuff.across.map(|across| across.made) {
        Some(Made::Piled) => assumed.push("It was printed standing as it is drawn, so its layers lie flat.".into()),
        Some(Made::Grown) => assumed.push("The grain runs along its longest side.".into()),
        None if made_of.family == Family::Wood => assumed.push("Wood was taken as equally strong along and across its grain, which it is not. The table has no value across.".into()),
        None => {}
    }
    if stuff.yields.is_none() && stuff.breaks.is_none() {
        assumed.push(format!("Nobody knows what {} takes before it gives way, so nothing is said about that.", made_of.name));
    }
    Ok((stuff, made_of))
}

/// The surface of the part that a study looks at, with all that the study says of it, and each load as it is written. `side` is
/// that of a cube, in metres. [`Loaded::with`] and [`crate::analysis::Part::on`] make a problem of it.
pub(crate) fn study_loaded(study: &Study, model: &StudyModel, stuff: &Stuff, side: f64) -> Result<Loaded, StudyFault> {
    let (held, loads) = (&study.held, &study.loads);
    let places: Vec<&StudyPlace> = held.iter().map(|held| &held.on).chain(loads.iter().map(|load| &load.on)).collect();
    let called = |at: usize| match at.checked_sub(held.len()) {
        None => format!("held {}", at + 1),
        Some(load) => format!("load “{}”", loads[load].name),
    };
    // What acts on all of the inside takes no place on the surface.
    let is_inside = |at: usize| at.checked_sub(held.len()).is_some_and(|load| matches!(loads[load].what, StudyCause::Gravity | StudyCause::Spin));
    // What pulls more at one end of its place than at the other. What is fixed to a part does that while it swings.
    let is_uneven = |at: usize| match at.checked_sub(held.len()) {
        None => held[at].how == StudyHold::Weighs,
        Some(load) => loads[load].what == StudyCause::Twist,
    };
    let mut cut = model.surface(&places, &called, side)?;
    smaller(&mut cut, 2.0 * side, |taken| taken.iter().any(|at| is_uneven(*at)));
    let mesh = cut.surface;
    let bits: Vec<([f64; 3], [f64; 3], f64)> = mesh.triangles.iter().map(|t| bit(t.map(|c| mesh.points[c as usize]))).collect();
    let mut holds = vec![[false; 3]; mesh.triangles.len()];
    let mut riders = vec![];
    for (at, held) in held.iter().enumerate() {
        if held.how == StudyHold::Weighs {
            let on: Vec<u32> = (0..bits.len()).filter(|t| cut.taken[*t].contains(&at)).map(|t| t as u32).collect();
            if on.is_empty() {
                return Err(StudyFault::one(format!("{}: nothing of the surface is left for it.", called(at))));
            }
            riders.push(Rider { on, kilograms: held.amount.first().copied().unwrap_or(0.0) / 1e3 });
            continue;
        }
        for (t, _) in cut.taken.iter().enumerate().filter(|(_, taken)| taken.contains(&at)) {
            let facing = bits[t].1;
            match held.how {
                StudyHold::Slides => match (0..3).find(|x| facing[*x].abs() > STRAIGHT) {
                    Some(axis) => holds[t][axis] = true,
                    None => return Err(StudyFault::one(format!("{}: what slides has to be flat and face along x, y or z.", called(at)))),
                },
                _ => holds[t] = [true; 3],
            }
        }
    }
    let mut pulls = vec![];
    for (at, load) in loads.iter().enumerate() {
        let at = at + held.len();
        let on: Vec<usize> = (0..bits.len()).filter(|t| cut.taken[*t].contains(&at)).collect();
        let (middle, area) = middle(&bits, on.iter().copied());
        if area == 0.0 && !is_inside(at) {
            return Err(StudyFault::one(format!("{}: nothing of the surface is left for it.", called(at))));
        }
        let amount: [f64; 3] = std::array::from_fn(|x| load.amount.get(x).copied().unwrap_or(0.0));
        let with = |of: &dyn Fn(usize) -> Touch| Pull { on: on.iter().map(|t| (*t as u32, of(*t))).collect(), body: Body::default() };
        let inside = |body: Body| Pull { on: vec![], body };
        pulls.push(match load.what {
            StudyCause::Push => with(&|_| Touch { pull: amount.map(|v| v / area), ..Touch::default() }),
            // MPa.
            StudyCause::Pressure => with(&|_| Touch { press: 1e6 * amount[0], ..Touch::default() }),
            StudyCause::Twist => {
                let turns = twist(&bits, &on, middle, amount.map(|v| v / 1e3)).ok_or_else(|| StudyFault::one(format!("{}: the place is too small to be turned.", called(at))))?;
                with(&|t| Touch { pull: cross(turns, less(bits[t].0, middle)), ..Touch::default() })
            }
            StudyCause::Gravity => inside(Body::weight(stuff.density, amount)),
            StudyCause::Spin => {
                let about = if load.on == StudyPlace::All { inner(&mesh) } else { middle };
                inside(Body::spin(stuff.density, amount.map(|v| v * 2.0 * PI / 60.0), about))
            }
            _ => return Err(StudyFault::one(format!("{}: strength does not know this load.", called(at)))),
        });
    }
    Ok(Loaded { mesh, stuff: stuff.clone(), held: holds, loads: pulls, heated: None, swing: None, riders })
}

/// How many times each load is in a mix.
pub(crate) fn study_times(study: &Study, mix: Option<&String>) -> Vec<f64> {
    let mix = study.mixes.iter().find(|m| Some(&m.name) == mix);
    let of = |load: &super::StudyLoad| match mix {
        Some(mix) => mix.of.iter().find(|portion| portion.load == load.name).map_or(0.0, |portion| portion.times),
        None => 1.0,
    };
    study.loads.iter().map(of).collect()
}

/// Halves triangles until none has a side longer than `longest`, where `is_meant` says so of the places that take it.
fn smaller(cut: &mut StudySurfaceCut, longest: f64, is_meant: impl Fn(&[usize]) -> bool) {
    let mut at = 0;
    while at < cut.surface.triangles.len() {
        let [a, b, c] = cut.surface.triangles[at];
        let long = |p: u32, q: u32| length(less(cut.surface.points[q as usize], cut.surface.points[p as usize]));
        let sides = [(long(a, b), [a, b, c]), (long(b, c), [b, c, a]), (long(c, a), [c, a, b])];
        let most = sides.into_iter().reduce(|x, y| if y.0 > x.0 { y } else { x });
        match most {
            Some((long, [p, q, r])) if long > longest && is_meant(&cut.taken[at]) => {
                let points = &mut cut.surface.points;
                let middle = std::array::from_fn(|x| (points[p as usize][x] + points[q as usize][x]) / 2.0);
                points.push(middle);
                let m = points.len() as u32 - 1;
                cut.surface.triangles[at] = [p, m, r];
                cut.surface.triangles.push([m, q, r]);
                let taken = cut.taken[at].clone();
                cut.taken.push(taken);
            }
            _ => at += 1,
        }
    }
}

/// The middle of a triangle, where it faces, and its area.
fn bit(t: [[f64; 3]; 3]) -> ([f64; 3], [f64; 3], f64) {
    let across = cross(less(t[1], t[0]), less(t[2], t[0]));
    let long = length(across);
    let facing = across.map(|v| if long > 0.0 { v / long } else { 0.0 });
    (std::array::from_fn(|x| (t[0][x] + t[1][x] + t[2][x]) / 3.0), facing, long / 2.0)
}

/// The middle of some bits of the surface, and their area.
fn middle(bits: &[([f64; 3], [f64; 3], f64)], on: impl Iterator<Item = usize>) -> ([f64; 3], f64) {
    let (mut sum, mut all) = ([0.0; 3], 0.0);
    for t in on {
        let (at, _, area) = bits[t];
        sum.iter_mut().zip(at).for_each(|(s, v)| *s += area * v);
        all += area;
    }
    (sum.map(|s| if all > 0.0 { s / all } else { 0.0 }), all)
}

/// What to turn the way from the middle by, so that the pulls it gives twist with `torque` and push nowhere.
fn twist(bits: &[([f64; 3], [f64; 3], f64)], on: &[usize], middle: [f64; 3], torque: [f64; 3]) -> Option<[f64; 3]> {
    let mut m = [[0.0; 3]; 3];
    for t in on {
        let (at, _, area) = bits[*t];
        let r = less(at, middle);
        let far = r.iter().map(|v| v * v).sum::<f64>();
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += area * (if i == j { far } else { 0.0 } - r[i] * r[j]);
            }
        }
    }
    let [a, b, c] = m;
    let whole: f64 = a.iter().zip(cross(b, c)).map(|(x, y)| x * y).sum();
    let size = (a[0] + b[1] + c[2]).powi(3);
    // It is the same from both sides of the slant, so rows are as good as columns.
    let turns = [cross(b, c), cross(c, a), cross(a, b)].map(|row| row.iter().zip(torque).map(|(x, y)| x * y).sum::<f64>() / whole);
    (whole > 1e-9 * size).then_some(turns)
}

/// In cubic metres.
pub(crate) fn study_volume(mesh: &Mesh) -> f64 {
    mesh.triangles.iter().map(|t| sixfold(t.map(|c| mesh.points[c as usize]))).sum::<f64>() / 6.0
}

/// The middle of what is inside a surface.
fn inner(mesh: &Mesh) -> [f64; 3] {
    let (mut sum, mut all) = ([0.0; 3], 0.0);
    for t in &mesh.triangles {
        let corners = t.map(|c| mesh.points[c as usize]);
        let six = sixfold(corners);
        (0..3).for_each(|x| sum[x] += six * (corners[0][x] + corners[1][x] + corners[2][x]) / 4.0);
        all += six;
    }
    sum.map(|s| s / all)
}

/// Six times what lies between a triangle and the origin.
fn sixfold([a, b, c]: [[f64; 3]; 3]) -> f64 {
    a.iter().zip(cross(b, c)).map(|(x, y)| x * y).sum()
}

fn less(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|x| a[x] - b[x])
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|x| a[(x + 1) % 3] * b[(x + 2) % 3] - a[(x + 2) % 3] * b[(x + 1) % 3])
}

fn length(a: [f64; 3]) -> f64 {
    a.iter().map(|v| v * v).sum::<f64>().sqrt()
}
