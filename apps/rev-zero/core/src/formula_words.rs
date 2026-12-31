//! A formula in words: for a voice, and for places that have nothing but letters.
//!
//! Nothing here decides: it goes through what the parser found and says each thing in its order.

use crate::formula_drawing::nodes;
use crate::formulas::Formula;
use ratex_font::symbols::{Mode, get_symbol};
use ratex_parser::parse_node::{AtomFamily, ParseNode};

/// `x² ≤ √(a + b)/2`
pub(crate) fn formula_plain(formula: &Formula) -> String {
    said(formula, false)
}

/// For the picture of one that stands among words.
#[uniffi::export]
pub fn formula_spoken(formula: &Formula) -> String {
    formula_aloud(formula)
}

/// “x squared is at most the square root of a plus b over 2”
pub(crate) fn formula_aloud(formula: &Formula) -> String {
    said(formula, true)
}

fn said(formula: &Formula, is_aloud: bool) -> String {
    let Some(nodes) = nodes(&formula.source) else { return formula.source.clone() };
    let words = Words { is_aloud }.all(&nodes);
    // One space is enough, and none stands before a comma or inside a bracket.
    let mut said = words.split_whitespace().collect::<Vec<_>>().join(" ");
    for (from, to) in [(" ,", ","), (" .", "."), ("( ", "("), (" )", ")"), ("[ ", "["), (" ]", "]"), (" ;", ";")] {
        said = said.replace(from, to);
    }
    said
}

/// What a sign is called, where its own letter would say nothing or something else. The first stands for the second.
const NAMES: &[(&str, &str)] = &[
    ("=", "equals"), ("+", "plus"), ("−", "minus"), ("-", "minus"), ("±", "plus or minus"), ("∓", "minus or plus"), ("×", "times"), ("⋅", "times"),
    ("·", "times"), ("∗", "times"), ("*", "times"), ("÷", "divided by"), ("/", "over"), ("≈", "is about"), ("∼", "is about"), ("≃", "is about"),
    ("≅", "is congruent to"), ("≡", "is identical to"), ("≠", "is not equal to"), ("<", "is less than"), (">", "is greater than"),
    ("≤", "is at most"), ("≥", "is at least"), ("⩽", "is at most"), ("⩾", "is at least"), ("≪", "is much less than"), ("≫", "is much greater than"),
    ("∝", "is proportional to"), ("→", "to"), ("⟶", "to"), ("⇒", "implies"), ("⟹", "implies"), ("⇔", "if and only if"), ("⟺", "if and only if"),
    ("↦", "maps to"), ("∈", "in"), ("∉", "not in"), ("⊂", "is a subset of"), ("⊆", "is a subset of"), ("∪", "union"), ("∩", "intersection"),
    ("∞", "infinity"), ("∂", "partial"), ("∇", "nabla"), ("∑", "the sum"), ("∏", "the product"), ("∫", "the integral"), ("∮", "the closed integral"),
    ("∬", "the double integral"), ("∭", "the triple integral"), ("∘", "of"), ("∣", "bar"), ("|", "bar"), ("∥", "is parallel to"),
    ("⊥", "is perpendicular to"), ("∠", "angle"), ("°", "degrees"), ("′", "prime"), ("…", "and so on"), ("⋯", "and so on"), ("%", "percent"),
    ("∀", "for all"), ("∃", "there is"), ("¬", "not"), ("∧", "and"), ("∨", "or"), ("ℏ", "h bar"), ("ℓ", "l"),
    ("α", "alpha"), ("β", "beta"), ("γ", "gamma"), ("δ", "delta"), ("ϵ", "epsilon"), ("ε", "epsilon"), ("ζ", "zeta"), ("η", "eta"), ("θ", "theta"),
    ("ϑ", "theta"), ("κ", "kappa"), ("λ", "lambda"), ("μ", "mu"), ("ν", "nu"), ("ξ", "xi"), ("π", "pi"), ("ρ", "rho"), ("σ", "sigma"),
    ("τ", "tau"), ("ϕ", "phi"), ("φ", "phi"), ("χ", "chi"), ("ψ", "psi"), ("ω", "omega"), ("Γ", "capital gamma"), ("Δ", "delta"),
    ("Θ", "capital theta"), ("Λ", "capital lambda"), ("Σ", "capital sigma"), ("Φ", "capital phi"), ("Ψ", "capital psi"), ("Ω", "omega"),
];

const RAISED: &str = "0⁰1¹2²3³4⁴5⁵6⁶7⁷8⁸9⁹+⁺-⁻−⁻=⁼(⁽)⁾nⁿiⁱ";
const LOWERED: &str = "0₀1₁2₂3₃4₄5₅6₆7₇8₈9₉+₊-₋−₋=₌(₍)₎aₐeₑoₒxₓhₕkₖlₗmₘnₙpₚsₛtₜiᵢjⱼrᵣuᵤvᵥ";

struct Words {
    is_aloud: bool,
}

