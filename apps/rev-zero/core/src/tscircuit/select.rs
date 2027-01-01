//! How a script says which pin it means: `.R1 > .pin1`, `R1.1`, `net.GND`, `.S1 .U1 > .VCC`.
//!
//! tscircuit reads these as the selectors of a web page, over the tree of its things. This reads the same ones, and refuses by
//! name what it does not read.
//!
//! Nothing here decides: which pin is meant is tscircuit's to say, and `core/examples/tscircuit.rs` holds the nets that come of it
//! against tscircuit itself.

use super::said::{At, End};
use super::words::{Made, Reader, Refusal, Why};

/// A thing that can be selected.
pub(super) struct Node {
    tag: String,
    names: Vec<String>,
    parent: Option<usize>,
    children: Vec<usize>,
    pub is_circuit: bool,
    pub scope: usize,
    pub end: Option<End>,
}

#[derive(Default)]
pub(super) struct Tree {
    pub nodes: Vec<Node>,
}

/// What a word joins: an end that is known, and others as the script says them.
pub(super) struct Wish {
    pub from: Option<End>,
    pub ends: Vec<String>,
}

impl Reader<'_> {
    /// Finds every pin that was named, now that all parts are known.
    pub fn join(&mut self) -> Made<()> {
        for (scope, at, Wish { from, ends }) in std::mem::take(&mut self.wishes) {
            let mut join: Vec<End> = from.into_iter().collect();
            for said in ends {
                join.push(self.tree.end(scope, said, at)?);
            }
            self.circuit.joins.push(join);
        }
        Ok(())
    }
}

impl Tree {
    pub fn add(&mut self, tag: &str, names: Vec<String>, parent: Option<usize>, scope: usize) -> usize {
        let at = self.nodes.len();
        self.nodes.push(Node { tag: tag.to_owned(), names, parent, children: Vec::new(), is_circuit: false, scope, end: None });
        if let Some(parent) = parent {
            self.nodes[parent].children.push(at);
        }
        at
    }

    fn end(&self, scope: usize, said: String, at: At) -> Made<End> {
        match self.find(scope, &said) {
            Ok(Some(end)) => Ok(end),
            Ok(None) => Err(Refusal { at, why: Why::NoSuchPin { said } }),
            Err(why) => Err(Refusal { at, why }),
        }
    }

    fn find(&self, scope: usize, said: &str) -> Result<Option<End>, Why> {
        let Some(top) = self.nodes.iter().position(|node| node.is_circuit && node.scope == scope) else { return Ok(None) };
        let wants_net = said.contains("net.");
        let end = |node: usize| self.nodes[node].end.filter(|end| matches!(end, End::Net(_)) == wants_net);
        let text = prepared(said);
        let found = self.select(top, &text, said)?;
        if let Some(end) = found.iter().find_map(|node| end(*node)) {
            return Ok(Some(end));
        }
        // A part with one pin may stand for it.
        if !wants_net && said.rfind('.') <= said.rfind(' ') {
            let found = if found.is_empty() && !said.contains(['.', '#', '[']) { self.select(top, &format!(".{text}"), said)? } else { found };
            if let Some(part) = found.first() {
                let mut pins = self.nodes[*part].children.iter().filter(|child| self.nodes[**child].tag == "port");
                if let (Some(one), None) = (pins.next(), pins.next()) {
                    return Ok(self.nodes[*one].end);
                }
            }
        }
        Ok(None)
    }

    fn select(&self, top: usize, text: &str, said: &str) -> Result<Vec<usize>, Why> {
        let steps = steps(text).ok_or_else(|| Why::Selector { said: said.to_owned() })?;
        let mut found = Vec::new();
        self.walk(top, &mut |node| {
            if node != top && self.fits(node, &steps, top) {
                found.push(node);
            }
        });
        if !found.is_empty() {
            return Ok(found);
        }
        // Nothing here: the first word may be a circuit inside this one, and the rest is asked there.
        let (first, rest) = text.split_once(' ').unwrap_or((text, ""));
        let Some(first) = self::steps(first).filter(|steps| steps.len() == 1).and_then(|mut steps| steps.pop()) else { return Ok(found) };
        let mut waiting: Vec<usize> = self.nodes[top].children.iter().rev().copied().collect();
        while let Some(at) = waiting.pop() {
            let node = &self.nodes[at];
            if !node.is_circuit {
                continue;
            }
            if first.fits(node) {
                return if rest.is_empty() { Ok(found) } else { self.select(at, rest, said) };
            }
            waiting.extend(node.children.iter().rev());
        }
        Ok(found)
    }

    /// Every thing of a circuit but what is in the circuits inside it.
    fn walk(&self, at: usize, see: &mut dyn FnMut(usize)) {
        see(at);
        for child in self.nodes[at].children.iter().filter(|child| !self.nodes[**child].is_circuit) {
            self.walk(*child, see);
        }
    }

    fn fits(&self, node: usize, steps: &[Step], top: usize) -> bool {
        let Some((last, before)) = steps.split_last() else { return true };
        if !last.fits(&self.nodes[node]) {
            return false;
        }
        if before.is_empty() {
            return !last.is_child || self.nodes[node].parent == Some(top);
        }
        let mut above = self.nodes[node].parent;
        while let Some(at) = above {
            if self.fits(at, before, top) {
                return true;
            }
            if last.is_child {
                return false;
            }
            above = self.nodes[at].parent;
        }
        false
    }
}

/// One step of a selector: a tag, names, and whether the step before has to be its parent.
struct Step {
    is_child: bool,
    tag: Option<String>,
    names: Vec<String>,
}

impl Step {
    fn fits(&self, node: &Node) -> bool {
        self.tag.as_ref().is_none_or(|tag| *tag == node.tag) && self.names.iter().all(|name| node.names.contains(name))
    }
}

/// `None` for a way to select that is not read here.
fn steps(text: &str) -> Option<Vec<Step>> {
    let mut steps = Vec::new();
    let mut is_child = false;
    for word in text.replace('>', " > ").split_whitespace() {
        if word == ">" {
            if is_child {
                return None;
            }
            is_child = true;
            continue;
        }
        if word.contains(['[', ']', '#', ':', '*', ',', '~', '+', '"', '\'', '(']) {
            return None;
        }
        let mut pieces = word.split('.');
        let tag = pieces.next().filter(|tag| !tag.is_empty()).map(str::to_ascii_lowercase);
        steps.push(Step { is_child, tag, names: pieces.map(str::to_owned).collect() });
        is_child = false;
    }
    (!is_child && !steps.is_empty()).then_some(steps)
}

/// The long way to say what was said the short way: `R1.2` is `.R1 > .pin2`, for a name that begins with a capital letter.
fn prepared(said: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for word in said.replace('>', " > ").split_whitespace() {
        let is_plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
        let short = word.split_once('.').filter(|(name, pin)| {
            name.starts_with(|c: char| c.is_ascii_uppercase()) && !pin.is_empty() && name.chars().chain(pin.chars()).all(is_plain)
        });
        let is_pin = |word: &str| word.strip_prefix("pin").is_some_and(|rest| rest.starts_with(|c: char| c == '.' || c.is_ascii_digit()));
        match short {
            Some((name, pin)) => {
                let number = if pin.bytes().all(|byte| byte.is_ascii_digit()) { "pin" } else { "" };
                out.push(format!(".{name} > .{number}{pin}"));
            }
            None if !out.is_empty() && is_pin(word) => out.push(word.replacen("pin", "port", 1)),
            None => out.push(word.to_owned()),
        }
    }
    out.join(" ")
}
