//! Sets a formula as KaTeX does, and hands it out as shapes, so that every platform draws the same with nothing but a fill.
//!
//! Nothing here decides: the crate `ratex-layout` says where each letter stands, and `protocol/formulas.rs` where a line may
//! end in it.

use crate::formulas::Formula;
use crate::protocol::{Link, may_end_line};
use ratex_font::{FontId, katex_ttf_glyph_char};
use ratex_layout::{LayoutOptions, layout, to_display_list, validate_layout};
use ratex_parser::parse_node::{AtomFamily, ParseNode};
use ratex_types::color::Color;
use ratex_types::display_item::DisplayItem;
use ratex_types::math_style::MathStyle;
use ratex_types::path_command::PathCommand;
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;
use ttf_parser::{Face, GlyphId, OutlineBuilder};

/// The letters of a book are smaller than those of a phone at the same size. So high they stand well beside them.
const SCALE: f64 = 1.08;
/// Wider than this, in sizes of the words, it does not fit in a line of a bubble on a phone.
const LINE: f64 = 16.0;
/// Narrower than this, it goes into the next line whole.
const SHORT: f64 = 6.0;
/// The lines of the few signs that are drawn with a pen.
const PEN: f64 = 0.0375;

static FACES: LazyLock<HashMap<&'static str, Face<'static>>> = LazyLock::new(|| {
    const NAMES: &[&str] = &[
        "AMS-Regular", "Caligraphic-Regular", "Caligraphic-Bold", "Fraktur-Regular", "Fraktur-Bold", "Main-Bold", "Main-BoldItalic", "Main-Italic",
        "Main-Regular", "Math-BoldItalic", "Math-Italic", "SansSerif-Bold", "SansSerif-Italic", "SansSerif-Regular", "Script-Regular", "Size1-Regular",
        "Size2-Regular", "Size3-Regular", "Size4-Regular", "Typewriter-Regular",
    ];
    let face = |name: &&'static str| match ratex_katex_fonts::ttf_bytes(&format!("KaTeX_{name}.ttf"))? {
        Cow::Borrowed(bytes) => Some((*name, Face::parse(bytes, 0).ok()?)),
        Cow::Owned(_) => None,
    };
    NAMES.iter().filter_map(face).collect()
});

/// All lengths are in sizes of the words around it: 1 is 17 points beside words of 17 points.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct FormulaDrawing {
    /// Side by side, and a line of words may end after each.
    pub pieces: Vec<FormulaPiece>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct FormulaPiece {
    pub width: f32,
    /// How far it reaches above the line that the words stand on, and below it.
    pub ascent: f32,
    pub descent: f32,
    pub shapes: Vec<FormulaShape>,
}

/// An outline that is filled, whichever way round its lines go. `y` is 0 on the line that the words stand on and grows downward.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct FormulaShape {
    /// Red, green, blue and how much covers, when the formula itself says so. Else it has the colour of the words.
    pub color: Option<Vec<f32>>,
    /// Drawn along its line with a pen this wide instead.
    pub pen: Option<f32>,
    pub steps: Vec<FormulaStep>,
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq)]
pub enum FormulaStep {
    Move { x: f32, y: f32 },
    Line { x: f32, y: f32 },
    Quad { cx: f32, cy: f32, x: f32, y: f32 },
    Cubic { ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32 },
    Close,
}

/// Nothing when it cannot be read, or has a letter that no font here has.
#[uniffi::export]
pub fn formula_drawing(formula: &Formula) -> Option<FormulaDrawing> {
    let nodes = nodes(&formula.source)?;
    let style = if formula.is_display { MathStyle::Display } else { MathStyle::Text };
    let options = LayoutOptions { style, ..Default::default() };
    let whole = layout(&nodes, &options);
    validate_layout(&whole).ok()?;
    let list = to_display_list(&whole);
    // What follows a place is set in the same way without what stands before it, so its width says where the place is.
    let cuts = if formula.is_display { vec![] } else { line_ends(&nodes, list.width < SHORT).into_iter().map(|place| list.width - layout(&nodes[place + 1..], &options).width).collect() };
    let starts: Vec<f64> = [0.0].into_iter().chain(cuts).collect();
    let mut pieces = vec![];
    for (place, &start) in starts.iter().enumerate() {
        let end = starts.get(place + 1).copied().unwrap_or(f64::INFINITY);
        let mut pen = Pen { shapes: vec![], left: start, base: list.height };
        for item in list.items.iter().filter(|item| (place == 0 || left(item) >= start - 0.01) && left(item) < end - 0.01) {
            pen.draw(item)?;
        }
        pieces.push(pen.piece(end.min(list.width) - start));
    }
    Some(FormulaDrawing { pieces })
}