impl Words {
    fn all(&self, nodes: &[ParseNode]) -> String {
        let mut said = String::new();
        let mut before_is_sign = true;
        for (place, node) in nodes.iter().enumerate() {
            let is_sign = matches!(node, ParseNode::Atom { family: AtomFamily::Rel | AtomFamily::Bin | AtomFamily::Open | AtomFamily::Punct, .. });
            match node {
                ParseNode::Atom { family: AtomFamily::Bin, text, .. } if before_is_sign && !self.is_aloud => said.push_str(&self.sign(text)),
                ParseNode::Atom { family: AtomFamily::Bin | AtomFamily::Rel, text, .. } => said.push_str(&format!(" {} ", self.sign(text))),
                ParseNode::Atom { family: AtomFamily::Punct, text, .. } => said.push_str(&format!("{} ", self.sign(text))),
                _ => {
                    let one = self.one(node);
                    // `m g` is two letters and no milligram, and `sin` is no part of what stands beside it.
                    let is_name = |node: &ParseNode| matches!(node, ParseNode::Op { .. } | ParseNode::OperatorName { .. });
                    let is_number = |node: Option<&ParseNode>| {
                        // `10^3` is a 1, and a 0 with something above it.
                        let digit = match node { Some(ParseNode::SupSub { base: Some(base), .. }) => Some(base.as_ref()), other => other };
                        matches!(digit, Some(ParseNode::TextOrd { text, .. }) if text.chars().all(|letter| letter.is_ascii_digit() || ".,".contains(letter)))
                    };
                    let before = place.checked_sub(1).map(|before| &nodes[before]);
                    if is_name(node) || before.is_some_and(is_name) || (self.is_aloud && !(is_number(before) && is_number(Some(node)))) {
                        said.push(' ');
                    }
                    said.push_str(&one);
                }
            }
            before_is_sign = is_sign;
        }
        said
    }

    fn sign(&self, text: &str) -> String {
        let letter = match get_symbol(text, Mode::Math).or_else(|| get_symbol(text, Mode::Text)).and_then(|symbol| symbol.codepoint) {
            Some('\u{2212}') if !self.is_aloud => "−".to_string(),
            Some(letter) => letter.to_string(),
            None => text.trim_start_matches('\\').to_string(),
        };
        match NAMES.iter().find(|(sign, _)| self.is_aloud && *sign == letter) {
            Some((_, name)) => name.to_string(),
            None => letter,
        }
    }

    /// In brackets when it is more than one thing, so that it is clear what belongs to it.
    fn held(&self, node: &ParseNode) -> String {
        let said = self.one(node).trim().to_string();
        if !self.is_aloud && said.contains([' ', '/', '+', '−', '·']) && !(said.starts_with('(') && said.ends_with(')')) { format!("({said})") } else { said }
    }

    fn raised(&self, said: &str) -> String {
        match said {
            "∘" | "°" | "of" | "degrees" => return if self.is_aloud { " degrees" } else { "°" }.into(),
            _ if said.chars().all(|letter| letter == '′') => return said.into(),
            _ => {}
        }
        if self.is_aloud {
            return match said {
                "2" => " squared".into(),
                "3" => " cubed".into(),
                "prime" => " prime".into(),
                _ => format!(" to the power {said} "),
            };
        }
        small(said, RAISED).unwrap_or_else(|| if said.chars().count() == 1 { format!("^{said}") } else { format!("^({})", said.trim_matches(['(', ')'])) })
    }

