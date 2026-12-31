//! Writes a world as MuJoCo's own format, for our solver and for anybody else's.

#[cfg(feature = "physics")]
mod run;
mod soft;
mod takes;
mod words;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

use crate::protocol::tendons::group;

use super::pose::{Pose, Vector, add, cross, length, less, times};
use super::drive::Form as DriveForm;
use super::muscle::Numbers;
use super::parts::parts;
use super::refusal::{NotTaken, Refusal};
pub use takes::TAKES;
use words::words;

use super::{
    MILLIMETRE, Body, BodyPoint, Course, Form, Hold, Joint, Kind, Motion, Pair, Pull, PullOn, Route, Shape, Guide, GuideKind, Servo, Surface, Tendon,
    World,
};

/// A world as text, and the meshes it names.
#[derive(Clone, Debug, Default)]
pub struct Mjcf {
    /// Bodies, joints and tendons have the names they have in the world. So have the flexes that soft parts become.
    pub text: String,
    /// The files the text names, in MuJoCo's binary format for meshes.
    pub files: Vec<(String, Vec<u8>)>,
    /// For each tie of the world, which of MuJoCo's equality constraints hold it. None for a reach, which is a tendon.
    pub ties: Vec<Vec<usize>>,
    /// The bodies that whoever runs the world puts where they are, by name, with where that is in the world. The text has
    /// them as bodies so heavy that nothing moves them.
    pub moved: Vec<(String, Pose, Arc<Course>)>,
}

/// How far a contact swings in a step, in radians. More would let a bounce depend on where in a step things meet, and less
/// lets them sink in deeper: now 1.7 mm at 1 m/s.
const SWING: f64 = 0.3;
/// How much of what a contact is off by the solver puts right, at a millimetre and more.
const HARD: f64 = 0.99;
/// The same where two things only just touch. Were that as hard, a box that bounces would rock from corner to corner for ever.
const YIELDING: f64 = 0.5;
/// How much of what pushes against a limit it takes up. By MuJoCo's own value a light part goes far past its limit: a jaw of
/// a clothes peg that its spring presses shut went 1.4 degrees too far.
const RIGID: f64 = 0.9999;
/// How many steps the solver takes to put right what a limit or a tie is off by. Two is the least it can.
const STEPS_TO_SETTLE: f64 = 4.0;
/// Half the distance between the two points that make a hinge of a tie, in metres.
const HINGE: f64 = 0.02;
/// How far from its centre the lean of a ball joint is measured, in metres.
const LEAN: f64 = 0.1;
/// How far what sticks is stretched before it lets go, in metres. Without this a contact ends where it stops pushing, and
/// cannot pull. With less than a fifth of a millimetre it lets go before it has pulled with all its force.
const LETS_GO: f64 = 5e-4;
/// How many times the weight of all else a body has that nothing moves but its file. Between two steps it is off by one part
/// in as many.
const UNMOVED: f64 = 1e6;
/// Metres. How large such a body is, for how hard it is to turn.
const UNMOVED_SIZE: f64 = 0.1;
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

/// The speed that a bounce is tuned for, in m/s: that of a fall from 115 mm. The surface gives way as far for any speed, so a
/// slower one bounces a little higher and a faster one a little less.
const USUAL: f64 = 1.5;

/// How much of what a contact is off by is put right at this depth, in millimetres: MuJoCo's own curve between the two values
/// of `solimp`.
fn firmness(depth: f64) -> f64 {
    let depth = depth.clamp(0.0, 1.0);
    let share = if depth < 0.5 { 2.0 * depth * depth } else { 1.0 - 2.0 * (1.0 - depth) * (1.0 - depth) };
    YIELDING + share * (HARD - YIELDING)
}

