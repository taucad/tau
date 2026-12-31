//! Writes soft parts as MuJoCo's flexes.
//!
//! Nothing here decides: which kinds touch, what points weigh, which piece of a wire swings and how it is damped is in
//! `protocol/softs.rs`. The rest are MuJoCo's own words and settings, which the examples of physics measure.

use std::borrow::Cow;

use super::*;
use crate::protocol::softs::{damps_for, kind, kinds_touched, longest_free, weighs, yields_at};
use crate::world::parts::{FLAT_YIELDS, ROUND_YIELDS, SHEET_CALMS, SOLID_CALMS};
use crate::world::{Soft, SoftForm};

/// A contact with something soft gives way less than others: a sheet is thinner than those let things sink in.
const FIRM: &str = "solref=\"0.004 1\" solimp=\"0.9999 0.9999 0.0001\"";
/// The same for a solid, which has the room.
const FIRM_SOLID: &str = "solref=\"-100000 -600\" solimp=\"0.9999 0.99999 0.0001\"";
/// How far from its shape a body touches a sheet that folds, in metres.
const SKIN: f64 = 5e-5;
/// The sine of half an angle that is none.
const STRAIGHT: f64 = 1e-9;

impl Writer<'_> {
    /// How the solver steps. What is soft needs one that looks ahead at how hard it pushes back.
    pub(super) fn solver(&self) -> &'static str {
        if self.world.softs.is_empty() {
            "integrator=\"implicitfast\""
        } else if self.world.softs.iter().any(Soft::is_limp) {
            "integrator=\"discrete\" solver=\"CG\""
        } else {
            "integrator=\"discrete\" solver=\"Newton\""
        }
    }

    /// The soft parts that a body can touch: all but those that it holds. Those start inside it.
    fn soft_kinds(&self, body: Option<usize>, is_wanted: impl Fn(&Soft) -> bool) -> u32 {
        let softs = &self.world.softs;
        let is_held = |soft: usize| softs[soft].held.iter().any(|held| Some(held.body) == body);
        kinds_touched(softs.len(), is_held, |soft| is_wanted(&softs[soft]))
    }

    /// What a rigid shape touches itself.
    pub(super) fn touches(&self, body: Option<usize>, form: &Form) -> String {
        if self.world.softs.is_empty() {
            return String::new();
        }
        let has_skin = body.is_some_and(|body| self.slides(body)) && outside(form).is_some();
        format!(" conaffinity=\"{}\"", 1 | self.soft_kinds(body, |soft| !(has_skin && soft.folds())))
    }

    /// Whether a body moves, and only slides.
    fn slides(&self, body: usize) -> bool {
        let Some(joint) = self.hangs[body].first().map(|joint| &self.world.joints[*joint]) else { return false };
        let carrier = joint.carrier.is_some_and(|carrier| self.slides(carrier));
        let is_still = |body: usize| self.hangs[body].is_empty() && self.world.bodies[body].kind == Kind::Fixed;
        if self.hangs[body].len() > 1 {
            let slides = |joint: &usize| matches!(self.world.joints[*joint].motion, Motion::Slide { .. });
            return self.hangs[body].iter().all(slides) && (carrier || joint.carrier.is_none_or(is_still));
        }
        match joint.motion {
            Motion::Slide { .. } => carrier || joint.carrier.is_none_or(is_still),
            Motion::Hold => carrier,
            _ => false,
        }
    }

    /// A sheet that folds is so light that a press would push right through it: MuJoCo keeps it surely apart only from what
    /// stands still and from other flexes. So a body that slides gets a stiff one over its shape, which touches such sheets and
    /// nothing else: exclusions between bodies do not count for this kind of contact.
    /// MuJoCo takes none on bodies that move in other ways. Those are pushed apart by their contacts, as rigid ones are.
    pub(super) fn skin(&mut self, index: usize, depth: usize) {
        let kinds = self.soft_kinds(Some(index), Soft::folds);
        if kinds == 0 || !self.slides(index) {
            return;
        }
        let body = &self.world.bodies[index];
        for (number, shape) in body.shapes.iter().enumerate() {
            let Some(surface) = outside(&shape.form) else { continue };
            let points: Vec<Vector> = surface.points.iter().map(|point| shape.place.apply(*point)).collect();
            let name = escaped(&format!("{}.skin{number}", body.name));
            self.line(
                depth,
                &format!(
                    "<flexcomp name=\"{name}\" type=\"direct\" dim=\"2\" rigid=\"true\" radius=\"{SKIN}\" mass=\"1e-9\" \
                     point=\"{}\" element=\"{}\">",
                    list(points.as_flattened()),
                    whole(surface.triangles.as_flattened())
                ),
            );
            self.line(
                depth + 1,
                &format!(
                    "<contact contype=\"0\" conaffinity=\"{kinds}\" condim=\"3\" friction=\"{} 0.005 0.0001\" \
                     selfcollide=\"none\" ipc=\"true\"/>",
                    shape.material.friction
                ),
            );
            self.line(depth, "</flexcomp>");
        }
    }

    /// The soft parts that a body holds, or those that nothing holds.
    pub(super) fn softs(&mut self, body: Option<usize>, depth: usize) {
        let world = self.world;
        for (index, soft) in world.softs.iter().enumerate() {
            if soft.held.first().map(|held| held.body) == body {
                self.soft(index, soft, depth);
            }
        }
    }

    fn soft(&mut self, index: usize, soft: &Soft, depth: usize) {
        let holder = soft.held.first();
        let carrier = holder.map_or(Pose::HERE, |held| self.world.bodies[held.body].place);
        let own = carrier.inverse().after(&soft.place);
        // MuJoCo lays a coarse grid along the axes of the body that it is in, and not along those of the points, which would
        // then be others than the ones held. So one that is turned gets a body of its own that is turned.
        let is_turned = matches!(soft.form, SoftForm::Solid { cells: Some(_), .. }) && own.turn[1..].iter().any(|part| part.abs() > STRAIGHT);
        let Pose { at, turn } = if is_turned { Pose::HERE } else { own };
        let depth = depth + usize::from(is_turned);
        let material = &soft.material;
        let (young, poisson) = (material.young.unwrap_or(0.0), soft.poisson());
        let strain = material.yields.map(|most| most / young);
        // The flexes of MuJoCo are as thick as their radius says when they touch things.
        let (dimension, elements, radius, how) = match &soft.form {
            SoftForm::Solid { tetrahedra, cells } => {
                let how = cells.map_or(String::new(), |cells| {
                    format!(" dof=\"quadratic\" cellcount=\"{} {} {}\"", cells[0], cells[1], cells[2])
                });
                (3, tetrahedra.as_flattened(), 0.0, how)
            }
            SoftForm::Sheet { triangles, thickness } => (2, triangles.as_flattened(), thickness / 2.0, String::new()),
            SoftForm::Wire { radius } => (1, &[][..], *radius, String::new()),
        };
        let line: Vec<u32> = (1..soft.points.len() as u32).flat_map(|point| [point - 1, point]).collect();
        let elements = if elements.is_empty() { &line } else { elements };
        let name = escaped(&soft.name);
        let points = list(soft.points.as_flattened());
        if is_turned {
            self.line(depth - 1, &format!("<body name=\"{name}.frame\" pos=\"{}\" quat=\"{}\">", list(&own.at), list(&own.turn)));
        }
        self.line(
            depth,
            &format!(
                "<flexcomp name=\"{name}\" type=\"direct\" dim=\"{dimension}\"{how} radius=\"{radius}\" mass=\"{}\" \
                 pos=\"{}\" quat=\"{}\" point=\"{points}\" element=\"{}\">",
                soft.mass * soft.free_share(),
                list(&at),
                list(&turn),
                whole(elements)
            ),
        );
        let depth = depth + 1;
        let contact = match (&soft.form, soft.folds()) {
            (SoftForm::Sheet { .. }, true) => format!("selfcollide=\"auto\" ipc=\"true\" {FIRM}"),
            (SoftForm::Solid { .. }, _) => format!("selfcollide=\"none\" {FIRM_SOLID}"),
            _ => format!("selfcollide=\"none\" {FIRM}"),
        };
        let all = kinds_touched(self.world.softs.len(), |_| false, |_| true);
        self.line(
            depth,
            &format!(
                "<contact contype=\"{}\" conaffinity=\"{all}\" condim=\"3\" friction=\"{} 0.005 0.0001\" priority=\"1\" {contact}/>",
                kind(index),
                material.friction
            ),
        );
        if let Some(held) = holder {
            self.line(depth, &format!("<pin id=\"{}\"/>", whole(&held.points)));
        }
        let more = match soft.form {
            SoftForm::Solid { .. } => {
                let yields = material.yields.map(|most| yields_at(most, young, poisson));
                let yields = yields.map_or(String::new(), |strain| format!(" yield=\"{strain}\""));
                format!("damping=\"{SOLID_CALMS}\"{yields}")
            }
            SoftForm::Sheet { thickness, .. } => {
                let yields = strain.map_or(String::new(), |strain| format!(" yield=\"{strain} {}\"", FLAT_YIELDS * strain));
                format!("damping=\"{SHEET_CALMS}\" elastic2d=\"both\" thickness=\"{thickness}\"{yields}")
            }
            SoftForm::Wire { .. } => {
                // It keeps its length by a condition, and has no stretch of its own.
                self.line(depth, "<edge equality=\"true\" solref=\"0.002 1\" solimp=\"0.9999 0.9999 0.0001\"/>");
                let yields = strain.map_or(String::new(), |strain| format!(" yield=\"0 {}\"", ROUND_YIELDS * strain));
                format!("damping=\"{}\"{yields}", damps_for(material.damping, soft.slowest_swing()))
            }
        };
        self.line(depth, &format!("<elasticity young=\"{young}\" poisson=\"{poisson}\" {more}/>"));
        self.line(depth - 1, "</flexcomp>");
        if is_turned {
            self.line(depth - 2, "</body>");
        }
    }

    /// A soft part goes along with the first body that holds it. Every other one is tied to its points.
    pub(super) fn held_twice(&self) -> Vec<String> {
        let mut lines = Vec::new();
        // As firm as steps of this length can be. MuJoCo's own ties give way by more than a stiff wire sags.
        let settles = 2.0 * self.world.step;
        for soft in &self.world.softs {
            let name = escaped(&soft.name);
            let first = soft.held.first().map_or(&[][..], |held| &held.points);
            for held in soft.held.iter().skip(1) {
                let body = escaped(&self.world.bodies[held.body].name);
                for point in held.points.iter().filter(|point| !first.contains(point)) {
                    lines.push(format!(
                        "<connect body1=\"{name}_{point}\" body2=\"{body}\" anchor=\"0 0 0\" solref=\"{settles} 1\" \
                         solimp=\"0.9999 0.9999 0.0001\"/>"
                    ));
                }
            }
        }
        lines
    }
}