/// Whether some piece of it is wider than a line on a phone.
pub(crate) fn is_wide(formula: &Formula) -> bool {
    formula_drawing(formula).is_some_and(|drawing| drawing.pieces.iter().any(|piece| f64::from(piece.width) > LINE))
}

/// Of what is written in a formula, and `None` for what is no LaTeX.
pub(crate) fn nodes(source: &str) -> Option<Vec<ParseNode>> {
    // KaTeX does not know how a number with its unit is written in papers, or what is only for references.
    const MORE: &[(&str, &str)] = &[
        ("\\SI", "\\providecommand{\\SI}[2]{#1\\,\\mathrm{#2}}"),
        ("\\qty", "\\providecommand{\\qty}[2]{#1\\,\\mathrm{#2}}"),
        ("\\si", "\\providecommand{\\si}[1]{\\mathrm{#1}}"),
        ("\\unit", "\\providecommand{\\unit}[1]{\\mathrm{#1}}"),
        ("\\num", "\\providecommand{\\num}[1]{#1}"),
        ("\\label", "\\providecommand{\\label}[1]{}"),
        ("\\micro", "\\providecommand{\\micro}{\\mu}"),
        ("\\ohm", "\\providecommand{\\ohm}{\\Omega}"),
    ];
    let is_used = |name: &str| source.match_indices(name).any(|(at, _)| !source[at + name.len()..].starts_with(|next: char| next.is_ascii_alphabetic()));
    let mut whole: String = MORE.iter().filter(|(name, _)| is_used(name)).map(|more| more.1).collect();
    whole.push_str(source);
    // In a conversation nothing refers to the number of a line.
    for name in ["equation", "align", "gather"] {
        whole = whole.replace(&format!("{{{name}}}"), &format!("{{{name}*}}"));
    }
    // The sign for degrees has the width of a letter, and the small circle stands close to its number. Among words it cannot.
    let raised = whole.replace('°', "{}^{\\circ}").replace("\\degree", "{}^{\\circ}");
    let nodes = ratex_parser::parse(&raised).or_else(|_| ratex_parser::parse(&whole)).ok()?;
    (!nodes.is_empty()).then_some(nodes)
}

/// The places of the nodes after which a line may end.
fn line_ends(nodes: &[ParseNode], is_short: bool) -> Vec<usize> {
    let of_one = |node: &ParseNode| match node {
        ParseNode::Atom { family: AtomFamily::Rel, .. } => Link::Relation,
        ParseNode::Atom { family: AtomFamily::Bin, .. } => Link::Operator,
        // Nothing stands before a minus that comes after one of these.
        ParseNode::Atom { family: AtomFamily::Open | AtomFamily::Punct, .. } | ParseNode::SpacingNode { .. } => Link::Relation,
        _ => Link::Else,
    };
    let is_sign = |node: &ParseNode| matches!(node, ParseNode::Atom { family: AtomFamily::Rel | AtomFamily::Bin, .. });
    // Each costs a measure of what follows.
    let ends = (0..nodes.len()).filter(|&place| {
        let before = place.checked_sub(1).map(|before| of_one(&nodes[before]));
        is_sign(&nodes[place]) && !nodes.get(place + 1).is_some_and(is_sign) && may_end_line(is_short, before, of_one(&nodes[place]), place, nodes.len())
    });
    ends.take(40).collect()
}

fn left(item: &DisplayItem) -> f64 {
    match item {
        DisplayItem::GlyphPath { x, .. } | DisplayItem::Line { x, .. } | DisplayItem::Rect { x, .. } | DisplayItem::Path { x, .. } => *x,
    }
}

struct Pen {
    shapes: Vec<FormulaShape>,
    left: f64,
    base: f64,
}

impl Pen {
    fn at(&self, x: f64, y: f64) -> (f32, f32) {
        (((x - self.left) * SCALE) as f32, ((y - self.base) * SCALE) as f32)
    }

