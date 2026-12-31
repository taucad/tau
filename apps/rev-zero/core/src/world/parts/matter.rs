//! What bodies and soft parts are made of: what they carry, how they answer when they change shape, and what they are to
//! what touches them.
//!
//! Nothing here decides: a body is six points (`six_points_carry`), a cell of something soft is one linear law on each mix of
//! its ways (`soft_means`), and what stays dented is rubbed inside (`dented_means`).

use std::f64::consts::PI;
use std::sync::Arc;

use super::{Builder, frame_of, number, region};
use crate::laws::{
    Cells, Counts, Curve, Dim, EACH, Every, Feel, Field, Measure, Over, Own, Part, Placed, Point, Prim, Region, Shape as Law, Signal, Skin,
};
use crate::protocol::softs::damps_for;
use crate::world::mass::Mass;
use crate::world::pose::{Vector, add, less, times};
use crate::world::{Body, Form, MaterialValues, Pose, Soft, SoftForm};

/// The numbers of parts that hold for each of many begin here, so that none is that of another part.
pub const FIRST_EVERY: u32 = 1 << 24;
/// Seconds. How soon what is soft stops to swing: the damping of each law is its stiffness times this. A wire has its own from
/// its material.
pub const SOLID_CALMS: f64 = 0.002;
pub const SHEET_CALMS: f64 = 0.0001;
/// The outer fibres of a bar start to yield, and the bend goes on until all of it has. A law has one point where it gives way
/// at once, so that is put where the whole of the bar yields: a flat one holds 1.5 times as much by then, and a round one 1.7
/// times.
pub const FLAT_YIELDS: f64 = 1.5;
pub const ROUND_YIELDS: f64 = 1.7;
/// What keeps its volume altogether has no stiffness against a change of it, but an infinite one. This is as near as a number
/// comes to that.
const KEEPS_VOLUME: f64 = 0.4999;

/// The shares of a law that is alike in all directions: of all stretches together, and of each way that changes the shape.
struct Alike {
    swell: f64,
    shear: f64,
}

impl Alike {
    fn solid(young: f64, poisson: f64) -> Self {
        Self { swell: young * poisson / ((1.0 + poisson) * (1.0 - 2.0 * poisson)), shear: young / (2.0 * (1.0 + poisson)) }
    }

    /// Where nothing presses on it from above and below.
    fn sheet(young: f64, poisson: f64) -> Self {
        Self { swell: young * poisson / (1.0 - poisson * poisson), shear: young / (2.0 * (1.0 + poisson)) }
    }

    /// Young's modulus and how much thinner it gets.
    fn read_solid(&self) -> [f64; 2] {
        let Self { swell, shear } = self;
        [shear * (3.0 * swell + 2.0 * shear) / (swell + shear), swell / (2.0 * (swell + shear))]
    }

    fn read_sheet(&self) -> [f64; 2] {
        let poisson = self.swell / (self.swell + 2.0 * self.shear);
        [2.0 * self.shear * (1.0 + poisson), poisson]
    }
}

/// How much of a strength of a stretch a sheet of this thickness has for a bend.
fn bends(thickness: f64) -> f64 {
    thickness * thickness / 12.0
}

/// The second moments of a round bar: against a bend, and against a twist.
fn round_bar(radius: f64) -> [f64; 2] {
    let bend = PI * radius.powi(4) / 4.0;
    [bend, 2.0 * bend]
}