/// The share of the energy that a bounce keeps when each step takes `lost` of the speed. Speed is in depth to a step.
fn kept(lost: f64, step: f64) -> f64 {
    let millimetres = USUAL * step / MILLIMETRE;
    let weight = 9.81 * step / USUAL;
    let bounce = |start: u32| {
        let (mut depth, mut speed) = ((f64::from(start) + 0.5) / f64::from(TRIES), 1.0);
        // One that is over in time is over long before this.
        for _ in 0..100 {
            // It pushes and never pulls, so a damped one lets go before it is all the way out. What it does not put right is
            // left to the weight.
            let push = SWING * SWING * depth + lost * speed;
            let firm = if push > 0.0 { firmness(depth * millimetres) } else { 0.0 };
            speed += (1.0 - firm) * weight - firm * push / HARD;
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
        if kept(middle, step) > bounce * bounce { low = middle } else { high = middle }
    }
    let time = 2.0 * step / (HARD * high);
    (time, step / (HARD * time * SWING))
}

/// The triangles that MuJoCo takes.
fn seen(surface: &Surface) -> impl Iterator<Item = &[u32; 3]> {
    surface.triangles.iter().filter(|triangle| {
        let [a, b, c] = triangle.map(|i| surface.points[i as usize]);
        length(cross(less(b, a), less(c, a))) / 2.0 > SMALLEST_TRIANGLE
    })
}

/// MuJoCo's binary mesh: how many points, normals, places on a picture and triangles, and then all of them.
fn binary(surface: &Surface) -> Vec<u8> {
    let triangles: Vec<&[u32; 3]> = seen(surface).collect();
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

/// The same mesh as text.
fn written(surface: &Surface) -> String {
    let mut text = String::from("vertex=\"");
    for value in surface.points.as_flattened() {
        let _ = write!(text, "{} ", *value as f32 + 0.0);
    }
    text.push_str("\" face=\"");
    for index in seen(surface).flatten() {
        let _ = write!(text, "{index} ");
    }
    text.push('"');
    text
}

struct Writer<'a> {
    world: &'a World,
    /// The joints each body hangs on, by their place in the world, from what carries it on.
    hangs: Vec<Vec<usize>>,
    carried: Vec<Vec<usize>>,
    /// Points on bodies, by the body, with their names. The ground's come last.
    sites: Vec<Vec<(String, Vector)>>,
    /// The same of what tendons run over.
    rounds: Vec<Vec<(String, Form, Pose)>>,
    settle: f64,
    /// By joint.
    drives: Vec<Option<DriveForm>>,
    /// Whether the text holds its meshes and names no other file.
    is_alone: bool,
    meshes: HashMap<*const Surface, usize>,
    out: Mjcf,
}

/// The world as MuJoCo reads it.
///
/// # Errors
/// When there is something in it that MuJoCo would only take a part of. A model that moves otherwise than its file says is
/// worse than one that does not move.
pub fn mjcf(world: &World) -> Result<Mjcf, Refusal> {
    write(world, false)
}

/// The world as one file for other people, which opens in MuJoCo by itself. MuJoCo's files cannot say how a body moves over
/// time, so what keyframes move stands still in it.
///
/// # Errors
/// As [`mjcf`].
pub fn mjcf_file(world: &World) -> Result<String, Refusal> {
    Ok(write(world, true)?.text)
}

/// The drive of each joint, in the form it is written in. MuJoCo's ball joints have none.
fn drives(world: &World) -> Result<Vec<Option<DriveForm>>, Refusal> {
    let mut not_taken = Vec::new();
    let mut forms = vec![None; world.joints.len()];
    for (index, joint) in world.joints.iter().enumerate() {
        let Some(drive) = joint.drive.filter(|_| matches!(joint.motion, Motion::Turn { .. } | Motion::Slide { .. })) else { continue };
        match drive.form() {
            Ok(form) => forms[index] = Some(form),
            Err(beside) => not_taken.push(NotTaken::Drive { joint: joint.name.clone(), motion: joint.motion, beside }),
        }
    }
    Refusal::unless_none(not_taken)?;
    Ok(forms)
}

fn write(world: &World, is_alone: bool) -> Result<Mjcf, Refusal> {
    // All that is written comes from the parts of the core, and none of it from the words of the file.
    let (model, names) = parts(world);
    let mut found = words(&model, &names)?;
    found.prepare(world);
    if is_alone {
        found.bodies.iter_mut().filter(|body| body.kind.is_set()).for_each(|body| body.kind = Kind::Fixed);
    }
    let world = &found;
    let count = world.bodies.len();
    let mut writer = Writer {
        world,
        drives: drives(world)?,
        hangs: vec![Vec::new(); count],
        carried: vec![Vec::new(); count],
        sites: vec![Vec::new(); count + 1],
        rounds: vec![Vec::new(); count + 1],
        settle: STEPS_TO_SETTLE * world.step,
        is_alone,
        meshes: HashMap::new(),
        out: Mjcf::default(),
    };
    for (index, joint) in world.joints.iter().enumerate() {
        writer.hangs[joint.body].push(index);
        if let Some(carrier) = joint.carrier.filter(|_| joint.after.is_none()) {
            writer.carried[carrier].push(joint.body);
        }
    }
    writer.write();
    Ok(writer.out)
}

impl World {
    /// Takes over what is no physics but got ready for the solver: how long a step is, and the convex pieces of what is
    /// hollow.
    fn prepare(&mut self, from: &Self) {
        self.step = from.step;
        let same = from.bodies.iter().flat_map(|body| &body.shapes);
        for (shape, same) in self.bodies.iter_mut().flat_map(|body| &mut body.shapes).zip(same) {
            shape.pieces.clone_from(&same.pieces);
        }
    }
}

impl Shape {
    /// The meshes that it collides as.
    fn meshes(&self) -> &[Arc<Surface>] {
        match &self.form {
            Form::Mesh(surface) if self.pieces.is_empty() => std::slice::from_ref(surface),
            Form::Mesh(_) => &self.pieces,
            _ => &[],
        }
    }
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
        let (step, gravity, solver) = (world.step, list(&world.gravity), self.solver());
        self.line(
            1,
            &format!(
                "<option timestep=\"{step}\" gravity=\"{gravity}\" {solver} cone=\"elliptic\" impratio=\"100\" \
                 fricmix=\"geometric\">"
            ),
        );
        // Bodies on a joint do collide where the author wants it. The others are left out one by one below.
        self.line(2, "<flag filterparent=\"disable\"/>");
        self.line(1, "</option>");
        // The solver stops when what is left to gain is small beside this, and what cannot be moved is no measure.
        if let Some(usual) = self.usual_mass() {
            self.line(1, &format!("<statistic meaninertia=\"{usual}\"/>"));
        }
        let settle = self.settle;
        self.line(1, "<default>");
        self.line(2, &format!("<geom solimp=\"{YIELDING} {HARD} 0.001\"/>"));
        // Dry friction holds as hard as a contact. By its own values a joint at rest would creep.
        let stop = format!("solreflimit=\"{settle} 1\" solimplimit=\"{RIGID} {RIGID} 0.001\"");
        let grip = format!("solreffriction=\"{settle} 1\" solimpfriction=\"{HARD} {HARD} 0.001\"");
        self.line(2, &format!("<joint {stop} {grip}/>"));
        // As firm as a stop. With the solver's own values a push of 50 N on a light linkage shifts it by a millimetre.
        self.line(2, &format!("<equality solref=\"{settle} 1\" solimp=\"{RIGID} {RIGID} 0.001\"/>"));
        self.line(2, &format!("<tendon {stop} {grip}/>"));
        // What stands on it says how it slides and bounces, as if the floor were of the same material.
        self.line(2, "<default class=\"floor\"><geom type=\"plane\" size=\"0 0 1\" priority=\"-1\"/></default>");
        // Tendons run over it, and nothing touches it.
        self.line(2, "<default class=\"round\"><geom contype=\"0\" conaffinity=\"0\" group=\"4\" mass=\"0\"/></default>");
        self.line(1, "</default>");

        self.assets();
        self.line(1, "<worldbody>");
        if let Some(height) = world.floor {
            let touches = self.touches(None, &Form::Plane);
            self.line(2, &format!("<geom name=\"floor\" class=\"floor\" pos=\"0 0 {height}\"{touches}/>"));
        }
        self.points(world.bodies.len(), 2);
        self.softs(None, 2);
        for body in 0..world.bodies.len() {
            if self.hangs[body].iter().all(|joint| world.joints[*joint].carrier.is_none()) {
                self.body(body, &Pose::HERE, 2);
            }
        }
        self.line(1, "</worldbody>");
        self.contacts();
        self.section("tendon", &tendons);
        let mut ties = self.ties();
        ties.extend(self.held_twice());
        self.section("equality", &ties);
        // The pulls come first, so that a pull has the same number here as in the world, and the servos after them.
        let mut motors: Vec<String> = world.pulls.iter().map(|pull| self.pull(pull)).collect();
        motors.extend(world.servos.iter().map(|servo| self.servo(servo)));
        motors.extend(self.motors());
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
            for surface in shape.meshes() {
                let next = self.meshes.len();
                if *self.meshes.entry(Arc::as_ptr(surface)).or_insert(next) != next {
                    continue;
                }
                if self.is_alone {
                    lines.push(format!("<mesh name=\"shape-{next}\" inertia=\"convex\" {}/>", written(surface)));
                    continue;
                }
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
        for (name, form, Pose { at, turn }) in std::mem::take(&mut self.rounds[body]) {
            let (kind, size) = self.form(&form);
            let (name, at, turn) = (escaped(&name), list(&at), list(&turn));
            self.line(depth, &format!("<geom class=\"round\" name=\"{name}\" type=\"{kind}\" {size} pos=\"{at}\" quat=\"{turn}\"/>"));
        }
    }

    fn body(&mut self, index: usize, carrier: &Pose, depth: usize) {
        let body: &Body = &self.world.bodies[index];
        let Pose { at, turn } = carrier.inverse().after(&body.place);
        let name = escaped(&body.name);
        let is_moved = matches!(body.kind, Kind::Moved(_));
        let floats = if is_moved { " gravcomp=\"1\"" } else { "" };
        self.line(depth, &format!("<body name=\"{name}\" pos=\"{}\" quat=\"{}\"{floats}>", list(&at), list(&turn)));
        let depth = depth + 1;
        for joint in self.hangs[index].clone() {
            self.joint(joint, &body.place, depth);
        }
        if self.hangs[index].is_empty() && body.kind != Kind::Fixed {
            self.line(depth, "<freejoint align=\"false\"/>");
        }
        let mass = &body.mass;
        if let Kind::Moved(course) = &body.kind {
            self.out.moved.push((body.name.clone(), body.place, Arc::clone(course)));
            let heavy = UNMOVED * self.world.bodies.iter().map(|body| body.mass.kilograms).sum::<f64>();
            let turns = heavy * UNMOVED_SIZE * UNMOVED_SIZE;
            self.line(depth, &format!("<inertial mass=\"{heavy}\" pos=\"0 0 0\" diaginertia=\"{turns} {turns} {turns}\"/>"));
        } else if mass.kilograms > 0.0 {
            let (kilograms, center, inertia) = (mass.kilograms, list(&mass.center), list(&mass.inertia));
            self.line(depth, &format!("<inertial mass=\"{kilograms}\" pos=\"{center}\" fullinertia=\"{inertia}\"/>"));
        }
        for shape in &body.shapes {
            for line in self.shape(shape, index) {
                self.line(depth, &line);
            }
        }
        self.skin(index, depth);
        self.points(index, depth);
        self.softs(Some(index), depth);
        for other in std::mem::take(&mut self.carried[index]) {
            self.body(other, &body.place, depth);
        }
        self.line(depth - 1, "</body>");
    }

    fn joint(&mut self, index: usize, body: &Pose, depth: usize) {
        let joint = &self.world.joints[index];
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
        if let Some(DriveForm::Spring { stiffness, damping, target, yields }) = self.drives[index] {
            let _ = write!(line, " stiffness=\"{stiffness}\" springref=\"{target}\" damping=\"{damping}\"");
            if let Some(yields) = yields {
                let _ = write!(line, " springyield=\"{yields}\"");
            }
        }
        if joint.friction > 0.0 {
            let _ = write!(line, " frictionloss=\"{}\"", joint.friction);
        }
        self.line(depth, &(line + "/>"));
    }

    /// The kind of a shape, and what says how large it is.
    fn form(&self, form: &Form) -> (&'static str, String) {
        let (kind, size) = match form {
            Form::Box(half) => ("box", list(half)),
            Form::Ellipsoid([x, y, z]) if x == y && y == z => ("sphere", list(&[*x])),
            Form::Ellipsoid(radii) => ("ellipsoid", list(radii)),
            Form::Cylinder(radius, half) => ("cylinder", list(&[*radius, *half])),
            Form::Capsule(radius, half) => ("capsule", list(&[*radius, *half])),
            Form::Plane => ("plane", "0 0 1".to_owned()),
            Form::Mesh(surface) => return ("mesh", self.mesh(surface)),
        };
        (kind, format!("size=\"{size}\""))
    }

    fn mesh(&self, surface: &Arc<Surface>) -> String {
        format!("mesh=\"shape-{}\"", self.meshes.get(&Arc::as_ptr(surface)).map_or(0, |index| *index))
    }

    /// A line for each piece of it.
    fn shape(&self, shape: &Shape, body: usize) -> Vec<String> {
        let sizes = if shape.pieces.is_empty() {
            vec![self.form(&shape.form)]
        } else {
            shape.pieces.iter().map(|piece| ("mesh", self.mesh(piece))).collect()
        };
        let (at, turn) = (list(&shape.place.at), list(&shape.place.turn));
        let material = &shape.material;
        // MuJoCo's own values for the two that nobody stated. It looks at them only when asked to.
        let friction = list(&[material.friction, material.spin.unwrap_or(0.005), material.roll.unwrap_or(0.0001)]);
        let ways = match (material.spin, material.roll) {
            (_, Some(_)) => " condim=\"6\"",
            (Some(_), None) => " condim=\"4\"",
            (None, None) => "",
        };
        let sticks = if shape.sticks > 0.0 { format!(" adhesion=\"{}\" gap=\"{LETS_GO}\"", shape.sticks) } else { String::new() };
        let touches = self.touches(Some(body), &shape.form);
        let (settle, damping) = contact(material.bounce, self.world.step);
        let line = |(kind, size): (&str, String)| {
            format!("<geom type=\"{kind}\" {size} pos=\"{at}\" quat=\"{turn}\" friction=\"{friction}\"{ways}{sticks}{touches} solref=\"{settle} {damping}\"/>")
        };
        sizes.into_iter().map(line).collect()
    }

    fn contacts(&mut self) {
        let name = |body: usize| escaped(&self.world.bodies[body].name);
        let apart = self.world.apart.iter();
        let mut lines: Vec<_> =
            apart.map(|[a, b]| format!("<exclude body1=\"{}\" body2=\"{}\"/>", name(*a), name(*b))).collect();
        lines.extend(self.passed().into_iter().map(|(a, b)| {
            format!("<exclude body1=\"{}\" body2=\"{}\"/>", name(a), b.map_or("world".to_owned(), name))
        }));
        self.section("contact", &lines);
    }

    /// What keyframes move goes through whatever else cannot give way.
    fn passed(&self) -> Vec<(usize, Option<usize>)> {
        let is_moved = |body: usize| matches!(self.world.bodies[body].kind, Kind::Moved(_));
        let mut all = Vec::new();
        for one in (0..self.world.bodies.len()).filter(|one| is_moved(*one)) {
            all.push((one, None));
            for (other, body) in self.world.bodies.iter().enumerate() {
                let is_known = is_moved(other) && other <= one || self.world.apart.contains(&[one.min(other), one.max(other)]);
                if body.kind.is_set() && !is_known {
                    all.push((one, Some(other)));
                }
            }
        }
        all
    }

    /// The mean mass of the bodies that can be moved, in a world that has others that cannot.
    fn usual_mass(&self) -> Option<f64> {
        let bodies = &self.world.bodies;
        let masses: Vec<f64> = bodies.iter().filter(|body| !body.kind.is_set()).map(|body| body.mass.kilograms).collect();
        let is_needed = bodies.iter().any(|body| matches!(body.kind, Kind::Moved(_))) && !masses.is_empty();
        is_needed.then(|| masses.iter().sum::<f64>() / masses.len() as f64)
    }

    /// A point of the world as a body has it.
    fn on(&self, body: Option<usize>, at: Vector) -> Vector {
        body.map_or(at, |body| self.world.bodies[body].place.inverse().apply(at))
    }

    /// Puts a point on a body.
    fn site(&mut self, name: String, BodyPoint { body, at }: BodyPoint) {
        let own = self.on(body, at);
        self.sites[body.unwrap_or(self.world.bodies.len())].push((name, own));
    }

    /// A string between two points that keeps its length within a range.
    fn string(&mut self, name: &str, bodies: Pair, points: [Vector; 2], range: [f64; 2]) -> String {
        for (side, (body, at)) in bodies.into_iter().zip(points).enumerate() {
            self.site(format!("{name}.{side}"), BodyPoint { body, at });
        }
        let (name, range) = (escaped(name), list(&range));
        format!("<spatial name=\"{name}\" range=\"{range}\"><site site=\"{name}.0\"/><site site=\"{name}.1\"/></spatial>")
    }

    fn guide(&mut self, name: &str, guide: &Guide) -> String {
        let grip = if guide.friction > 0.0 { format!(" capstan=\"{}\"", guide.friction) } else { String::new() };
        let text = escaped(name);
        match &guide.kind {
            GuideKind::Point(at) => {
                self.site(name.to_owned(), BodyPoint { body: guide.body, at: *at });
                format!("<site site=\"{text}\"{grip}/>")
            }
            GuideKind::Round { form, place, side } => {
                let own = guide.body.map_or(*place, |body| self.world.bodies[body].place.inverse().after(place));
                self.rounds[guide.body.unwrap_or(self.world.bodies.len())].push((name.to_owned(), form.clone(), own));
                let Some(side) = side else { return format!("<geom geom=\"{text}\"{grip}/>") };
                self.site(format!("{name}.side"), *side);
                format!("<geom geom=\"{text}\" sidesite=\"{text}.side\"{grip}/>")
            }
        }
    }

    fn tendon(&mut self, tendon: &Tendon) -> Vec<String> {
        let mut line = format!("name=\"{}\"", escaped(&tendon.name));
        if let Some(limits) = tendon.limits {
            let _ = write!(line, " range=\"{}\"", list(&limits));
        }
        if let Some(rest) = tendon.rest {
            let _ = write!(line, " springlength=\"{}\"", list(&rest));
        }
        if let Some(yields) = tendon.yields {
            let _ = write!(line, " springyield=\"{yields}\"");
        }
        for (name, value) in [("stiffness", tendon.stiffness), ("damping", tendon.damping), ("frictionloss", tendon.friction)] {
            if value > 0.0 {
                let _ = write!(line, " {name}=\"{value}\"");
            }
        }
        let (kind, mut steps) = match &tendon.route {
            Route::Winds(joints) => ("fixed", {
                let name = |joint: usize| escaped(&self.world.joints[joint].name);
                joints.iter().map(|(joint, by)| format!("  <joint joint=\"{}\" coef=\"{by}\"/>", name(*joint))).collect()
            }),
            Route::Through(strands) => ("spatial", {
                // Only for looking at it in MuJoCo.
                if let Some(area) = tendon.area {
                    let _ = write!(line, " width=\"{}\"", (area / std::f64::consts::PI).sqrt());
                }
                let mut steps = Vec::new();
                for strand in strands {
                    if strands.len() > 1 || strand.divisor != 1.0 {
                        steps.push(format!("  <pulley divisor=\"{}\"/>", strand.divisor));
                    }
                    for guide in &strand.guides {
                        let name = format!("{}.{}", tendon.name, steps.len());
                        steps.push(format!("  {}", self.guide(&name, guide)));
                    }
                }
                steps
            }),
        };
        steps.insert(0, format!("<{kind} {line}>"));
        steps.push(format!("</{kind}>"));
        steps
    }

    fn tendons(&mut self) -> Vec<String> {
        let world = self.world;
        let mut lines: Vec<String> = world.tendons.iter().flat_map(|tendon| self.tendon(tendon)).collect();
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
        let mut starts = Vec::with_capacity(self.world.ties.len());
        for tie in &self.world.ties {
            starts.push(lines.len());
            let name = escaped(&tie.name);
            match &tie.hold {
                Hold::Follow { joint, leader, ratio } => {
                    // The solver takes how firm it can be from the sum of both joints, without the ratio. So the one that goes
                    // further is written as the one that follows. Else the thread of a screw is far too soft to lift.
                    let (own, other, ratio) =
                        if *ratio != 0.0 && ratio.abs() < 1.0 { (leader, joint, 1.0 / ratio) } else { (joint, leader, *ratio) };
                    let [own, other] = [own, other].map(|joint| escaped(&self.world.joints[*joint].name));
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
        }
        self.out.ties = (0..starts.len()).map(|tie| group(&starts, lines.len(), tie).collect()).collect();
        lines
    }

    fn pull(&self, pull: &Pull) -> String {
        let (kind, on) = match pull.on {
            PullOn::Tendon(tendon) => ("tendon", &self.world.tendons[tendon].name),
            PullOn::Joint(joint) => ("joint", &self.world.joints[joint].name),
        };
        // A muscle has its gain in its own numbers.
        let numbers = pull.muscle.as_ref().and_then(|muscle| Numbers::of(muscle, pull.gain.abs()));
        let gear = if numbers.is_some() { -pull.gain.signum() } else { pull.gain };
        let mut line = format!("<general name=\"{}\" {kind}=\"{}\" gear=\"{gear}\"", escaped(&pull.name), escaped(on));
        for (name, range) in [("ctrlrange", pull.range), ("forcerange", pull.most)] {
            if let Some(range) = range {
                let _ = write!(line, " {name}=\"{}\"", list(&range));
            }
        }
        if let Some(Numbers { timing, zero, best, shortest, longest, fastest, stretched, drawn }) = numbers {
            // Its lengths are counted from where it has none to one best length.
            let curve = list(&[0.0, 1.0, pull.gain.abs(), 1.0, shortest, longest, fastest, stretched, drawn]);
            let _ = write!(
                line,
                " dyntype=\"muscle\" gaintype=\"muscle\" biastype=\"muscle\" dynprm=\"{}\" gainprm=\"{curve}\" biasprm=\"{curve}\" lengthrange=\"{}\"",
                list(&timing),
                list(&[zero, zero + best])
            );
        }
        line + "/>"
    }

    /// A drive whose target is what it is told.
    fn servo(&self, servo: &Servo) -> String {
        let Servo { name, joint, stiffness, damping, most } = servo;
        let (name, joint) = (escaped(name), escaped(&self.world.joints[*joint].name));
        let (push, range) = (list(&[0.0, -stiffness, -damping]), list(&[-most, *most]));
        format!("<general name=\"{name}\" joint=\"{joint}\" gainprm=\"{stiffness}\" biastype=\"affine\" biasprm=\"{push}\" forcerange=\"{range}\"/>")
    }

    /// The drives that a joint's own spring cannot be.
    fn motors(&self) -> Vec<String> {
        let motor = |(joint, form): (&Joint, &Option<DriveForm>)| {
            let Some(DriveForm::Motor { stiffness, damping, target, speed, most }) = *form else { return None };
            let name = escaped(&joint.name);
            let push = list(&[stiffness * target + damping * speed, -stiffness, -damping]);
            let range = most.map_or(String::new(), |most| format!(" forcerange=\"{}\"", list(&[-most, most])));
            Some(format!("<general name=\"{name}\" joint=\"{name}\" gainprm=\"0\" biastype=\"affine\" biasprm=\"{push}\"{range}/>"))
        };
        self.world.joints.iter().zip(&self.drives).filter_map(motor).collect()
    }
}
