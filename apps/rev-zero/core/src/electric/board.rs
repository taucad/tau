//! The circuit of a board, from the Circuit JSON that tscircuit writes. Which parts there are and what is wired to what is
//! in the file. What feeds it is not, and what a chip does nobody can tell from it, so whoever asks says that.

use std::collections::HashMap;

use serde_json::Value;

use super::{Circuit, Element, Is, Wave, rules};

#[derive(Debug, Clone, Default)]
pub struct Board {
    /// The point that each pin is at, by names such as `R1.1`. Point 0 is the ground, where nothing is yet.
    pub pins: HashMap<String, usize>,
    /// The name of each element of the circuit.
    pub names: Vec<String>,
    pub circuit: Circuit,
    /// What was taken for granted, in sentences.
    pub assumed: Vec<String>,
}

/// A small red lamp: 2 V at 20 mA.
const LAMP: Is = Is::Diode { leak: 3.2e-19, softness: 2.0 };
/// A small silicon diode, such as the 1N4148.
const DIODE: Is = Is::Diode { leak: 2.52e-9, softness: 1.752 };

impl Board {
    /// `None` when it is not Circuit JSON.
    pub fn read(json: &str) -> Option<Self> {
        let all: Vec<Value> = serde_json::from_str(json).ok()?;
        let of = |kind: &'static str| all.iter().filter(move |v| v["type"] == kind);
        let text = |v: &Value, field: &str| v[field].as_str().unwrap_or_default().to_owned();
        // Pins, then nets. Each starts as a place of its own.
        let mut place: HashMap<String, usize> = HashMap::new();
        for (kind, id) in [("source_port", "source_port_id"), ("source_net", "source_net_id")] {
            for v in of(kind) {
                let next = place.len();
                place.insert(text(v, id), next);
            }
        }
        let mut group: Vec<usize> = (0..place.len()).collect();
        for trace in of("source_trace") {
            let ends = ["connected_source_port_ids", "connected_source_net_ids"].iter().flat_map(|f| trace[*f].as_array().into_iter().flatten());
            let ends: Vec<usize> = ends.filter_map(|id| place.get(id.as_str()?).copied()).collect();
            ends.windows(2).for_each(|w| rules::wire(&mut group, w[0], w[1]));
        }
        let mut numbers: HashMap<usize, usize> = HashMap::new();
        let mut point = |id: &str| {
            let group = group[*place.get(id)?];
            let next = numbers.len() + 1;
            Some(*numbers.entry(group).or_insert(next))
        };
        let mut board = Self::default();
        for part in of("source_component") {
            let (id, name) = (text(part, "source_component_id"), text(part, "name"));
            let mut ends = [None; 2];
            for port in of("source_port").filter(|p| p["source_component_id"] == id.as_str()) {
                let at = point(&text(port, "source_port_id"))?;
                let pin = port["pin_number"].as_u64();
                // Under the name that the maker gives it too, such as `U1.VCC`.
                board.pins.insert(format!("{name}.{}", text(port, "name")), at);
                board.pins.insert(format!("{name}.{}", pin.map_or_else(|| text(port, "name"), |n| n.to_string())), at);
                if let Some(n @ (1 | 2)) = pin {
                    ends[n as usize - 1] = Some(at);
                }
            }
            let value = |field: &str| part[field].as_f64().filter(|v| *v > 0.0);
            let kind = text(part, "ftype");
            let is = match kind.as_str() {
                "simple_resistor" => value("resistance").map(Is::Resistor),
                "simple_capacitor" => value("capacitance").map(|c| Is::Capacitor(c, 0.0)),
                "simple_inductor" => value("inductance").map(|l| Is::Coil(l, 0.0)),
                "simple_power_source" => value("voltage").map(|v| Is::Volts(Wave::Steady(v))),
                "simple_led" => Some(LAMP),
                "simple_diode" => Some(DIODE),
                _ => None,
            };
            let (Some(is), [Some(a), Some(b)]) = (is, ends) else {
                board.assumed.push(format!("{name} does nothing, because the board does not say what it does."));
                continue;
            };
            match kind.as_str() {
                "simple_led" => board.assumed.push(format!("{name} is a small red LED: 2 V at 20 mA.")),
                "simple_diode" => board.assumed.push(format!("{name} is a small silicon diode.")),
                _ => {}
            }
            board.circuit.elements.push(Element { is, ends: [a, b] });
            board.names.push(name);
        }
        for net in of("source_net") {
            if let Some(at) = point(&text(net, "source_net_id")) {
                board.pins.insert(text(net, "name"), at);
            }
        }
        board.circuit.points = numbers.len() + 1;
        Some(board)
    }

    /// Feeds a pin from the ground. `None` when the board has no such pin.
    pub fn feed(&mut self, pin: &str, wave: Wave) -> Option<()> {
        let at = *self.pins.get(pin)?;
        self.circuit.elements.push(Element { is: Is::Volts(wave), ends: [at, 0] });
        self.names.push(pin.to_owned());
        Some(())
    }

    /// Takes out what no current can reach from what feeds the board, and says so.
    pub fn without_loose(mut self) -> Self {
        let mut group: Vec<usize> = (0..self.circuit.points).collect();
        self.circuit.elements.iter().for_each(|e| rules::wire(&mut group, e.ends[0], e.ends[1]));
        let is_live = |point: usize| group[point] == group[0];
        let mut number = vec![0; self.circuit.points];
        let mut points = 1;
        for point in (1..self.circuit.points).filter(|p| is_live(*p)) {
            number[point] = points;
            points += 1;
        }
        let (mut elements, mut names) = (vec![], vec![]);
        for (e, name) in self.circuit.elements.iter().zip(self.names) {
            if is_live(e.ends[0]) {
                elements.push(Element { ends: e.ends.map(|p| number[p]), ..*e });
                names.push(name);
            } else {
                self.assumed.push(format!("{name} is left out, because nothing feeds it."));
            }
        }
        self.pins.retain(|_, p| is_live(*p));
        self.pins.values_mut().for_each(|p| *p = number[*p]);
        Self { circuit: Circuit { points, elements }, names, ..self }
    }
}
