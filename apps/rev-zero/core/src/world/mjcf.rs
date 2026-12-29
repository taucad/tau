//! Writes a world as MuJoCo's own format, for our solver and for anybody else's.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

use super::pose::{Pose, Vector, add, cross, length, less, times};
use super::{Body, Drive, Form, Hold, Joint, Kind, Motion, Pair, Shape, Surface, World};

/// A world as text, and the meshes it names.
#[derive(Clone, Debug, Default)]
pub struct Mjcf {
    /// Bodies, joints and tendons have the names they have in the world.
    pub text: String,
    /// The files the text names, in MuJoCo's binary format for meshes.
    pub files: Vec<(String, Vec<u8>)>,
    /// For each tie of the world, which of MuJoCo's equality constraints hold it. None for a reach, which is a tendon.
    pub ties: Vec<Vec<usize>>,
}

/// How far a contact swings in a step, in radians. More would let a bounce depend on where in a step things meet, and less
/// lets them sink in deeper: now 1.7 mm at 1 m/s.
const SWING: f64 = 0.3;
/// How much of what a contact is off by the solver puts right, at a millimetre and more.
const HARD: f64 = 0.99;
/// How many steps the solver takes to put right what a limit or a tie is off by. Two is the least it can.
const STEPS_TO_SETTLE: f64 = 4.0;
/// Half the distance between the two points that make a hinge of a tie, in metres.
const HINGE: f64 = 0.02;
/// How far from its centre the lean of a ball joint is measured, in metres.
const LEAN: f64 = 0.1;
/// Square metres. MuJoCo refuses a mesh with a smaller triangle.
const SMALLEST_TRIANGLE: f64 = 1e-13;

/// Numbers with a space between them, each as short as it can be without losing a digit.
fn list(values: &[f64]) -> String {
    let mut text = String::new();
    for value in values {
        if !text.is_empty() {
            text.push(' ');
        }
        // Adding zero makes the two zeros one.
        let _ = write!(text, "{}", value + 0.0);
    }
    text
}

fn escaped(name: &str) -> String {
    name.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

/// How often a bounce is tried, from as many depths that the first step can end at.
const TRIES: u32 = 16;

/// The share of the energy that a bounce keeps when each step takes `lost` of the speed. Speed is in depth to a step.
fn kept(lost: f64) -> f64 {
    let bounce = |start: u32| {
        let (mut depth, mut speed) = ((f64::from(start) + 0.5) / f64::from(TRIES), 1.0);
        // One that is over in time is over long before this.
        for _ in 0..100 {
            // It pushes and never pulls, so a damped one lets go before it is all the way out.
            speed -= (SWING * SWING * depth + lost * speed).max(0.0);
            depth += speed;
            if depth <= 0.0 {
                break;
            }
        }
        speed * speed
    };
    (0..TRIES).map(bounce).sum::<f64>() / f64::from(TRIES)
}

/// MuJoCo's two numbers for a contact that gives back this share of the speed: a time in seconds and a damping ratio.
/// A contact is a spring and a damper, and is over in a few steps. So it is tried step by step, and not worked out for a
/// smooth motion.
fn contact(bounce: f64, step: f64) -> (f64, f64) {
    let (mut low, mut high) = (1e-3, 1.0);
    for _ in 0..30 {
        let middle = (low + high) / 2.0;
        if kept(middle) > bounce * bounce { low = middle } else { high = middle }
    }
    let time = 2.0 * step / (HARD * high);
    (time, step / (HARD * time * SWING))
}

/// MuJoCo's binary mesh: how many points, normals, places on a picture and triangles, and then all of them.
fn binary(surface: &Surface) -> Vec<u8> {
    let is_seen = |triangle: &&[u32; 3]| {
        let [a, b, c] = triangle.map(|i| surface.points[i as usize]);
        length(cross(less(b, a), less(c, a))) / 2.0 > SMALLEST_TRIANGLE
    };
    let triangles: Vec<&[u32; 3]> = surface.triangles.iter().filter(is_seen).collect();
    let mut bytes = Vec::with_capacity(16 + 12 * (surface.points.len() + triangles.len()));
    for count in [surface.points.len(), 0, 0, triangles.len()] {
        bytes.extend_from_slice(&(count as i32).to_le_bytes());
    }
    for value in surface.points.as_flattened() {
        bytes.extend_from_slice(&(*value as f32).to_le_bytes());
    }
    for index in triangles.into_iter().flatten() {
        bytes.extend_from_slice(&(*index as i32).to_le_bytes());
    }
    bytes
}

struct Writer<'a> {
    world: &'a World,
    /// The joint each body hangs on.
    hangs: Vec<Option<&'a Joint>>,
    carried: Vec<Vec<usize>>,
    /// Points on bodies, by the body, with their names. The ground's come last.
    sites: Vec<Vec<(String, Vector)>>,
    settle: f64,
    meshes: HashMap<*const Surface, usize>,
    out: Mjcf,
}

