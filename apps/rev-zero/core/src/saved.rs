//! What a finished build leaves behind, so that opening an unchanged model runs nothing.
//!
//! [`Saved`] holds the whole answer and everything the answer depended on. It is used only while
//! all of that is unchanged, which takes a comparison of digests: no parsing, no program, no
//! geometry.

use std::hash::Hash;

use crate::bulk::Bulk;
use crate::codec::{Reader, Writer};
use crate::engine::{Bounds, Build, Finish, GivenMass, Handle, Instance, Picture, Texture};
use crate::kernel::{Identity, KeyHasher, Region, Shape, ShapeKey};
use crate::listing::ListedPart;
use crate::mesh::PartMesh;
use crate::parts::DisplayMode;
use crate::protocol::PartWay;
use crate::reads::{Files, ReadSet};
use crate::source::ParameterOverride;

/// Names a build by what the person controls: the text and the values. Every kernel is in it,
/// because an assembly may use any of them. The other files are not, since nobody knows which
/// they are before the plan has run: the saved build lists them.
pub(crate) fn build_key(
    kernels: impl Iterator<Item = Identity>,
    entry: &str,
    files: &dyn Files,
    overrides: &[ParameterOverride],
) -> ShapeKey {
    let mut hasher = KeyHasher::new(Identity { id: "saved build", version: "5" });
    for kernel in kernels {
        (kernel.id, kernel.version).hash(&mut hasher);
    }
    (entry, files.digest(entry), overrides.len()).hash(&mut hasher);
    for value in overrides {
        (&value.name, &value.literal).hash(&mut hasher);
    }
    hasher.key()
}

#[derive(Clone)]
pub(crate) struct Saved {
    /// Every file the answer depended on, with files that were looked for and not found.
    pub reads: ReadSet,
    /// Every distinct shape of the build.
    pub shapes: Vec<ShapeKey>,
    pub build: Build,
}

pub(crate) fn made_out(w: &mut Writer, made: Option<PartWay>) {
    w.option(&made, |w, way| w.bytes(way.word().as_bytes()));
}

pub(crate) fn made_in(r: &mut Reader<'_>) -> Option<Option<PartWay>> {
    r.option(|r| PartWay::named(&r.text()?))
}

pub(crate) fn given_out(w: &mut Writer, given: Option<&GivenMass>) {
    w.option(&given, |w, given| {
        w.bytes(given.by.as_bytes());
        w.u64(given.micrograms);
    });
}

pub(crate) fn given_in(r: &mut Reader<'_>) -> Option<Option<GivenMass>> {
    r.option(|r| Some(GivenMass { by: r.text()?, micrograms: r.u64()? }))
}

pub(crate) fn mode_out(w: &mut Writer, mode: DisplayMode) {
    w.u8(match mode {
        DisplayMode::Solid => 0,
        DisplayMode::Highlight => 1,
        DisplayMode::Background => 2,
    });
}

pub(crate) fn mode_in(r: &mut Reader<'_>) -> Option<DisplayMode> {
    match r.u8()? {
        0 => Some(DisplayMode::Solid),
        1 => Some(DisplayMode::Highlight),
        2 => Some(DisplayMode::Background),
        _ => None,
    }
}

pub(crate) fn point_out(w: &mut Writer, point: &[f64]) {
    point.iter().for_each(|value| w.f64(*value));
}

pub(crate) fn point_in(r: &mut Reader<'_>) -> Option<[f64; 3]> {
    Some([r.f64()?, r.f64()?, r.f64()?])
}

pub(crate) fn color_in(r: &mut Reader<'_>) -> Option<[f32; 4]> {
    Some([r.f32()?, r.f32()?, r.f32()?, r.f32()?])
}

pub(crate) fn finish_out(w: &mut Writer, finish: &Finish) {
    w.f32(finish.metalness);
    w.f32(finish.roughness);
    w.option(&finish.texture, |w, texture| {
        w.u64(texture.key);
        [texture.across_s, texture.across_t, texture.up_s, texture.up_t].iter().for_each(|v| w.f32(*v));
    });
}

pub(crate) fn finish_in(r: &mut Reader<'_>) -> Option<Finish> {
    Some(Finish {
        metalness: r.f32()?,
        roughness: r.f32()?,
        texture: r.option(|r| {
            Some(Texture {
                key: r.u64()?,
                across_s: r.f32()?,
                across_t: r.f32()?,
                up_s: r.f32()?,
                up_t: r.f32()?,
            })
        })?,
    })
}

pub(crate) fn handle_out(w: &mut Writer, handle: &Handle) {
    w.texts(&handle.parts);
    w.bytes(handle.control.as_bytes());
    [handle.position, handle.min, handle.max, handle.ratio].iter().for_each(|v| w.f64(*v));
    w.u8(handle.turns.into());
    point_out(w, &handle.pivot);
    point_out(w, &handle.axis);
}

pub(crate) fn handle_in(r: &mut Reader<'_>) -> Option<Handle> {
    let (parts, control) = (r.texts()?, r.text()?);
    let [position, min, max, ratio] = [r.f64()?, r.f64()?, r.f64()?, r.f64()?];
    let turns = r.u8()? != 0;
    let (pivot, axis) = (point_in(r)?.to_vec(), point_in(r)?.to_vec());
    Some(Handle { parts, control, position, min, max, turns, ratio, pivot, axis })
}

pub(crate) fn picture_out(w: &mut Writer, picture: &Picture) {
    w.u64(picture.key);
    w.bytes(picture.path.as_bytes());
}

