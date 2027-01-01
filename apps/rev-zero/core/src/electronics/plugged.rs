//! The list of what is plugged where, which a person holds against the bench.
//!
//! Nothing here decides: `protocol/wiring.rs` says which lines there are, and this puts names to them.

use super::circuit::Kind;
use super::joined::{part_name, pin_name};
use super::model::Model;
use super::wiring::plugged;

/// One line for each part that is plugged in, and one for each wire with both its ends.
pub fn lines(model: &Model, root: &str) -> Vec<String> {
    let circuit = &model.circuit;
    let called = |pin: u32| match circuit.pins[pin as usize].number {
        // A script counts its pins and calls them nothing else.
        Some(number) if model.pin_names[pin as usize] == format!("pin{number}") => format!("pin {number}"),
        Some(number) => format!("pin {number} ({})", model.pin_names[pin as usize]),
        None => model.pin_names[pin as usize].clone(),
    };
    let plugs = plugged(circuit);
    let mut lines = Vec::new();
    for (at, plug) in plugs.iter().enumerate() {
        let part = part_name(model, root, plug.part);
        if circuit.parts[plug.part as usize].kind == Kind::Wire {
            if plugs[..at].iter().any(|before| before.part == plug.part) {
                continue;
            }
            let ends: Vec<String> = plugs[at..]
                .iter()
                .filter(|other| other.part == plug.part)
                .flat_map(|other| [Some(other.first), (other.count > 1).then_some(other.last)])
                .flatten()
                .map(|[_, into]| pin_name(model, root, into))
                .collect();
            lines.push(format!("{part}: {}", ends.join(" to ")));
            continue;
        }
        let into = |[pin, into]: [u32; 2]| format!("{} in {}", called(pin), pin_name(model, root, into));
        lines.push(match plug.count {
            1 => format!("{part}: {}", into(plug.first)),
            2 => format!("{part}: {}, {}", into(plug.first), into(plug.last)),
            count => format!("{part}: {} to {}, {count} pins", into(plug.first), into(plug.last)),
        });
    }
    lines
}