/// The world as MuJoCo reads it.
pub fn mjcf(world: &World) -> Mjcf {
    let count = world.bodies.len();
    let mut writer = Writer {
        world,
        hangs: vec![None; count],
        carried: vec![Vec::new(); count],
        sites: vec![Vec::new(); count + 1],
        settle: STEPS_TO_SETTLE * world.step,
        meshes: HashMap::new(),
        out: Mjcf::default(),
    };
    for joint in &world.joints {
        writer.hangs[joint.body] = Some(joint);
        if let Some(carrier) = joint.carrier {
            writer.carried[carrier].push(joint.body);
        }
    }
    writer.write();
    writer.out
}

impl Writer<'_> {
    fn line(&mut self, depth: usize, text: &str) {
        self.out.text.push_str(&"  ".repeat(depth));
        self.out.text.push_str(text);
        self.out.text.push('\n');
    }

    fn write(&mut self) {
        let world = self.world;
        let tendons = self.tendons();
        self.line(0, "<mujoco model=\"Rev0\">");
        self.line(1, "<compiler angle=\"radian\" balanceinertia=\"true\" boundinertia=\"1e-14\"/>");
        let (step, gravity) = (world.step, list(&world.gravity));
        self.line(
            1,
            &format!(
                "<option timestep=\"{step}\" gravity=\"{gravity}\" integrator=\"implicitfast\" cone=\"elliptic\" \
                 impratio=\"10\" fricmix=\"geometric\">"
            ),
        );
        // Bodies on a joint do collide where the author wants it. The others are left out one by one below.
        self.line(2, "<flag filterparent=\"disable\"/>");
        self.line(1, "</option>");
        let settle = self.settle;
        self.line(1, "<default>");
        self.line(2, &format!("<geom solimp=\"0.95 {HARD} 0.001\"/>"));
        self.line(2, &format!("<joint solreflimit=\"{settle} 1\"/>"));
        self.line(2, &format!("<equality solref=\"{settle} 1\"/>"));
        self.line(2, &format!("<tendon solreflimit=\"{settle} 1\"/>"));
        // What stands on it says how it slides and bounces, as if the floor were of the same material.
        self.line(2, "<default class=\"floor\"><geom type=\"plane\" size=\"0 0 1\" priority=\"-1\"/></default>");
        self.line(1, "</default>");

        self.assets();
        self.line(1, "<worldbody>");
        if let Some(height) = world.floor {
            self.line(2, &format!("<geom name=\"floor\" class=\"floor\" pos=\"0 0 {height}\"/>"));
        }
        self.points(world.bodies.len(), 2);
        for body in 0..world.bodies.len() {
            if self.hangs[body].is_none_or(|joint| joint.carrier.is_none()) {
                self.body(body, &Pose::HERE, 2);
            }
        }
        self.line(1, "</worldbody>");
        self.contacts();
        self.section("tendon", &tendons);
        let ties = self.ties();
        self.section("equality", &ties);
        let motors = self.motors();
        self.section("actuator", &motors);
        self.line(0, "</mujoco>");
    }

    fn section(&mut self, name: &str, lines: &[String]) {
        if lines.is_empty() {
            return;
        }
        self.line(1, &format!("<{name}>"));
        for line in lines {
            self.line(2, line);
        }
        self.line(1, &format!("</{name}>"));
    }

    fn assets(&mut self) {
        let mut lines = Vec::new();
        for shape in self.world.bodies.iter().flat_map(|body| &body.shapes) {
            let Form::Mesh(surface) = &shape.form else { continue };
            let next = self.meshes.len();
            if *self.meshes.entry(Arc::as_ptr(surface)).or_insert(next) == next {
                let file = format!("shape-{next}.msh");
                lines.push(format!("<mesh name=\"shape-{next}\" file=\"{file}\" inertia=\"convex\"/>"));
                self.out.files.push((file, binary(surface)));
            }
        }
        self.section("asset", &lines);
    }

    fn points(&mut self, body: usize, depth: usize) {
        for (name, at) in std::mem::take(&mut self.sites[body]) {
            self.line(depth, &format!("<site name=\"{}\" pos=\"{}\"/>", escaped(&name), list(&at)));
        }
    }

    fn body(&mut self, index: usize, carrier: &Pose, depth: usize) {
        let body: &Body = &self.world.bodies[index];
        let Pose { at, turn } = carrier.inverse().after(&body.place);
        let name = escaped(&body.name);
        self.line(depth, &format!("<body name=\"{name}\" pos=\"{}\" quat=\"{}\">", list(&at), list(&turn)));
        let depth = depth + 1;
        match self.hangs[index] {
            Some(joint) => self.joint(joint, &body.place, depth),
            None if body.kind == Kind::Free => self.line(depth, "<freejoint align=\"false\"/>"),
            None => {}
        }
        let mass = &body.mass;
        if mass.kilograms > 0.0 {
            let (kilograms, center, inertia) = (mass.kilograms, list(&mass.center), list(&mass.inertia));
            self.line(depth, &format!("<inertial mass=\"{kilograms}\" pos=\"{center}\" fullinertia=\"{inertia}\"/>"));
        }
        for shape in &body.shapes {
            let line = self.shape(shape);
            self.line(depth, &line);
        }
        self.points(index, depth);
        for other in std::mem::take(&mut self.carried[index]) {
            self.body(other, &body.place, depth);
        }
        self.line(depth - 1, "</body>");
    }

    fn joint(&mut self, joint: &Joint, body: &Pose, depth: usize) {
        let back = body.inverse();
        let (at, axis) = (list(&back.apply(joint.at)), list(&back.turned(joint.axis)));
        let name = escaped(&joint.name);
        let (kind, limits) = match joint.motion {
            Motion::Turn { limits } => ("hinge", limits),
            Motion::Slide { limits } => ("slide", limits),
            Motion::Ball { .. } => {
                self.line(depth, &format!("<joint name=\"{name}\" type=\"ball\" pos=\"{at}\"/>"));
                return;
            }
            Motion::Hold => return,
        };
        let mut line = format!("<joint name=\"{name}\" type=\"{kind}\" pos=\"{at}\" axis=\"{axis}\" ref=\"{}\"", joint.position);
        if let Some(limits) = limits {
            let _ = write!(line, " range=\"{}\"", list(&limits));
        }
        if let Some(drive) = joint.drive.filter(is_spring) {
            let Drive { stiffness, damping, target, .. } = drive;
            let _ = write!(line, " stiffness=\"{stiffness}\" springref=\"{target}\" damping=\"{damping}\"");
            if let Some(yields) = drive.yields {
                let _ = write!(line, " springyield=\"{yields}\"");
            }
        }
        if joint.friction > 0.0 {
            let _ = write!(line, " frictionloss=\"{}\"", joint.friction);
        }
        self.line(depth, &(line + "/>"));
    }

    fn shape(&self, shape: &Shape) -> String {
        let (kind, size) = match &shape.form {
            Form::Box(half) => ("box", list(half)),
            Form::Ellipsoid([x, y, z]) if x == y && y == z => ("sphere", list(&[*x])),
            Form::Ellipsoid(radii) => ("ellipsoid", list(radii)),
            Form::Cylinder(radius, half) => ("cylinder", list(&[*radius, *half])),
            Form::Capsule(radius, half) => ("capsule", list(&[*radius, *half])),
            Form::Plane => ("plane", "0 0 1".to_owned()),
            Form::Mesh(surface) => ("mesh", self.meshes.get(&Arc::as_ptr(surface)).map_or(0, |index| *index).to_string()),
        };
        let size = if kind == "mesh" { format!("mesh=\"shape-{size}\"") } else { format!("size=\"{size}\"") };
        let (at, turn) = (list(&shape.place.at), list(&shape.place.turn));
        let material = &shape.material;
        // MuJoCo's own values for the two that nobody stated. It looks at them only when asked to.
        let friction = list(&[material.friction, material.spin.unwrap_or(0.005), material.roll.unwrap_or(0.0001)]);
        let ways = match (material.spin, material.roll) {
            (_, Some(_)) => " condim=\"6\"",
            (Some(_), None) => " condim=\"4\"",
            (None, None) => "",
        };
        let (settle, damping) = contact(material.bounce, self.world.step);
        format!("<geom type=\"{kind}\" {size} pos=\"{at}\" quat=\"{turn}\" friction=\"{friction}\"{ways} solref=\"{settle} {damping}\"/>")
    }

    fn contacts(&mut self) {
        let name = |body: usize| escaped(&self.world.bodies[body].name);
        let apart = self.world.apart.iter();
        let lines: Vec<_> =
            apart.map(|[a, b]| format!("<exclude body1=\"{}\" body2=\"{}\"/>", name(*a), name(*b))).collect();
        self.section("contact", &lines);
    }

    /// A point of the world as a body has it.
    fn on(&self, body: Option<usize>, at: Vector) -> Vector {
        body.map_or(at, |body| self.world.bodies[body].place.inverse().apply(at))
    }

    /// A string between two points that keeps its length within a range.
    fn string(&mut self, name: &str, bodies: Pair, points: [Vector; 2], range: [f64; 2]) -> String {
        for (side, (body, at)) in bodies.into_iter().zip(points).enumerate() {
            let own = self.on(body, at);
            self.sites[body.unwrap_or(self.world.bodies.len())].push((format!("{name}.{side}"), own));
        }
        let (name, range) = (escaped(name), list(&range));
        format!("<spatial name=\"{name}\" range=\"{range}\"><site site=\"{name}.0\"/><site site=\"{name}.1\"/></spatial>")
    }

    fn tendons(&mut self) -> Vec<String> {
        let mut lines = Vec::new();
        for joint in &self.world.joints {
            // MuJoCo limits a ball by how far it turns in any way, twisting too. A string between two points of the axis
            // limits only how far it leans.
            if let Motion::Ball { cone: Some(cone) } = joint.motion {
                let at = add(joint.at, times(joint.axis, LEAN));
                let most = 2.0 * LEAN * (cone / 2.0).sin();
                lines.push(self.string(&joint.name, [joint.carrier, Some(joint.body)], [at, at], [0.0, most]));
            }
        }
        for tie in &self.world.ties {
            if let Hold::Reach { bodies, points, least, most } = tie.hold {
                lines.push(self.string(&tie.name, bodies, points, [least, most.unwrap_or(1e6)]));
            }
        }
        lines
    }

    fn ties(&mut self) -> Vec<String> {
        let mut lines = Vec::new();
        let named = |bodies: Pair| -> Option<(String, usize, Option<usize>)> {
            // The first has to be a body. The ground can only be the second.
            let (first, second) = match bodies {
                [Some(first), second] => (first, second),
                [None, Some(second)] => (second, None),
                [None, None] => return None,
            };
            let name = |body: usize| escaped(&self.world.bodies[body].name);
            let other = second.map_or(String::new(), |body| format!(" body2=\"{}\"", name(body)));
            Some((format!("body1=\"{}\"{other}", name(first)), first, second))
        };
        let mut ties = Vec::with_capacity(self.world.ties.len());
        for tie in &self.world.ties {
            let start = lines.len();
            let name = escaped(&tie.name);
            match &tie.hold {
                Hold::Follow { joint, leader, ratio } => {
                    let [own, other] = [joint, leader].map(|joint| escaped(&self.world.joints[*joint].name));
                    lines.push(format!(
                        "<joint name=\"{name}\" joint1=\"{own}\" joint2=\"{other}\" polycoef=\"0 {ratio} 0 0 0\"/>"
                    ));
                }
                Hold::Meet { bodies, at } => {
                    let Some((between, first, _)) = named(*bodies) else { continue };
                    let anchor = list(&self.on(Some(first), *at));
                    lines.push(format!("<connect name=\"{name}\" {between} anchor=\"{anchor}\"/>"));
                }
                // Two points on its axis leave it nothing but to turn about it.
                Hold::Hinge { bodies, at, axis } => {
                    let Some((between, first, _)) = named(*bodies) else { continue };
                    for (side, way) in [-HINGE, HINGE].into_iter().enumerate() {
                        let anchor = list(&self.on(Some(first), add(*at, times(*axis, way))));
                        lines.push(format!("<connect name=\"{name}.{side}\" {between} anchor=\"{anchor}\"/>"));
                    }
                }
                Hold::Weld { bodies, at } => {
                    let Some((between, _, second)) = named(*bodies) else { continue };
                    let anchor = list(&self.on(second, *at));
                    lines.push(format!("<weld name=\"{name}\" {between} anchor=\"{anchor}\"/>"));
                }
                Hold::Reach { .. } => {}
            }
            ties.push((start..lines.len()).collect());
        }
        self.out.ties = ties;
        lines
    }

    /// The drives that a joint's own spring cannot be: those with a greatest force or a speed.
    fn motors(&self) -> Vec<String> {
        let driven = self.world.joints.iter().filter_map(|joint| Some((joint, joint.drive.filter(|drive| !is_spring(drive))?)));
        driven
            .map(|(joint, drive)| {
                let name = escaped(&joint.name);
                let Drive { stiffness, damping, target, speed, most, .. } = drive;
                let push = list(&[stiffness * target + damping * speed, -stiffness, -damping]);
                let range = most.map_or(String::new(), |most| format!(" forcerange=\"{}\"", list(&[-most, most])));
                format!(
                    "<general name=\"{name}\" joint=\"{name}\" gainprm=\"0\" biastype=\"affine\" biasprm=\"{push}\"{range}/>"
                )
            })
            .collect()
    }
}

/// Whether a joint's own spring can be this drive. Only that one can stay bent.
fn is_spring(drive: &Drive) -> bool {
    drive.yields.is_some() || (drive.most.is_none() && drive.speed == 0.0)
}