impl Soft {
    /// How much of the mass MuJoCo is told. Of a coarse grid it gives the points that are held none, and all of it to the
    /// others. By Simpson's rule a point half-way along a cell has four times the share of an end, or two times where cells meet.
    fn free_share(&self) -> f64 {
        if matches!(self.form, SoftForm::Wire { .. }) {
            // The points that are held are not spread evenly, and every point gets the same.
            let free = self.points.len() - self.pinned().iter().filter(|is_pinned| **is_pinned).count();
            let (all, loose, _) = self.lengths();
            return if free == 0 { 1.0 } else { loose / all * self.points.len() as f64 / free as f64 };
        }
        let (SoftForm::Solid { cells: Some(cells), .. }, Some(held)) = (&self.form, self.held.first()) else { return 1.0 };
        let [_, y, z] = cells.map(|count| 2 * count + 1);
        let along = |at: [u32; 3]| (0..3).map(|axis| f64::from(weighs(at[axis], cells[axis]))).product::<f64>();
        let share = |point: &u32| along([point / (y * z), point / z % y, point % z]);
        let whole = cells.iter().map(|count| f64::from(6 * count)).product::<f64>();
        1.0 - held.points.iter().map(share).sum::<f64>() / whole
    }

    /// Which points go along with the body that holds it first.
    fn pinned(&self) -> Vec<bool> {
        let mut pinned = vec![false; self.points.len()];
        self.held.first().into_iter().flat_map(|held| &held.points).for_each(|point| pinned[*point as usize] = true);
        pinned
    }

