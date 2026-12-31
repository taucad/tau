//! A surface's drawings as the one [`Build`] that the viewer, the room and the pictures draw today.
//!
//! Each part stands where its item stands. The first item is drawn as its model is drawn alone, with the same names, so a
//! project with one item shows what it always has.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use crate::bulk::Bulk;
use crate::engine::{Bounds, Build, Finish, GivenMass, Instance, Picture, Texture, grow};
use crate::kernel::{Shape as BuiltShape, ShapeKey};
use crate::listing::{self, Drawn, ListedPart, Look, NeededParts};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::protocol::scene::{Address, Item, Number, Register, Value};
use crate::scene_build::{Model, moved};
use crate::scene_view::Drawing;
use crate::usd::PICTURE_COVERS;
use crate::warehouse::datasheet::Used;
use crate::ways::Ways;

/// What is known of a shape on the graphics card. Its triangles are with the host.
pub struct CardShape {
    regions: Vec<CardRegion>,
    warnings: Vec<String>,
    errors: Vec<String>,
}

struct CardRegion {
    color: Option<[f32; 4]>,
    mode: DisplayMode,
    corners: Vec<[f64; 3]>,
    triangles: u64,
    bulk: Option<Bulk>,
}

impl CardShape {
    pub(crate) fn of(shape: &BuiltShape) -> CardShape {
        let regions = shape.regions.iter().map(|region| CardRegion {
            color: region.color,
            mode: region.mode,
            corners: region.corners.clone(),
            triangles: u64::from(region.mesh.triangle_count),
            bulk: region.bulk,
        });
        CardShape { regions: regions.collect(), warnings: shape.warnings.clone(), errors: shape.errors.clone() }
    }

    pub(crate) fn regions(&self) -> usize {
        self.regions.len()
    }

    /// What the kernel says is wrong with it.
    pub(crate) fn errors(&self) -> &[String] {
        &self.errors
    }

    /// Makes a box large enough for all that is solid of the shape, where `transform` puts it.
    pub(crate) fn grow(&self, bounds: &mut Option<([f64; 3], [f64; 3])>, transform: &Matrix) {
        for region in self.regions.iter().filter(|region| region.mode != DisplayMode::Background) {
            grow(bounds, transform, &region.corners);
        }
    }
}

/// The name of a picture that the scene holds by its content. A path cannot look like it.
pub(crate) fn picture_path(content: Address) -> String {
    format!("//{:032x}{:032x}", content.0, content.1)
}

/// The content that such a name stands for.
pub(crate) fn picture_content(path: &str) -> Option<Address> {
    let name = path.strip_prefix("//").filter(|name| name.len() == 64)?;
    let half = |half: Option<&str>| u128::from_str_radix(half?, 16).ok();
    Some(Address(half(name.get(..32))?, half(name.get(32..))?))
}

/// `called` says what people call an item.
pub(crate) fn compose(
    drawings: &[Drawing],
    card: &HashMap<ShapeKey, Arc<CardShape>>,
    called: &dyn Fn(Item) -> String,
) -> Build {
    let mut build = Build {
        instances: Vec::new(),
        parts: Vec::new(),
        handles: Vec::new(),
        pictures: Vec::new(),
        bounds: None,
        triangle_count: 0,
        warnings: Vec::new(),
        degradations: Vec::new(),
        echoes: Vec::new(),
        circuits: Vec::new(),
        rebuilt_parts: 0,
        reused_parts: 0,
        planned_files: 0,
        read_files: Vec::new(),
        milliseconds: 0.0,
    };
    let mut pieces = Vec::new();
    let mut names = Vec::new();
    let mut bounds = None;
    let mut told = HashSet::new();
    let mut files = BTreeSet::new();
    for drawing in drawings {
        let Some(model) = drawing.draws.as_ref().and_then(|looked| looked.look.model.as_ref().ok()) else { continue };
        let stands = stands(drawing, model);
        let cover = material(&drawing.place.1);
        let is_first = drawing.item == Item::FIRST;
        // Beside others nobody sees which one the words about a mistake mean. One thing alone keeps its look.
        let is_older = drawing.trouble.is_some() && drawings.len() > 1;
        let named = |name: &str| self::called(drawing.item, name);
        build.warnings.extend_from_slice(&model.warnings);
        // One thing alone needs no name.
        let owned = |error: &String| {
            if drawings.len() == 1 { error.clone() } else { format!("“{}”: {error}", called(drawing.item)) }
        };
        build.degradations.extend(model.errors.iter().map(owned));
        build.echoes.extend_from_slice(&model.echoes);
        // Only the first item is what a study asks about.
        if is_first {
            build.circuits.extend_from_slice(&model.circuits);
        }
        for (register, _) in drawing.draws.iter().flat_map(|looked| &looked.under) {
            if let Register::File(path) = register {
                files.insert(path.clone());
            }
        }
        if let Some(Cover { picture: Some(picture), .. }) = &cover {
            build.pictures.push(picture.clone());
        } else if cover.is_none() {
            build.pictures.extend_from_slice(&model.pictures);
        }
        // A handle sets a value by its name, which says nothing yet of whose value it is.
        if is_first {
            build.handles.extend(model.handles.iter().map(|handle| moved(handle, &stands)));
        }
        for part in &model.parts {
            let Some(shape) = card.get(&part.shape) else { continue };
            if told.insert((drawing.item, part.shape)) {
                build.warnings.extend_from_slice(&shape.warnings);
                build.degradations.extend(shape.errors.iter().map(owned));
            }
            let transform = stands.then_inside(&part.place);
            for (index, region) in shape.regions.iter().enumerate() {
                let mesh_key = part.shape.mesh_key(index);
                let mode = if region.mode == DisplayMode::Solid { part.mode } else { region.mode };
                if mode != DisplayMode::Background {
                    grow(&mut bounds, &transform, &region.corners);
                }
                build.triangle_count += region.triangles;
                let (color, finish) = match &cover {
                    Some(cover) => (Some(cover.color), cover.finish),
                    None => (region.color.or(part.color), part.finish),
                };
                let color = if is_older { Some(dimmed(color)) } else { color };
                let name = part.name.as_deref().map(named);
                if let Some(name) = &name {
                    names.push(name.clone());
                    pieces.push(listing::Piece {
                        mesh_key,
                        transform,
                        look: Look { color, finish, mode },
                        bulk: region.bulk,
                    });
                }
                build.instances.push(Instance {
                    mesh_key,
                    name,
                    transform: transform.to_columns_f32(),
                    color: color.map(Vec::from),
                    finish,
                    mode,
                    material: part.material.map(str::to_owned),
                    made: part.made,
                    given: part.given.as_ref().map(|given| GivenMass { by: named(&given.by), ..given.clone() }),
                    beside: (!is_first).then(|| crate::scene_host::item_text(drawing.item)),
                    // A place in the text is one in the first item's file, which is the one that is open.
                    source_start: part.span.filter(|_| is_first).map(|span| span.0),
                    source_end: part.span.filter(|_| is_first).map(|span| span.1),
                });
            }
        }
    }
    build.read_files = files.into_iter().collect();
    let mut seen = HashSet::new();
    build.pictures.retain(|picture| seen.insert(picture.key));
    build.parts = listing::list(names.iter().map(String::as_str).zip(pieces).collect());
    build.bounds = bounds.map(|(min, max): ([f64; 3], [f64; 3])| Bounds { min: min.to_vec(), max: max.to_vec() });
    build
}