    fn one(&self, node: &ParseNode) -> String {
        match node {
            ParseNode::Atom { text, .. } | ParseNode::MathOrd { text, .. } | ParseNode::TextOrd { text, .. } | ParseNode::OpToken { text, .. } => self.sign(text),
            ParseNode::SpacingNode { .. } | ParseNode::Kern { .. } | ParseNode::Cr { .. } => " ".into(),
            ParseNode::SupSub { base, sup, sub, .. } => {
                let is_large = matches!(base.as_deref(), Some(ParseNode::Op { symbol: true, .. }));
                let mut said = base.as_deref().map(|base| if matches!(base, ParseNode::LeftRight { .. }) { self.one(base) } else { self.held(base) }).unwrap_or_default();
                let (sup, sub) = (sup.as_deref().map(|sup| self.one(sup).trim().to_string()), sub.as_deref().map(|sub| self.one(sub).trim().to_string()));
                if is_large && self.is_aloud {
                    said.push_str(&sub.map(|sub| format!(" from {sub}")).unwrap_or_default());
                    said.push_str(&sup.map(|sup| format!(" to {sup}")).unwrap_or_default());
                    return said + " of ";
                }
                if let Some(sub) = sub {
                    said.push_str(&if self.is_aloud { format!(" {sub} ") } else { small(&sub, LOWERED).unwrap_or_else(|| if sub.contains(' ') { format!("_({sub})") } else { format!("_{sub}") }) });
                }
                said + &sup.map(|sup| self.raised(&sup)).unwrap_or_default()
            }
            ParseNode::GenFrac { numer, denom, has_bar_line, .. } => {
                let (above, below) = (self.held(numer), self.held(denom));
                match (self.is_aloud, has_bar_line) {
                    (true, false) => format!(" {above} choose {below} "),
                    (true, true) if above.contains(' ') || below.contains(' ') => format!(" the fraction {above}, over {below}, end of fraction "),
                    (true, true) => format!(" {above} over {below} "),
                    (false, true) => format!("{above}/{below}"),
                    (false, false) => format!("({above} {below})"),
                }
            }
            ParseNode::Sqrt { body, index, .. } => {
                let (body, index) = (self.held(body), index.as_deref().map(|index| self.one(index).trim().to_string()));
                match (self.is_aloud, index) {
                    (true, None) => format!(" the square root of {body} "),
                    (true, Some(index)) if index == "3" => format!(" the cube root of {body} "),
                    (true, Some(index)) => format!(" the root {index} of {body} "),
                    (false, None) => format!("√{body}"),
                    (false, Some(index)) => format!("{}√{body}", small(&index, RAISED).unwrap_or(index)),
                }
            }
            ParseNode::Accent { label, base, .. } | ParseNode::AccentUnder { label, base, .. } => {
                let said = self.one(base);
                if !self.is_aloud {
                    return said;
                }
                match label.as_str() {
                    "\\vec" | "\\overrightarrow" => format!(" vector {said} "),
                    "\\dot" => format!(" {said} dot "),
                    "\\ddot" => format!(" {said} double dot "),
                    "\\hat" | "\\widehat" => format!(" {said} hat "),
                    "\\bar" => format!(" {said} bar "),
                    "\\tilde" | "\\widetilde" => format!(" {said} tilde "),
                    _ => said,
                }
            }
            ParseNode::Op { name, body, .. } => match (name, body) {
                (Some(name), _) if name.starts_with('\\') && get_symbol(name, Mode::Math).is_some() => self.sign(name),
                (Some(name), _) => name.trim_start_matches('\\').into(),
                (None, Some(body)) => self.joined(body),
                (None, None) => String::new(),
            },
            // The letters of a word belong together, also for a voice.
            ParseNode::OperatorName { body, .. } => self.joined(body),
            ParseNode::Text { body, .. } => self.joined(body),
            ParseNode::Font { font, body, .. } if font == "mathrm" || font == "mathsf" || font == "mathtt" => match body.as_ref() {
                ParseNode::OrdGroup { body, .. } => self.joined(body),
                other => self.one(other),
            },
            ParseNode::Font { body, .. }
            | ParseNode::Overline { body, .. }
            | ParseNode::Underline { body, .. }
            | ParseNode::Smash { body, .. }
            | ParseNode::Lap { body, .. }
            | ParseNode::RaiseBox { body, .. }
            | ParseNode::VCenter { body, .. }
            | ParseNode::Enclose { body, .. }
            | ParseNode::HorizBrace { base: body, .. } => self.one(body),
            ParseNode::OrdGroup { body, .. }
            | ParseNode::Color { body, .. }
            | ParseNode::Styling { body, .. }
            | ParseNode::Sizing { body, .. }
            | ParseNode::MClass { body, .. }
            | ParseNode::Href { body, .. }
            | ParseNode::HBox { body, .. }
            | ParseNode::Pmb { body, .. }
            | ParseNode::Tag { body, .. }
            | ParseNode::Html { body, .. }
            | ParseNode::MathChoice { text: body, .. }
            | ParseNode::HtmlMathMl { mathml: body, .. } => self.all(body),
            ParseNode::LeftRight { body, left, right, .. } => {
                let (left, right) = (self.fence(left), self.fence(right));
                format!("{left}{}{right}", self.all(body).trim())
            }
            ParseNode::DelimSizing { delim, .. } | ParseNode::Middle { delim, .. } => self.fence(delim),
            ParseNode::Array { body, .. } => {
                let rows = body.iter().map(|row| row.iter().map(|cell| self.one(cell).trim().to_string()).filter(|cell| !cell.is_empty()).collect::<Vec<_>>().join(" "));
                rows.filter(|row| !row.is_empty()).collect::<Vec<_>>().join("; ")
            }
            ParseNode::XArrow { body, .. } => format!(" {} {} ", if self.is_aloud { "to" } else { "→" }, self.one(body)),
            ParseNode::Verb { body, .. } => body.clone(),
            ParseNode::Url { url, .. } => url.clone(),
            _ => String::new(),
        }
    }

    /// The letters of a word.
    fn joined(&self, body: &[ParseNode]) -> String {
        let plain = Words { is_aloud: false };
        body.iter().map(|node| if node.symbol_text().is_some_and(|text| text.chars().count() == 1 && text != "~") || !self.is_aloud { plain.one(node) } else { self.one(node) }).collect()
    }

    fn fence(&self, delim: &str) -> String {
        if delim == "." { String::new() } else { self.sign(delim).replace("is parallel to", "double bar") + if self.is_aloud { " " } else { "" } }
    }
}

/// With the small letters of one line, if there are any for all of it.
fn small(said: &str, letters: &str) -> Option<String> {
    let pairs: Vec<char> = letters.chars().collect();
    let small: Option<String> = said.chars().map(|letter| pairs.chunks_exact(2).find(|pair| pair[0] == letter).map(|pair| pair[1])).collect();
    small.filter(|small| !small.is_empty())
}
