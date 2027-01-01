//! The table as TypeScript, which every project has as `workshop/materials.ts` for its exact models.

use std::fmt::Write as _;
use std::sync::LazyLock;

use super::{Look, materials};

/// Shorter names for the rows that models use most.
pub(crate) const NAMES: &[(&str, &str)] = &[
    ("aluminium", "aluminium-6061-t6"),
    ("castAluminium", "aluminium-a380"),
    ("steel", "steel-s235"),
    ("stainless", "stainless-304"),
    ("castIron", "cast-iron-gjl-250"),
    ("brass", "brass-c360"),
    ("bronze", "bronze-c932"),
    ("copper", "copper-c110"),
    ("gold", "gold"),
    ("rubber", "rubber"),
    ("glass", "glass"),
    ("oak", "oak"),
    ("walnut", "walnut"),
    ("pine", "pine-radiata"),
    ("plywood", "plywood-pine"),
    ("cedar", "cedar"),
];

const HEAD: &str = "// What things are made of. Every project has this file, and it is written from the app's table of materials.
//
// return { shape, name: 'Bracket', ...aluminium };
//
// `material` says what a part is, so that it has a weight. A coating changes the look and not the material, so say what
// is under it: `...painted('#1f5fa8', steel)`, `...plastic('#22252a', materials.abs)`.

export type Look = { color: string; metalness: number; roughness: number; alpha?: number; material?: string };

// Each by its id. A grain needs a picture, which surfaces/materials.usda has for assemblies; here wood has one tone.
export const materials = {
";

const TAIL: &str = "
const over = (look: Look, base?: Look): Look => (base?.material ? { ...look, material: base.material } : look);
const metal = (color: string, roughness: number): Look => ({ color, metalness: 1, roughness });
const plain = (color: string, roughness: number): Look => ({ color, metalness: 0, roughness });

// Coated metals.
export const zincPlated: Look = over(metal('#cfd3d8', 0.3), steel);
export const blackOxide: Look = over({ color: '#2b2c2f', metalness: 0.6, roughness: 0.5 }, steel);
export const chrome: Look = over(metal('#e4e6e8', 0.08), steel);
export const anodized = (color: string, base: Look = aluminium): Look =>
  over({ color, metalness: 0.75, roughness: 0.45 }, base);
export const painted = (color: string, base?: Look): Look => over(plain(color, 0.3), base);
export const powderCoated = (color: string, base?: Look): Look => over(plain(color, 0.6), base);

// Plastics in any colour. Moulded and printed parts are satin; polished ones are glossy.
export const plastic = (color: string, base?: Look): Look => over(plain(color, 0.5), base);
export const glossy = (color: string, base?: Look): Look => over(plain(color, 0.15), base);
export const foam = (color: string, base?: Look): Look => over(plain(color, 0.95), base);
export const clearPlastic = (color = '#e6eef0', base?: Look): Look =>
  over({ color, metalness: 0, roughness: 0.1, alpha: 0.35 }, base);

// Others in any colour.
export const silicone = (color: string): Look => over(plain(color, 0.75), materials.silicone);
export const leather = (color: string): Look => over(plain(color, 0.7), materials.leather);
export const ceramic = (color: string, base?: Look): Look => over(plain(color, 0.2), base);
";

pub(crate) fn script() -> &'static [u8] {
    static SCRIPT: LazyLock<String> = LazyLock::new(|| {
        let mut text = HEAD.to_owned();
        // Writing to a String cannot fail.
        for row in materials() {
            let Look { metalness, roughness, opacity, .. } = row.look;
            let [r, g, b, _] = row.look.shown().map(|share| (share * 255.0).round() as u8);
            let clear = if opacity < 1.0 { format!("alpha: {opacity}, ") } else { String::new() };
            let id = row.id;
            let key = if id.contains('-') { format!("'{id}'") } else { id.to_owned() };
            let look = format!("color: '#{r:02x}{g:02x}{b:02x}', metalness: {metalness}, roughness: {roughness}");
            let _ = writeln!(text, "  {key}: {{ {look}, {clear}material: '{id}' }}, // {}", row.name);
        }
        text.push_str("};\n\n");
        for (name, id) in NAMES {
            let _ = writeln!(text, "export const {name}: Look = materials['{id}'];");
        }
        text.push_str(TAIL);
        text
    });
    SCRIPT.as_bytes()
}