impl Builder<'_> {
    /// Six points, two on each of its own axes, each with a sixth of the mass, and what pulls each of them down.
    pub(super) fn body(&mut self, index: usize, body: &Body) {
        let frame = frame_of(Some(index));
        let mass = &body.mass;
        if mass.kilograms > 0.0 {
            let (axes, far) = mass.points();
            for (axis, far) in axes.into_iter().zip(far) {
                for side in [far, -far] {
                    self.model.points.push(Point { frame, at: add(mass.center, times(axis, side)) });
                    let point = self.model.points.len() as u32 - 1;
                    let places: Vec<Measure> = (0..3).map(|way| Prim::Place { frame: 0, point, way }.into()).collect();
                    let share = mass.kilograms / 6.0;
                    self.part(places.clone(), Law::Carries(share));
                    self.falls(places, share);
                }
            }
        }
        for shape in &body.shapes {
            let Pose { at, turn } = shape.place;
            let region = self.region(&shape.form);
            self.placed(Placed { frame, at, turn, region }, Some(feel(&shape.material, shape.sticks)));
        }
    }

    pub(super) fn floor(&mut self, height: f64) {
        let Pose { turn, .. } = Pose::HERE;
        self.placed(Placed { frame: 0, at: [0.0, 0.0, height], turn, region: Region::Half }, None);
    }

    fn falls(&mut self, places: Vec<Measure>, mass: f64) {
        let gravity = self.of.gravity;
        if gravity != [0.0; 3] {
            self.part(places, Law::Gives(gravity.map(|way| number(mass * way)).to_vec()));
        }
    }

    fn placed(&mut self, placed: Placed, feel: Option<Feel>) {
        self.model.regions.push(placed);
        self.model.skins.push(Skin { region: self.model.regions.len() as u32 - 1, feel });
    }

    fn region(&mut self, form: &Form) -> Region {
        region(form, |surface| {
            let known = self.model.stores.iter().position(|own| Arc::ptr_eq(own, surface));
            known.unwrap_or_else(|| {
                self.model.stores.push(Arc::clone(surface));
                self.model.stores.len() - 1
            }) as u32
        })
    }

    fn every(&mut self, field: u32, over: Over, laws: Vec<(Vec<Measure>, Law)>) {
        let first = FIRST_EVERY + self.model.every.iter().map(|every| every.parts.len() as u32).sum::<u32>();
        let parts = (first..).zip(laws).map(|(id, (measures, law))| Part::new(id, measures, law)).collect();
        self.model.every.push(Every { field, over, parts });
    }

    pub(super) fn soft(&mut self, soft: &Soft) {
        let field = self.model.fields.len() as u32;
        let Pose { at, turn } = soft.place;
        let (cells, dim, thick) = match &soft.form {
            SoftForm::Solid { tetrahedra, cells: None } => (Cells::Tetrahedra(tetrahedra.clone()), 3, 0.0),
            SoftForm::Solid { tetrahedra, cells: Some(counts) } => {
                (Cells::Blocks { counts: *counts, points: soft.points.clone(), tetrahedra: tetrahedra.clone() }, 3, 0.0)
            }
            SoftForm::Sheet { triangles, thickness } => (Cells::Triangles(triangles.clone()), 2, thickness / 2.0),
            SoftForm::Wire { radius } => (Cells::Line, 1, *radius),
        };
        self.model.fields.push(Field { at, turn, nodes: soft.nodes(), cells });
        let region = Region::Cells { dim, store: field };
        let region = if thick > 0.0 { region.round(false, thick) } else { region };
        self.placed(Placed { frame: 0, at: [0.0; 3], turn: Pose::HERE.turn, region }, Some(feel(&soft.material, 0.0)));

        let first = FIRST_EVERY + self.model.every.iter().map(|every| every.parts.len() as u32).sum::<u32>();
        self.names.parts.insert(first, soft.name.clone());
        let places = || (0..3).map(|way| Prim::Level { field, node: EACH, way }.into()).collect();
        let mut carried = vec![(places(), Law::Carries(soft.mass))];
        if self.of.gravity != [0.0; 3] {
            carried.push((places(), Law::Gives(self.of.gravity.map(|way| number(soft.mass * way)).to_vec())));
        }
        self.every(field, Over::Nodes, carried);
        let laws = self.shape_laws(field, soft);
        self.every(field, Over::Cells, laws);

        // What is held goes where a point of the body goes.
        self.names.parts.insert(self.next(), soft.name.clone());
        for held in &soft.held {
            for node in &held.points {
                let start = self.model.fields[field as usize].nodes[*node as usize];
                let point = self.point(Some(held.body), soft.place.apply(start));
                let apart = |way| {
                    let own: Measure = Prim::Level { field, node: *node, way }.into();
                    own.less(Prim::Place { frame: 0, point, way }.into())
                };
                self.part((0..3).map(apart).collect(), Law::Bounds { lo: Some(0.0), hi: Some(0.0) });
            }
        }
    }

    /// How a cell answers when its shape changes.
    fn shape_laws(&mut self, field: u32, soft: &Soft) -> Vec<(Vec<Measure>, Law)> {
        let material = &soft.material;
        let (young, yields) = (material.young.unwrap_or(0.0), material.yields);
        let poisson = material.poisson.unwrap_or(0.3).min(KEEPS_VOLUME);
        match soft.form {
            SoftForm::Solid { .. } => {
                // Only a change of shape gives way, and not one of volume. A bar that is pulled with the stress it yields at
                // has this much of it. A shear counts twice in the size of a change of shape, once for each side.
                let most = yields.map(|most| most * (2.0_f64 / 3.0).sqrt());
                let half = std::f64::consts::FRAC_1_SQRT_2;
                self.alike(field, 0, [3, 3], &Alike::solid(young, poisson), 1.0, SOLID_CALMS, most.map(|most| (most, half, true)))
            }
            SoftForm::Sheet { thickness, .. } => {
                let alike = Alike::sheet(young, poisson);
                let half = std::f64::consts::FRAC_1_SQRT_2;
                let stretch = yields.map(|most| (most * thickness, half, false));
                let bend = yields.map(|most| (FLAT_YIELDS * most * thickness * thickness / 6.0, half, false));
                let mut laws = self.alike(field, 0, [2, 1], &alike, thickness, SHEET_CALMS, stretch);
                laws.extend(self.alike(field, 3, [2, 1], &alike, thickness * bends(thickness), SHEET_CALMS, bend));
                laws
            }
            SoftForm::Wire { radius } => {
                let [bend, twist] = round_bar(radius);
                let calms = damps_for(material.damping, soft.slowest_swing());
                let most = yields.map(|most| ROUND_YIELDS * most * bend / radius);
                let own = most.map(|_| self.inside(field, 2, Dim { length: -1, ..Dim::NONE }));
                let way = |way: u8| -> Measure { Prim::Slope { field, cell: EACH, way }.into() };
                let bent = |at: u8| match own {
                    Some(own) => way(1 + at).less(Prim::Own(own + u32::from(at)).into()),
                    None => way(1 + at),
                };
                let mut laws = vec![
                    linear(way(0), young * PI * radius * radius, calms),
                    linear(bent(0), young * bend, calms),
                    linear(bent(1), young * bend, calms),
                    linear(way(3), young / (2.0 * (1.0 + poisson)) * twist, calms),
                ];
                if let (Some(own), Some(most)) = (own, most) {
                    laws.push(((own..own + 2).map(|own| Prim::Own(own).into()).collect(), Law::Rubs(number(most))));
                }
                laws
            }
        }
    }

    fn inside(&mut self, field: u32, count: u32, dim: Dim) -> u32 {
        let first = self.model.owns.len() as u32;
        self.model.owns.extend((0..count).map(|_| Own { counts: Counts::Now, dim, each: Some(field) }));
        first
    }

    /// The ways from `first` on, `stretches` of them and then `shears`. All stretches together answer by `swell`, each of
    /// them by twice `shear`, and each shear by `shear`. What gives way has a most, how much a shear counts, and whether it
    /// keeps its volume.
    #[allow(clippy::too_many_arguments)]
    fn alike(
        &mut self,
        field: u32,
        first: u8,
        [stretches, shears]: [u8; 2],
        alike: &Alike,
        much: f64,
        calms: f64,
        yields: Option<(f64, f64, bool)>,
    ) -> Vec<(Vec<Measure>, Law)> {
        let all = stretches + shears;
        let dim = self.model.dim(Prim::Slope { field, cell: EACH, way: first });
        let own = yields.map(|_| self.inside(field, u32::from(all), dim));
        let way = |at: u8| -> Measure {
            let slope: Measure = Prim::Slope { field, cell: EACH, way: first + at }.into();
            match own {
                Some(own) => slope.less(Prim::Own(own + u32::from(at)).into()),
                None => slope,
            }
        };
        let together = |of: &dyn Fn(u8) -> Measure| (0..stretches).map(of).fold(Measure::default(), Measure::plus);
        let mut laws = vec![linear(together(&way), alike.swell * much, calms)];
        laws.extend((0..all).map(|at| {
            let stiffness = if at < stretches { 2.0 * alike.shear } else { alike.shear };
            linear(way(at), stiffness * much, calms)
        }));
        if let (Some(own), Some((most, shear, keeps))) = (own, yields) {
            let inside = |at: u8| -> Measure { Prim::Own(own + u32::from(at)).into() };
            let weighed = |at: u8| inside(at).times(if at < stretches { 1.0 } else { shear });
            laws.push(((0..all).map(weighed).collect(), Law::Rubs(number(most))));
            if keeps {
                laws.push((vec![together(&inside)], Law::Bounds { lo: Some(0.0), hi: Some(0.0) }));
            }
        }
        laws
    }
}

