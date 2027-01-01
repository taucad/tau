//! What moves in a part: its pieces, and the joints between them (docs/decisions/moving-parts.md).
//!
//! A part with joints in it has each piece as a body of its own, and no shape outside them. Whether its pieces stay with what it
//! is fastened to is `protocol/part_pieces.rs`. Nothing here decides that: this reads the pieces and asks.

use openusd::gf::Vec3d;
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;

use super::datasheet::{failed, field, part_value, real};
use crate::protocol::{PartPiecesFault, PartValue, part_pieces_ok};
use crate::usd::{self, fasten};
use crate::world::names::{BALL, LOWER_LIMIT, POSITION, RIGID_BODY, SLIDES, TURNS, UPPER_LIMIT};

/// A piece of a part, which is a body of its own.
#[derive(Clone, Debug, PartialEq)]
pub struct Piece {
    pub name: String,
    /// What its shape is given beside the values of the part, which says to the model which piece it is.
    pub given: Vec<(String, PartValue<String>)>,
    /// The places on it where something meets it.
    pub frames: Vec<Frame>,
}

/// Where something meets a piece, in the part's own space.
#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub name: String,
    pub kind: String,
    pub at: [f64; 3],
    /// Out of what carries it and into what comes onto it.
    pub out: [f64; 3],
}

/// How two pieces of a part move against each other.
#[derive(Clone, Debug, PartialEq)]
pub struct Moves {
    pub name: String,
    pub kind: Motion,
    /// The piece that carries, and the one that moves.
    pub between: [String; 2],
    /// Between which positions, in degrees or millimetres, where drawn is 0.
    pub ends: Option<[f64; 2]>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Turns,
    Slides,
    Ball,
}

impl Motion {
    pub fn word(self) -> &'static str {
        match self {
            Self::Turns => "turns",
            Self::Slides => "slides",
            Self::Ball => "ball",
        }
    }
}

