//! The colour a prim shows on screen, from the material bound to it.
//!
//! The viewer draws one colour for each part. The whole material, whichever language it is in,
//! goes into an export untouched.

use openusd::gf::Vec3f;
use openusd::usd::Prim;
use openusd::vt::Value;
use openusd_schemas::SchemaError;
use openusd_schemas::shade::MaterialBindingAPI;

/// Where each kind of surface keeps its colour and its opacity.
const SURFACES: &[(&str, &str, &str)] = &[
    ("UsdPreviewSurface", "inputs:diffuseColor", "inputs:opacity"),
    ("ND_open_pbr_surface_surfaceshader", "inputs:base_color", "inputs:geometry_opacity"),
    ("ND_standard_surface_surfaceshader", "inputs:base_color", "inputs:opacity"),
];

/// Red, green, blue and alpha as the viewer takes them. `None` when nothing says.
pub(super) fn color(prim: &Prim) -> Result<Option<[f32; 4]>, SchemaError> {
    if let Some(material) = MaterialBindingAPI::from_prim_unchecked(prim.clone()).bound_material("", true)? {
        for output in ["outputs:surface", "outputs:mtlx:surface"] {
            for target in prim.stage().prim(material.path().clone())?.attribute(output).connections()? {
                let shader = prim.stage().prim(target.prim_path())?;
                let Some(Value::Token(id)) = shader.attribute("info:id").get::<Value>()? else { continue };
                let Some((_, base, opacity)) = SURFACES.iter().find(|(known, ..)| id == *known) else { continue };
                if let Some(color) = shader.attribute(*base).get::<Vec3f>()? {
                    let alpha = shader.attribute(*opacity).get::<Value>()?;
                    let alpha = if let Some(Value::Float(alpha)) = alpha { alpha } else { 1.0 };
                    return Ok(Some(encoded(color, alpha)));
                }
            }
        }
    }
    // A colour without a material: the nearest one up the tree.
    for prim in prim.ancestors() {
        if let Some(Value::Vec3fVec(colors)) = prim.attribute("primvars:displayColor").get::<Value>()?
            && let [color] = colors[..]
        {
            return Ok(Some(encoded(color, 1.0)));
        }
    }
    Ok(None)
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