    fn draw(&mut self, item: &DisplayItem) -> Option<()> {
        match item {
            DisplayItem::GlyphPath { x, y, scale, font, char_code, color } => {
                let mut outline = Outline { pen: self, x: *x, y: *y, scale: 0.0, steps: vec![] };
                let id = FontId::parse(font)?;
                let letter = katex_ttf_glyph_char(id, *char_code);
                if !letter.is_whitespace() {
                    let face = FACES.get(font.as_str())?;
                    outline.scale = scale / f64::from(face.units_per_em());
                    let glyph = face.glyph_index(letter).filter(|&glyph| glyph != GlyphId(0))?;
                    face.outline_glyph(glyph, &mut outline);
                }
                let steps = outline.steps;
                self.add(color, None, steps);
            }
            DisplayItem::Line { x, y, width, thickness, color, dashed: false } => self.bar(*x, y - thickness / 2.0, *width, *thickness, color),
            DisplayItem::Line { x, y, width, thickness, color, dashed: true } => {
                // Three long, three apart.
                let long = (thickness * 3.0).max(0.02);
                let count = ((width / long / 2.0).ceil().max(0.0) as usize).min(1_000);
                (0..count).for_each(|place| {
                    let start = place as f64 * 2.0 * long;
                    self.bar(x + start, y - thickness / 2.0, long.min(width - start), *thickness, color);
                });
            }
            DisplayItem::Rect { x, y, width, height, color } => self.bar(*x, *y, *width, *height, color),
            DisplayItem::Path { x, y, commands, fill, color } => {
                let at = |dx: f64, dy: f64| self.at(x + dx, y + dy);
                let steps = commands.iter().map(|command| match *command {
                    PathCommand::MoveTo { x, y } => { let (x, y) = at(x, y); FormulaStep::Move { x, y } }
                    PathCommand::LineTo { x, y } => { let (x, y) = at(x, y); FormulaStep::Line { x, y } }
                    PathCommand::QuadTo { x1, y1, x, y } => { let ((cx, cy), (x, y)) = (at(x1, y1), at(x, y)); FormulaStep::Quad { cx, cy, x, y } }
                    PathCommand::CubicTo { x1, y1, x2, y2, x, y } => {
                        let ((ax, ay), (bx, by), (x, y)) = (at(x1, y1), at(x2, y2), at(x, y));
                        FormulaStep::Cubic { ax, ay, bx, by, x, y }
                    }
                    PathCommand::Close => FormulaStep::Close,
                });
                let steps = steps.collect();
                self.add(color, (!fill).then_some((PEN * SCALE) as f32), steps);
            }
        }
        Some(())
    }

    fn bar(&mut self, x: f64, y: f64, width: f64, height: f64, color: &Color) {
        let ((x0, y0), (x1, y1)) = (self.at(x, y), self.at(x + width, y + height));
        let steps = vec![FormulaStep::Move { x: x0, y: y0 }, FormulaStep::Line { x: x1, y: y0 }, FormulaStep::Line { x: x1, y: y1 }, FormulaStep::Line { x: x0, y: y1 }, FormulaStep::Close];
        self.add(color, None, steps);
    }

    fn add(&mut self, color: &Color, pen: Option<f32>, steps: Vec<FormulaStep>) {
        if !steps.is_empty() {
            let color = (*color != Color::BLACK).then(|| vec![color.r, color.g, color.b, color.a]);
            self.shapes.push(FormulaShape { color, pen, steps });
        }
    }

    /// As high as what is drawn in it, and at least as a small letter, so that a line does not jump for a minus alone.
    fn piece(self, width: f64) -> FormulaPiece {
        let (mut top, mut bottom) = ((-0.45 * SCALE) as f32, 0_f32);
        for shape in &self.shapes {
            let half = shape.pen.unwrap_or(0.0) / 2.0;
            let mut reach = |y: f32| (top, bottom) = (top.min(y - half), bottom.max(y + half));
            for step in &shape.steps {
                match *step {
                    FormulaStep::Move { y, .. } | FormulaStep::Line { y, .. } => reach(y),
                    FormulaStep::Quad { cy, y, .. } => { reach(cy); reach(y) }
                    FormulaStep::Cubic { ay, by, y, .. } => { reach(ay); reach(by); reach(y) }
                    FormulaStep::Close => {}
                }
            }
        }
        FormulaPiece { width: (width * SCALE).max(0.0) as f32, ascent: -top, descent: bottom, shapes: self.shapes }
    }
}

/// The outline of one letter, whose own `y` grows upward.
struct Outline<'a> {
    pen: &'a Pen,
    x: f64,
    y: f64,
    scale: f64,
    steps: Vec<FormulaStep>,
}

impl Outline<'_> {
    fn at(&self, x: f32, y: f32) -> (f32, f32) {
        self.pen.at(self.x + f64::from(x) * self.scale, self.y - f64::from(y) * self.scale)
    }
}

impl OutlineBuilder for Outline<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.at(x, y);
        self.steps.push(FormulaStep::Move { x, y });
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.at(x, y);
        self.steps.push(FormulaStep::Line { x, y });
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let ((cx, cy), (x, y)) = (self.at(x1, y1), self.at(x, y));
        self.steps.push(FormulaStep::Quad { cx, cy, x, y });
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let ((ax, ay), (bx, by), (x, y)) = (self.at(x1, y1), self.at(x2, y2), self.at(x, y));
        self.steps.push(FormulaStep::Cubic { ax, ay, bx, by, x, y });
    }

    fn close(&mut self) {
        self.steps.push(FormulaStep::Close);
    }
}
