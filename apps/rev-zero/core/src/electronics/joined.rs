//! What touches in a model, with its names: which pins are one metal, and whether that is as meant.
//!
//! Nothing here decides: `protocol/wiring.rs` says what touches and what is not as meant, and this puts names to its pins.

use super::circuit::Meant;
use super::model::Model;

/// How a part is called inside the circuit whose prim is at `root`: its path below that.
pub fn part_name<'a>(model: &'a Model, root: &str, part: u32) -> &'a str {
    let path = &model.part_paths[part as usize];
    path.strip_prefix(root).and_then(|below| below.strip_prefix('/')).unwrap_or(path)
}

/// How a pin is called, as `Pico GP15`.
pub fn pin_name(model: &Model, root: &str, pin: u32) -> String {
    format!("{} {}", part_name(model, root, model.circuit.pins[pin as usize].part), model.pin_names[pin as usize])
}

/// One sentence for each place where what is built is not what is meant. None when it is wired as meant.
pub fn sentences(model: &Model, root: &str, meant: &Meant) -> Vec<String> {
    let name = |pin| pin_name(model, root, pin);
    let open = meant.open.iter().map(|[a, b]| format!("{} and {} should be joined and are not.", name(*a), name(*b)));
    let bridged = meant.bridged.iter().map(|[a, b]| format!("{} and {} are joined and should not be.", name(*a), name(*b)));
    open.chain(bridged).collect()
}