pub(crate) fn picture_in(r: &mut Reader<'_>) -> Option<Picture> {
    Some(Picture { key: r.u64()?, path: r.text()? })
}

fn bulk_in(r: &mut Reader<'_>) -> Option<Bulk> {
    let mut numbers = [0.0; Bulk::NUMBERS];
    for number in &mut numbers {
        *number = r.f64()?;
    }
    Some(Bulk::from_numbers(&numbers))
}

impl Saved {
    pub fn encode(&self) -> Vec<u8> {
        let mut w = Writer::default();
        w.list(self.reads.entries(), |w, (path, digest)| {
            w.bytes(path.as_bytes());
            w.option(digest, |w, digest| w.0.extend_from_slice(digest));
        });
        w.list(&self.shapes, |w, key| w.0.extend_from_slice(&key.0));
        let build = &self.build;
        w.list(&build.instances, |w, instance| {
            w.u64(instance.mesh_key);
            w.option(&instance.name, |w, name| w.bytes(name.as_bytes()));
            w.option(&instance.within, |w, name| w.bytes(name.as_bytes()));
            w.list(&instance.transform, |w, value| w.f32(*value));
            w.option(&instance.color, |w, color| w.list(color, |w, value| w.f32(*value)));
            finish_out(w, &instance.finish);
            mode_out(w, instance.mode);
            w.option(&instance.material, |w, id| w.bytes(id.as_bytes()));
            made_out(w, instance.made);
            given_out(w, instance.given.as_ref());
            w.option(&instance.source_start, |w, value| w.u32(*value));
            w.option(&instance.source_end, |w, value| w.u32(*value));
        });
        w.list(&build.parts, |w, part| {
            w.bytes(part.title.as_bytes());
            w.texts(&part.names);
        });
        w.list(&build.handles, handle_out);
        w.list(&build.pictures, picture_out);
        w.option(&build.bounds, |w, bounds| {
            point_out(w, &bounds.min);
            point_out(w, &bounds.max);
        });
        w.u64(build.triangle_count);
        w.texts(&build.warnings);
        w.texts(&build.degradations);
        w.texts(&build.echoes);
        w.texts(&build.circuits);
        w.0
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut r = Reader(bytes);
        let reads = ReadSet::from_entries(r.list(9, |r| Some((r.text()?, r.option(Reader::array)?)))?);
        let shapes = r.list(16, |r| r.array().map(ShapeKey))?;
        let instances = r.list(21, |r| {
            Some(Instance {
                mesh_key: r.u64()?,
                name: r.option(Reader::text)?,
                within: r.option(Reader::text)?,
                transform: r.list(4, Reader::f32)?,
                color: r.option(|r| r.list(4, Reader::f32))?,
                finish: finish_in(r)?,
                mode: mode_in(r)?,
                material: r.option(Reader::text)?,
                made: made_in(r)?,
                given: given_in(r)?,
                // Only the project's own model is saved so.
                beside: None,
                source_start: r.option(Reader::u32)?,
                source_end: r.option(Reader::u32)?,
            })
        })?;
        let parts = r.list(16, |r| Some(ListedPart { title: r.text()?, names: r.texts()? }))?;
        let handles = r.list(80, handle_in)?;
        let pictures = r.list(9, picture_in)?;
        let bounds = r.option(|r| Some(Bounds { min: point_in(r)?.to_vec(), max: point_in(r)?.to_vec() }))?;
        let triangle_count = r.u64()?;
        let (warnings, degradations, echoes, circuits) = (r.texts()?, r.texts()?, r.texts()?, r.texts()?);
        let reused_parts = u32::try_from(shapes.len()).ok()?;
        r.0.is_empty().then_some(Self {
            reads,
            shapes,
            build: Build {
                instances,
                parts,
                handles,
                pictures,
                bounds,
                triangle_count,
                warnings,
                degradations,
                echoes,
                circuits,
                rebuilt_parts: 0,
                reused_parts,
                planned_files: 0,
                read_files: Vec::new(),
                milliseconds: 0.0,
            },
        })
    }
}

impl Shape {
    pub fn encode(&self) -> Vec<u8> {
        let size: usize = self.regions.iter().map(|region| region.mesh.byte_count() + 512).sum();
        let mut w = Writer(Vec::with_capacity(size));
        w.list(&self.regions, |w, region| {
            w.option(&region.color, |w, color| color.iter().for_each(|value| w.f32(*value)));
            mode_out(w, region.mode);
            w.list(&region.corners, |w, corner| point_out(w, corner));
            w.u32(region.mesh.triangle_count);
            w.bytes(&region.mesh.vertices);
            w.bytes(&region.mesh.indices);
            w.bytes(&region.mesh.edges);
            w.option(&region.bulk, |w, bulk| bulk.numbers().for_each(|value| w.f64(value)));
        });
        w.texts(&self.warnings);
        w.texts(&self.errors);
        w.0
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut r = Reader(bytes);
        let regions = r.list(38, |r| {
            Some(Region {
                color: r.option(color_in)?,
                mode: mode_in(r)?,
                corners: r.list(24, point_in)?,
                mesh: PartMesh {
                    triangle_count: r.u32()?,
                    vertices: r.bytes()?.to_vec(),
                    indices: r.bytes()?.to_vec(),
                    edges: r.bytes()?.to_vec(),
                },
                bulk: r.option(bulk_in)?,
            })
        })?;
        let (warnings, errors) = (r.texts()?, r.texts()?);
        r.0.is_empty().then_some(Self { regions, warnings, errors })
    }
}
