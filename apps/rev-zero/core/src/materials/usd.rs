//! The table as USD materials, which every project has as `surfaces/materials.usda`.
//!
//! Each says which row it is with `tau:material:id`. Its values are left out, because USD states a density in the units
//! of the file that uses it, and a file cannot know who will.

use std::fmt::Write as _;
use std::sync::LazyLock;

use super::{Look, material, materials};

/// What names a row of the table on a material in USD.
pub(crate) const ID: &str = "tau:material:id";

/// Names that assemblies use for a row with another name, or for one with a finish on it.
pub(crate) const ALSO: &[(&str, &str, Option<Look>)] = &[
    ("Aluminium", "aluminium-6061-t6", None),
    (
        "BlackOxide",
        "steel-s235",
        Some(Look { color: [0.05, 0.05, 0.06], opacity: 1.0, metalness: 0.6, roughness: 0.5, picture: None }),
    ),
];

const HEAD: &str = "#usda 1.0
(
    defaultPrim = \"Materials\"
)

# Ready materials for any assembly. Take one with
# def Material \"Oak\" ( prepend references = @./surfaces/materials.usda@</Materials/Oak> ) {}
# A picture covers 100 mm. Its grain runs across; Laid turns and scales it.

def Scope \"Materials\"
{
";

/// How a picture comes onto a part: the image, turned and scaled, at the place the surface gives.
const PICTURE: &str = "
        def Shader \"Picture\"
        {
            uniform token info:id = \"UsdUVTexture\"
            asset inputs:file = @./FILE@
            float4 inputs:scale = (TINT, 1)
            float2 inputs:st.connect = <../Laid.outputs:result>
            token inputs:sourceColorSpace = \"sRGB\"
            token inputs:wrapS = \"repeat\"
            token inputs:wrapT = \"repeat\"
            float3 outputs:rgb
        }

        def Shader \"Laid\"
        {
            uniform token info:id = \"UsdTransform2d\"
            float2 inputs:in.connect = <../Place.outputs:result>
            float inputs:rotation = 0
            float2 inputs:scale = (1, 1)
            float2 outputs:result
        }

        def Shader \"Place\"
        {
            uniform token info:id = \"UsdPrimvarReader_float2\"
            string inputs:varname = \"st\"
            float2 outputs:result
        }
";

pub(crate) fn library() -> &'static [u8] {
    static LIBRARY: LazyLock<String> = LazyLock::new(|| {
        let mut text = HEAD.to_owned();
        for row in materials() {
            add(&mut text, &prim_name(row.name), row.id, &row.look);
        }
        for (name, id, finish) in ALSO {
            if let Some(look) = finish.or_else(|| material(id).map(|row| row.look)) {
                add(&mut text, name, id, &look);
            }
        }
        text.push_str("}\n");
        text
    });
    LIBRARY.as_bytes()
}

/// "Carbon fibre" as a prim may be called: "CarbonFibre".
fn prim_name(name: &str) -> String {
    name.split(|c: char| !c.is_ascii_alphanumeric())
        .flat_map(|word| word.chars().enumerate().map(|(at, c)| if at == 0 { c.to_ascii_uppercase() } else { c }))
        .collect()
}

fn triple([r, g, b]: [f32; 3]) -> String {
    format!("{r}, {g}, {b}")
}

fn add(text: &mut String, name: &str, id: &str, look: &Look) {
    let color = match look.picture {
        Some(_) => "color3f inputs:diffuseColor.connect = <../Picture.outputs:rgb>".to_owned(),
        None => format!("color3f inputs:diffuseColor = ({})", triple(look.color)),
    };
    let clear = if look.opacity < 1.0 { format!("            float inputs:opacity = {}\n", look.opacity) } else { String::new() };
    let picture = look.picture.map_or_else(String::new, |grain| {
        PICTURE.replace("FILE", grain.file).replace("TINT", &triple(grain.tint))
    });
    // Writing to a String cannot fail.
    let _ = write!(
        text,
        "    def Material \"{name}\"
    {{
        custom string {ID} = \"{id}\"
        token outputs:surface.connect = <Surface.outputs:surface>

        def Shader \"Surface\"
        {{
            uniform token info:id = \"UsdPreviewSurface\"
            {color}
            float inputs:metallic = {}
            float inputs:roughness = {}
{clear}            token outputs:surface
        }}
{picture}    }}

",
        look.metalness, look.roughness
    );
}