fn linear(measure: Measure, stiffness: f64, calms: f64) -> (Vec<Measure>, Law) {
    let law = Law::Responds {
        by: number(1.0),
        rest: Curve::line(stiffness, 0.0),
        resist: Curve::line(stiffness * calms, 0.0),
        within: None,
    };
    (vec![measure], law)
}

fn feel(material: &MaterialValues, sticks: f64) -> Feel {
    Feel { grip: material.friction, spin: material.spin, roll: material.roll, back: material.bounce, sticks }
}

/// What a material has to be for a cell to have these laws. The parts are in the order in which [`Builder::soft`] says them, and
/// whoever asks says them again to see whether they are.
pub fn material(form: &SoftForm, mass: f64, laws: &[Part], swing: impl Fn(&MaterialValues) -> f64, nodes: &[Vector]) -> Option<MaterialValues> {
    let stiffness = |at: usize| match &laws.get(at)?.shape {
        Law::Responds { rest, resist, .. } => Some([rest.as_line()?[0], resist.as_line()?[0]]),
        _ => None,
    };
    let most = |at: usize| match &laws.get(at)?.shape {
        Law::Rubs(Signal::Steady(most)) => Some(*most),
        _ => None,
    };
    let mut found = MaterialValues {
        name: None,
        density: 0.0,
        friction: 0.0,
        spin: None,
        roll: None,
        bounce: 0.0,
        young: None,
        poisson: None,
        yields: None,
        damping: 0.0,
    };
    let [young, poisson] = match form {
        SoftForm::Solid { .. } => {
            found.yields = most(7).map(|most| most / (2.0_f64 / 3.0).sqrt());
            Alike { swell: stiffness(0)?[0], shear: stiffness(4)?[0] }.read_solid()
        }
        SoftForm::Sheet { triangles, thickness } => {
            found.yields = most(4).map(|most| most / thickness);
            let area = |[a, b, c]: &[u32; 3]| {
                let [a, b, c] = [a, b, c].map(|node| nodes[*node as usize]);
                crate::world::pose::length(crate::world::pose::cross(less(b, a), less(c, a))) / 2.0
            };
            found.density = mass / (triangles.iter().map(area).sum::<f64>() * thickness);
            Alike { swell: stiffness(0)?[0] / thickness, shear: stiffness(3)?[0] / thickness }.read_sheet()
        }
        SoftForm::Wire { radius } => {
            let [bend, twist] = round_bar(*radius);
            let [bends, calms] = stiffness(1)?;
            found.yields = most(4).map(|most| most * radius / (ROUND_YIELDS * bend));
            let young = bends / bend;
            found.young = Some(young);
            let slowest = swing(&found);
            found.damping = if slowest > 0.0 { calms / bends * slowest / 2.0 } else { 0.0 };
            [young, young / (2.0 * stiffness(3)?[0] / twist) - 1.0]
        }
    };
    (found.young, found.poisson) = (Some(young), Some(poisson));
    Some(found)
}

impl Mass {
    /// Three axes, and how far out on each two points have to be. No body can be harder to turn about one axis than about
    /// the other two together, so what is told of one that would be is as near to it as there is.
    fn points(&self) -> ([Vector; 3], [f64; 3]) {
        let [xx, yy, zz, xy, xz, yz] = self.inertia;
        let (axes, own) = crate::world::pose::axes([[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]]);
        let all: f64 = own.iter().sum();
        (axes, own.map(|own| (3.0 * (all - 2.0 * own).max(0.0) / (2.0 * self.kilograms)).sqrt()))
    }
}