/// The joints that a part has itself, and what is wrong with them. `is_others` says which prims belong to a part inside it.
pub(super) fn read(part: &Prim, is_others: &dyn Fn(&str) -> bool, faults: &mut Vec<String>) -> Result<(Vec<Piece>, Vec<Moves>), String> {
    let stage = part.stage();
    let own = part.path().clone();
    let name = |path: &Path| path.to_string().strip_prefix(own.as_str()).unwrap_or(path.as_str()).trim_start_matches('/').to_owned();
    let (mut joints, mut pieces, mut seats, mut shapes) = (Vec::new(), Vec::<Path>::new(), Vec::new(), Vec::new());
    let (mut frames, mut places) = (Vec::new(), XformCache::default());
    for prim in part.filtered_subtree(PrimPredicate::ALL).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let path = prim.path().clone();
        if is_others(&name(&path)) {
            continue;
        }
        if fasten::is_joint(&prim).map_err(failed)? {
            joints.push(prim);
            continue;
        }
        if prim.authored_api_schemas().map_err(failed)?.iter().any(|name| name == RIGID_BODY) {
            pieces.push(path.clone());
        }
        if let Some(Value::Token(kind)) = prim.attribute("tau:mate:kind").get::<Value>().map_err(failed)? {
            seats.push(path.clone());
            let place = places.local_to_world_transform(&prim).map_err(failed)?;
            let (at, out) = (place.transform_affine(Vec3d::from([0.0; 3])), place.transform_dir(Vec3d::from([0.0, 0.0, 1.0])).normalize());
            frames.push((path.clone(), Frame { name: name(&path), kind: kind.as_str().to_owned(), at: at.into(), out: out.into() }));
        }
        if prim.prim_stack().map_err(failed)?.iter().any(|site| field(site, "payload").is_some()) {
            shapes.push(path);
        }
    }
    if joints.is_empty() {
        faults.extend(pieces.iter().map(|piece| format!("{} is a body, and a part without joints moves as one", name(piece))));
        return Ok(Default::default());
    }
    let piece_of = |path: &Path| path.ancestors().find_map(|path| pieces.iter().position(|piece| *piece == path));
    for shape in shapes.iter().filter(|shape| piece_of(shape).is_none()) {
        let name = name(shape);
        faults.push(format!("the shape of {} belongs to no piece, and every shape of a part with joints does", if name.is_empty() { "the part itself" } else { &name }));
    }
    // Then what a model builds is where the part is drawn, and so are the lines of the joints.
    for prim in pieces.iter().chain(&shapes) {
        if stage.prim(prim.clone()).map_err(failed)?.attribute("xformOpOrder").has_authored_value().map_err(failed)? {
            faults.push(format!("{} is moved, and a piece stands where its model draws it", name(prim)));
        }
    }
    let (mut moves, mut held) = (Vec::new(), Vec::new());
    for joint in &joints {
        let called = name(joint.path());
        let kind = match joint.type_name().map_err(failed)?.as_ref().map(|kind| kind.as_str()) {
            Some(TURNS) => Motion::Turns,
            Some(SLIDES) => Motion::Slides,
            Some(BALL) => Motion::Ball,
            _ => {
                faults.push(format!("{called} is a joint of a kind that a part cannot have: it turns, slides or is a ball"));
                continue;
            }
        };
        let sides = fasten::targets(joint).map_err(failed)?;
        let mut between = Vec::new();
        for side in &sides {
            let body = side.as_ref().map(|side| fasten::body(stage, side).map_err(failed)).transpose()?;
            between.extend(body.and_then(|body| pieces.iter().position(|piece| *piece == body)));
        }
        let Ok(between) = <[usize; 2]>::try_from(between) else {
            faults.push(format!("{called} does not hold two pieces of the part, each with {RIGID_BODY}"));
            continue;
        };
        let end = |end: &str| Ok::<_, String>(joint.attribute(end).get::<Value>().map_err(failed)?.as_ref().and_then(real).filter(|end| end.is_finite()));
        let ends = end(LOWER_LIMIT)?.zip(end(UPPER_LIMIT)?).map(<[f64; 2]>::from);
        if kind == Motion::Slides && ends.is_none() {
            faults.push(format!("{called} slides, and does not say from where to where"));
        }
        // Drawn is where every joint is at 0, so a part that is added looks like its picture.
        if ends.is_some_and(|[least, most]| !(least <= 0.0 && most >= 0.0 && least < most)) {
            faults.push(format!("{called} does not go from below 0 to above it, and 0 is how the part is drawn"));
        }
        if joint.attribute(POSITION).has_authored_value().map_err(failed)? {
            faults.push(format!("{called} says where it is, and that is the project's to say"));
        }
        held.push(between);
        moves.push(Moves { name: called, kind, between: between.map(|piece| name(&pieces[piece])), ends });
    }
    let has_seat: Vec<bool> = (0..pieces.len()).map(|piece| seats.iter().any(|seat| piece_of(seat) == Some(piece))).collect();
    match part_pieces_ok(&has_seat, &held) {
        Ok(()) => {}
        Err(PartPiecesFault::SamePiece(joint)) => faults.push(format!("{} holds a piece to itself", moves[joint].name)),
        Err(PartPiecesFault::Loose(piece)) => faults.push(format!("{} has no place to be held by, and no joint leads from it to a piece with one", name(&pieces[piece]))),
    }
    faults.extend(usd::joints_told(stage).map_err(failed)?);
    let named = pieces.iter().enumerate().map(|(index, path)| {
        let mut given = Vec::new();
        for shape in shapes.iter().filter(|shape| shape.has_prefix(path)) {
            for attribute in stage.prim(shape.clone()).map_err(failed)?.authored_attributes().map_err(failed)? {
                let Some(parameter) = attribute.name().strip_prefix("tau:part:params:") else { continue };
                given.extend(attribute.get::<Value>().map_err(failed)?.map(|value| (parameter.to_owned(), part_value(&value))));
            }
        }
        let frames = frames.iter().filter(|(path, _)| piece_of(path) == Some(index)).map(|(_, frame)| frame.clone()).collect();
        Ok(Piece { name: name(path), given, frames })
    });
    Ok((named.collect::<Result<_, String>>()?, moves))
}
