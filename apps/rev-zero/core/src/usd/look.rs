//! How a prim looks on screen, from the material bound to it.
//!
//! The viewer draws one colour or picture and one finish for each part. The whole material, whichever language it is in,
//! goes into an export untouched.

use openusd::gf::{Vec3f, vec3f};
use openusd::sdf::Path;
use openusd::usd::Prim;
use openusd::vt::Value;
use openusd_schemas::SchemaError;
use openusd_schemas::shade::MaterialBindingAPI;

use crate::engine::{Finish, Texture};
use crate::reads::{Files, Recorder};

/// Where a kind of surface keeps what the viewer draws.
struct Surface {
    id: &'static str,
    color: &'static str,
    opacity: &'static str,
    metalness: &'static str,
    roughness: &'static str,
    /// The roughness of a surface that gives none. Without a metalness it is no metal.
    satin: f32,
}

const SURFACES: &[Surface] = &[
    Surface {
        id: "UsdPreviewSurface",
        color: "inputs:diffuseColor",
        opacity: "inputs:opacity",
        metalness: "inputs:metallic",
        roughness: "inputs:roughness",
        satin: 0.5,
    },
    Surface {
        id: "ND_open_pbr_surface_surfaceshader",
        color: "inputs:base_color",
        opacity: "inputs:geometry_opacity",
        metalness: "inputs:base_metalness",
        roughness: "inputs:specular_roughness",
        satin: 0.3,
    },
    Surface {
        id: "ND_standard_surface_surfaceshader",
        color: "inputs:base_color",
        opacity: "inputs:opacity",
        metalness: "inputs:metalness",
        roughness: "inputs:specular_roughness",
        satin: 0.2,
    },
];

pub(super) struct Look {
    /// Red, green, blue and alpha as the viewer takes them. `None` when nothing says.
    pub color: Option<[f32; 4]>,
    pub finish: Finish,
    /// The file of the finish's picture.
    pub picture: Option<String>,
}

/// How much of a surface a picture covers unless the material scales it, in millimetres.
pub(super) const COVERS: f64 = 100.0;

/// The shader that an input takes its value from, if it is of this kind.
fn source(shader: &Prim, input: &str, id: &str) -> Result<Option<Prim>, SchemaError> {
    let targets: Vec<Path> = shader.attribute(input).connections()?;
    let Some(target) = targets.first() else { return Ok(None) };
    let found = shader.stage().prim(target.prim_path())?;
    let known = matches!(found.attribute("info:id").get::<Value>()?, Some(Value::Token(name)) if name == id);
    Ok(known.then_some(found))
}

/// The picture on a surface: its file, how it is laid on, and what tints it.
fn picture(shader: &Prim, input: &str, files: &Recorder) -> Result<Option<(String, Texture, Vec3f)>, SchemaError> {
    let Some(image) = source(shader, input, "UsdUVTexture")? else { return Ok(None) };
    let Some(file) = super::source_of(&image.attribute("inputs:file")) else { return Ok(None) };
    let Some([a, b, c, d, e, f, g, h, ..]) = files.digest(&file) else { return Ok(None) };
    let tint = match image.attribute("inputs:scale").get::<Value>()? {
        Some(Value::Vec4f(tint)) => <[f32; 4]>::from(tint),
        _ => [1.0; 4],
    };
    let (mut scale, mut turn) = ([1.0; 2], 0.0_f32);
    if let Some(placed) = source(&image, "inputs:st", "UsdTransform2d")? {
        if let Some(Value::Vec2f(value)) = placed.attribute("inputs:scale").get::<Value>()? {
            scale = value.into();
        }
        if let Some(Value::Float(value)) = placed.attribute("inputs:rotation").get::<Value>()? {
            turn = value.to_radians();
        }
    }
    // USD scales first and turns after.
    let [x, y] = scale.map(|s| s / COVERS as f32);
    let (sin, cos) = turn.sin_cos();
    let key = u64::from_le_bytes([a, b, c, d, e, f, g, h]);
    let texture = Texture { key, across_s: cos * x, across_t: -sin * y, up_s: sin * x, up_t: cos * y };
    Ok(Some((file, texture, vec3f(tint[0], tint[1], tint[2]))))
}

pub(super) fn of(prim: &Prim, files: &Recorder) -> Result<Look, SchemaError> {
    if let Some(material) = MaterialBindingAPI::from_prim_unchecked(prim.clone()).bound_material("", true)? {
        for output in ["outputs:surface", "outputs:mtlx:surface"] {
            for target in prim.stage().prim(material.path().clone())?.attribute(output).connections()? {
                let shader = prim.stage().prim(target.prim_path())?;
                let Some(Value::Token(id)) = shader.attribute("info:id").get::<Value>()? else { continue };
                let Some(surface) = SURFACES.iter().find(|surface| id == surface.id) else { continue };
                let (picture, texture, tint) = match picture(&shader, surface.color, files)? {
                    Some((file, texture, tint)) => (Some(file), Some(texture), Some(tint)),
                    None => (None, None, None),
                };
                let color = match tint {
                    Some(tint) => Some(tint),
                    None => shader.attribute(surface.color).get::<Vec3f>()?,
                };
                if let Some(color) = color {
                    let share = |name: &str, otherwise: f32| -> Result<f32, SchemaError> {
                        let value = shader.attribute(name).get::<Value>()?;
                        Ok(if let Some(Value::Float(share)) = value { share.clamp(0.0, 1.0) } else { otherwise })
                    };
                    return Ok(Look {
                        color: Some(encoded(color, share(surface.opacity, 1.0)?)),
                        finish: Finish {
                            metalness: share(surface.metalness, 0.0)?,
                            roughness: share(surface.roughness, surface.satin)?,
                            texture,
                        },
                        picture,
                    });
                }
            }
        }
    }
    // A colour without a material: the nearest one up the tree.
    for prim in prim.ancestors() {
        if let Some(Value::Vec3fVec(colors)) = prim.attribute("primvars:displayColor").get::<Value>()?
            && let [color] = colors[..]
        {
            return Ok(Look { color: Some(encoded(color, 1.0)), finish: Finish::PLAIN, picture: None });
        }
    }
    Ok(Look { color: None, finish: Finish::PLAIN, picture: None })
}

/// USD states colours as light; the viewer and OpenSCAD state them as a screen does.
fn encoded(color: Vec3f, alpha: f32) -> [f32; 4] {
    let [r, g, b] = <[f32; 3]>::from(color).map(|c| c.max(0.0).powf(1.0 / 2.2));
    [r, g, b, alpha]
}

/// The way back.
pub(super) fn light(color: [f32; 4]) -> [f32; 3] {
    [color[0], color[1], color[2]].map(|c| c.max(0.0).powf(2.2))
}