    /// How long a wire is, how much of it is not held, and its longest free piece with whether both ends of that are held.
    fn lengths(&self) -> (f64, f64, (f64, bool)) {
        let pinned = self.pinned();
        let mut held = pinned.clone();
        self.held.iter().flat_map(|held| &held.points).for_each(|point| held[*point as usize] = true);
        let piece = |from: usize| length(less(self.points[from + 1], self.points[from]));
        let pieces = 1..self.points.len();
        let all = pieces.clone().map(|end| piece(end - 1)).sum();
        let loose = pieces.filter(|end| !(pinned[*end] && pinned[end - 1])).map(|end| piece(end - 1)).sum();
        (all, loose, longest_free(self.points.len(), 0.0, |point| held[point], piece))
    }

    /// How fast the slowest bend of a wire swings, in radians a second.
    pub(in crate::world) fn slowest_swing(&self) -> f64 {
        let (SoftForm::Wire { radius }, Some(young)) = (&self.form, self.material.young) else { return 0.0 };
        let (all, _, (free, is_held_twice)) = self.lengths();
        // Of a rod that is held at one end, and at both.
        let shape = if is_held_twice { 22.37 } else { 3.516 };
        let stiffness = young * std::f64::consts::PI * radius.powi(4) / 4.0;
        shape * (stiffness * all / self.mass).sqrt() / (free * free)
    }
}

/// The surface of a shape, if it is made of triangles or can easily be. The others touch as they are.
fn outside(form: &Form) -> Option<Cow<'_, Surface>> {
    match form {
        Form::Mesh(surface) => Some(Cow::Borrowed(surface)),
        Form::Box(half) => {
            let corner = |i: usize| std::array::from_fn(|axis| if i >> axis & 1 == 0 { -half[axis] } else { half[axis] });
            let squares = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
            let triangles = squares.iter().flat_map(|[a, b, c, d]| [[*a, *b, *c], [*a, *c, *d]]).collect();
            Some(Cow::Owned(Surface { points: (0..8).map(corner).collect(), triangles }))
        }
        _ => None,
    }
}

fn whole(values: &[u32]) -> String {
    let mut text = String::new();
    for value in values {
        let _ = write!(text, "{value} ");
    }
    text.truncate(text.trim_end().len());
    text
}
