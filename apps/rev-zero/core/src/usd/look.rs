//! How a prim looks on screen, from the material bound to it.
//!
//! The viewer draws one colour and one finish for each part. The whole material, whichever language it is in,
//! goes into an export untouched.

use openusd::gf::Vec3f;
use openusd::usd::Prim;
use openusd::vt::Value;
use openusd_schemas::SchemaError;
use openusd_schemas::shade::MaterialBindingAPI;

use crate::engine::Finish;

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
}

pub(super) fn of(prim: &Prim) -> Result<Look, SchemaError> {
    if let Some(material) = MaterialBindingAPI::from_prim_unchecked(prim.clone()).bound_material("", true)? {
        for output in ["outputs:surface", "outputs:mtlx:surface"] {
            for target in prim.stage().prim(material.path().clone())?.attribute(output).connections()? {
                let shader = prim.stage().prim(target.prim_path())?;
                let Some(Value::Token(id)) = shader.attribute("info:id").get::<Value>()? else { continue };
                let Some(surface) = SURFACES.iter().find(|surface| id == surface.id) else { continue };
                if let Some(color) = shader.attribute(surface.color).get::<Vec3f>()? {
                    let share = |name: &str, otherwise: f32| -> Result<f32, SchemaError> {
                        let value = shader.attribute(name).get::<Value>()?;
                        Ok(if let Some(Value::Float(share)) = value { share.clamp(0.0, 1.0) } else { otherwise })
                    };
                    return Ok(Look {
                        color: Some(encoded(color, share(surface.opacity, 1.0)?)),
                        finish: Finish {
                            metalness: share(surface.metalness, 0.0)?,
                            roughness: share(surface.roughness, surface.satin)?,
                        },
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
            return Ok(Look { color: Some(encoded(color, 1.0)), finish: Finish::PLAIN });
        }
    }
    Ok(Look { color: None, finish: Finish::PLAIN })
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
