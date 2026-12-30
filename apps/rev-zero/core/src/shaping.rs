//! Writes a part that came out lighter as a model: a `.field` file of bars, which a person moves with sliders and the
//! assistant changes line by line.
//!
//! Nothing here decides: it writes down the bars that it is given. Where they lie, how thick they are and how finely they
//! are drawn comes from `rev-zero-analysis`, and `examples/shaping.rs` asks the engine about the finished model.

use std::fmt::Write as _;

use crate::analysis::{Bars, lighter_rules::drawn_in};

/// The model of `bars` inside the box from `low` to `high` (metres), where the part was allowed to be. Its formula is
/// [`Bars::far`], in millimetres.
pub fn bars_model(title: &str, bars: &Bars, low: [f64; 3], high: [f64; 3]) -> String {
    let number = |v: f64| {
        let v = (v * 1e6).round() / 1e3;
        // Never -0.
        format!("{}", if v == 0.0 { 0.0 } else { v })
    };
    let list = |v: [f64; 3]| format!("[{}, {}, {}]", number(v[0]), number(v[1]), number(v[2]));
    let title: String = title.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let thinnest = bars.bars.iter().map(|b| b.radius).fold(f64::INFINITY, f64::min);
    let longest = (0..3).map(|x| high[x] - low[x]).fold(0.0, f64::max);
    let step = drawn_in(thinnest, longest);
    let mut out = format!("// {title}\n// Bars between points, sized for the loads. Take one out or move a point, then check it again.\n");
    let _ = write!(
        out,
        "// Thickness of the bars, 1 as worked out\nthickness = 1; // [0.6:0.05:1.6]\n\
         // How softly bars grow into each other\nblend = {}; // [0.2:0.1:2]\n\
         /* [Hidden] */\nbounds = [{}, {}];\nstep = {};\n",
        number(bars.blend),
        list(low),
        list(high),
        number(step),
    );
    out.push_str("// Where bars meet\n");
    for (i, point) in bars.points.iter().enumerate() {
        if bars.bars.iter().any(|b| b.ends.contains(&(i as u32))) {
            let _ = writeln!(out, "p{i} = {};", list(*point));
        }
    }
    out.push_str(
        "\nfunction clamp(t) = min(max(t, 0), 1);\n\
         function apart(q, along) = norm(q - along * clamp(q * along / (along * along)));\n\
         // From one point to another, this thick\n\
         function bar(p, a, b, radius) = exp((radius * thickness - apart(p - a, b - a)) / blend);\n",
    );
    if !bars.blocks.is_empty() {
        out.push_str("// A block that stays whole: its middle, and half its size\nfunction block(p, middle, half) = max(abs(p.x - middle.x) - half.x, abs(p.y - middle.y) - half.y, abs(p.z - middle.z) - half.z);\n");
    }
    out.push_str("function bars(p) =\n");
    for (i, bar) in bars.bars.iter().enumerate() {
        let after = if i + 1 < bars.bars.len() { " +" } else { ";" };
        let _ = writeln!(out, "  bar(p, p{}, p{}, {}){after}", bar.ends[0], bar.ends[1], number(bar.radius));
    }
    let all = "-blend * ln(max(bars(p), 1e-300))";
    if bars.blocks.is_empty() {
        let _ = writeln!(out, "function field(p) = {all};");
    } else {
        let blocks: Vec<String> = bars.blocks.iter().map(|[middle, half]| format!("block(p, {}, {})", list(*middle), list(*half))).collect();
        let _ = writeln!(out, "function field(p) = min({all}, {});", blocks.join(", "));
    }
    out
}