/// What there is to buy and to make for all that a surface draws. `parts` is what [`compose`] listed of the same drawings, and
/// the names are the same.
pub(crate) fn needed(drawings: &[Drawing], parts: &[ListedPart], lock: Option<&[u8]>, ways: &Ways) -> NeededParts {
    let (mut drawn, mut used) = (Vec::new(), Vec::new());
    for drawing in drawings {
        let Some(model) = drawing.draws.as_ref().and_then(|looked| looked.look.model.as_ref().ok()) else { continue };
        let named = |name: &str| called(drawing.item, name);
        drawn.extend(model.parts.iter().map(|part| Drawn { name: named(part.name.as_deref().unwrap_or_default()), made: part.made, material: part.material }));
        used.extend(model.used.iter().map(|one| if drawing.item == Item::FIRST { Arc::clone(one) } else { Arc::new(Used { name: named(&one.name), ..Used::clone(one) }) }));
    }
    NeededParts::of(parts, &drawn, &used, lock, ways)
}

/// A name is how the app finds a part again, so two items must not have one in common.
fn called(item: Item, name: &str) -> String {
    if item == Item::FIRST { name.to_owned() } else { format!("/Item{}{name}", item.0) }
}

/// The colour of a shape that is not the newest of its item: near to grey, and as dense as before.
fn dimmed(color: Option<[f32; 4]>) -> [f32; 4] {
    let [r, g, b, a] = color.unwrap_or([0.6, 0.6, 0.6, 1.0]);
    let toward = |channel: f32| channel * 0.3 + 0.35;
    [toward(r), toward(g), toward(b), a]
}

/// Where an item stands: where it was placed, or where its own file puts it.
pub(crate) fn stands(drawing: &Drawing, model: &Model) -> Matrix {
    place(&drawing.place.0).or(model.root).unwrap_or(Matrix::IDENTITY)
}

fn place(value: &Option<Value>) -> Option<Matrix> {
    let Some(Value::Place(rows)) = value else { return None };
    let mut matrix = Matrix::IDENTITY;
    matrix.0[..3].iter_mut().flatten().zip(rows).for_each(|(cell, value)| *cell = value.get());
    Some(matrix)
}

/// A finish that covers a whole item.
struct Cover {
    color: [f32; 4],
    finish: Finish,
    picture: Option<Picture>,
}

fn material(value: &Option<Value>) -> Option<Cover> {
    let Some(Value::Finish(finish)) = value else { return None };
    let [r, g, b] = finish.colour.map(|channel| channel.get() as f32);
    let laid = finish.picture.map(|picture| {
        let across = (picture.scale.get() / PICTURE_COVERS) as f32;
        let (sin, cos) = (picture.turn.get().to_radians() as f32).sin_cos();
        let key = picture.content.0 as u64;
        let texture =
            Texture { key, across_s: cos * across, across_t: -sin * across, up_s: sin * across, up_t: cos * across };
        (texture, Picture { key, path: picture_path(picture.content) })
    });
    let number = |value: Number| value.get() as f32;
    Some(Cover {
        color: [r, g, b, 1.0],
        finish: Finish {
            metalness: number(finish.metalness),
            roughness: number(finish.roughness),
            texture: laid.as_ref().map(|(texture, _)| *texture),
        },
        picture: laid.map(|(_, picture)| picture),
    })
}
