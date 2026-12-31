//! The bodies, shapes and soft parts of a model. Nothing here decides: like all of `words.rs`, what it finds is held against
//! the model afterwards.

use std::sync::Arc;

use super::{Finder, steady};
use crate::laws::{Cells, EACH, Every, Feel, Over, Part, Prim, Region, Shape as Law, model::STILL};
use crate::world::mass::Mass;
use crate::world::parts::material;
use crate::world::pose::{Vector, less, times};
use crate::world::refusal::NotTaken;
use crate::world::{Body, Form, Held, MaterialValues, Pose, Shape, Soft, SoftForm};

const NOBODY_SAID: MaterialValues = MaterialValues {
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

/// The point whose places in the still frame a part speaks of, for one way after another.
fn place_of(part: &Part) -> Option<u32> {
    match part.measures.first()?.as_prim()? {
        Prim::Place { frame: STILL, point, way: 0 } if part.measures.len() == 3 => Some(point),
        _ => None,
    }
}

/// The point that a part says something is carried at.
pub(super) fn carried(part: &Part) -> Option<u32> {
    place_of(part).filter(|_| matches!(part.shape, Law::Carries(_)))
}

/// The node of a field and the point that it is held at.
fn held_at(part: &Part) -> Option<(u32, u32, u32)> {
    match part.measures.first()?.0[..] {
        [node, point] => match (node.of, point.of) {
            (Prim::Level { field, node, way: 0 }, Prim::Place { frame: STILL, point, way: 0 }) if node != EACH => Some((field, node, point)),
            _ => None,
        },
        _ => None,
    }
}

fn given(part: &Part) -> Option<Vector> {
    let Law::Gives(given) = &part.shape else { return None };
    match &given[..] {
        [x, y, z] => Some([steady(x)?, steady(y)?, steady(z)?]),
        _ => None,
    }
}

fn felt(feel: Feel) -> MaterialValues {
    MaterialValues { friction: feel.grip, spin: feel.spin, roll: feel.roll, bounce: feel.back, ..NOBODY_SAID }
}

impl Finder<'_> {
    /// Takes out of `left` what bodies and soft parts are made of.
    pub(super) fn matter(&mut self, left: &mut Vec<&Part>) {
        for (index, frame) in self.model.frames.iter().enumerate().filter(|(index, _)| self.loose.contains(&(*index as u32))) {
            self.out.bodies.push(Body {
                name: self.names.frames.get(&(index as u32)).cloned().unwrap_or_default(),
                parts: Vec::new(),
                place: Pose { at: frame.at, turn: frame.turn },
                mass: Mass::default(),
                kind: self.kinds[index].clone(),
                shapes: Vec::new(),
            });
        }
        let mut carried: Vec<Vec<(f64, Vector)>> = vec![Vec::new(); self.out.bodies.len()];
        let mut held: Vec<(u32, u32, u32)> = Vec::new();
        left.retain(|part| {
            if let Some(node) = held_at(part).filter(|_| matches!(part.shape, Law::Bounds { .. })) {
                held.push(node);
                return false;
            }
            let Some(point) = place_of(part).map(|point| self.model.points[point as usize]) else { return true };
            let Some(body) = self.body(point.frame) else { return true };
            // Seen from the body, wherever in it the frame of the point is.
            let at = self.out.bodies[body].place.inverse().apply(self.place(point.frame).apply(point.at));
            match &part.shape {
                Law::Carries(much) => carried[body].push((*much, at)),
                _ => match given(part) {
                    // Whether all are pulled down alike is seen when the words are held against the model.
                    Some(push) => {
                        if self.out.gravity == [0.0; 3]
                            && let Some((much, _)) = carried[body].last()
                        {
                            self.out.gravity = times(push, 1.0 / much);
                        }
                    }
                    None => return true,
                },
            }
            false
        });
        for (body, points) in self.out.bodies.iter_mut().zip(carried) {
            body.mass = Mass::of(&points);
        }
        self.out.apart = self.model.apart.iter().filter_map(|[one, other]| Some([self.body(*one)?, self.body(*other)?])).collect();
        for (field, _) in (0..).zip(&self.model.fields) {
            if self.soft(field, &held).is_none() {
                let part = self.model.every.iter().find(|every| every.field == field).and_then(|every| every.parts.first());
                self.left.push(NotTaken::Part { name: part.map_or("", |part| self.names.of(part.id)).to_owned() });
            }
        }
        self.shapes();
    }

    fn shapes(&mut self) {
        for skin in &self.model.skins {
            let placed = &self.model.regions[skin.region as usize];
            let place = self.place(placed.frame).after(&Pose { at: placed.at, turn: placed.turn });
            let own = self.body(placed.frame);
            let Some(feel) = skin.feel else {
                // What only stands there is the floor, and there is one.
                self.out.floor = Some(place.at[2]);
                continue;
            };
            let (Some(body), Some(form)) = (own, self.form(&placed.region)) else { continue };
            // The place as it is written, where that is in the body itself: nothing is lost by going there and back.
            let place = if self.model.frames[placed.frame as usize].is_loose {
                Pose { at: placed.at, turn: placed.turn }
            } else {
                self.out.bodies[body].place.inverse().after(&place)
            };
            let shape =
                Shape { name: String::new(), form, place, material: felt(feel), sticks: feel.sticks, is_filled: false, pieces: Vec::new() };
            self.out.bodies[body].shapes.push(shape);
        }
    }

    fn form(&self, region: &Region) -> Option<Form> {
        match region {
            Region::Half => Some(Form::Plane),
            Region::Bounded(store) => self.model.stores.get(*store as usize).map(|surface| Form::Mesh(Arc::clone(surface))),
            Region::Image { by, of } => (**of == Region::Point.round(false, 1.0)).then_some(Form::Ellipsoid(*by)),
            Region::Round { flat: false, radius, of } => match &**of {
                Region::Stretch { way: 2, half, of } if **of == Region::Point => Some(Form::Capsule(*radius, *half)),
                _ => None,
            },
            Region::Stretch { way: 2, half, of } => match &**of {
                Region::Round { flat: true, radius, of } if **of == Region::Point => Some(Form::Cylinder(*radius, *half)),
                Region::Stretch { way: 1, half: y, of } => match &**of {
                    Region::Stretch { way: 0, half: x, of } if **of == Region::Point => Some(Form::Box([*x, *y, *half])),
                    _ => None,
                },
                _ => None,
            },
            _ => None,
        }
    }

    fn soft(&mut self, index: u32, held: &[(u32, u32, u32)]) -> Option<()> {
        let field = &self.model.fields[index as usize];
        let of = |over: Over| self.model.every.iter().find(move |every: &&Every| every.field == index && every.over == over);
        let (nodes, cells) = (of(Over::Nodes)?, of(Over::Cells)?);
        let mass = nodes.parts.iter().find_map(|part| if let Law::Carries(much) = part.shape { Some(much) } else { None })?;
        if self.out.gravity == [0.0; 3]
            && let Some(push) = nodes.parts.iter().find_map(given)
        {
            self.out.gravity = times(push, 1.0 / mass);
        }
        // The region that touches is that of the cells, as thick as they are.
        let (thick, feel) = self.model.skins.iter().find_map(|skin| {
            let (thick, region) = match &self.model.regions[skin.region as usize].region {
                Region::Round { flat: false, radius, of } => (*radius, &**of),
                region => (0.0, region),
            };
            matches!(region, Region::Cells { store, .. } if *store == index).then_some((thick, skin.feel?))
        })?;
        let (form, points) = match &field.cells {
            Cells::Line => (SoftForm::Wire { radius: thick }, field.nodes.clone()),
            Cells::Triangles(triangles) => (SoftForm::Sheet { triangles: triangles.clone(), thickness: 2.0 * thick }, field.nodes.clone()),
            Cells::Tetrahedra(all) => (SoftForm::Solid { tetrahedra: all.clone(), cells: None }, field.nodes.clone()),
            Cells::Blocks { counts, points, tetrahedra } => {
                (SoftForm::Solid { tetrahedra: tetrahedra.clone(), cells: Some(*counts) }, points.clone())
            }
        };
        let mut soft = Soft {
            name: self.names.of(nodes.parts.first()?.id).to_owned(),
            parts: Vec::new(),
            place: Pose { at: field.at, turn: field.turn },
            points,
            form,
            mass,
            material: NOBODY_SAID,
            held: Vec::new(),
        };
        for (_, node, point) in held.iter().filter(|(own, ..)| *own == index) {
            let body = self.body(self.model.points[*point as usize].frame)?;
            match soft.held.last_mut() {
                Some(last) if last.body == body => last.points.push(*node),
                _ => soft.held.push(Held { body, points: vec![*node] }),
            }
        }
        let swing = |material: &MaterialValues| Soft { material: material.clone(), ..soft.clone() }.slowest_swing();
        let found = material(&soft.form, mass, &cells.parts, swing, &soft.points)?;
        let MaterialValues { density, young, poisson, yields, damping, .. } = found;
        soft.material = MaterialValues { density, young, poisson, yields, damping, ..felt(feel) };
        self.out.softs.push(soft);
        Some(())
    }
}

impl Mass {
    /// Of points that move as one.
    fn of(points: &[(f64, Vector)]) -> Self {
        let kilograms: f64 = points.iter().map(|(much, _)| much).sum();
        if kilograms <= 0.0 {
            return Self::default();
        }
        let center = std::array::from_fn(|i| points.iter().map(|(much, at)| much * at[i]).sum::<f64>() / kilograms);
        let about = |i: usize, j: usize| -> f64 {
            points.iter().map(|(_, at)| less(*at, center)).zip(points).map(|(at, (much, _))| much * at[i] * at[j]).sum()
        };
        let [x, y, z] = [about(0, 0), about(1, 1), about(2, 2)];
        Self { kilograms, center, inertia: [y + z, x + z, x + y, -about(0, 1), -about(0, 2), -about(1, 2)] }
    }
}
