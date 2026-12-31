//! Whole studies of circuits, as the assistant writes them, against answers that are known from formulas. Fails when one
//! leaves its band.
//!
//! `cargo run --release --example circuit_studies`

use std::process::ExitCode;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// A board as tscircuit lists it: each component with its kind, the field of its value, and the wire that each of its two
/// pins is on.
fn board(components: &[(&str, &str, &str, f64, [&str; 2])]) -> Vec<StudyPlacedPart> {
    let mut all = vec![];
    let mut wires: Vec<&str> = vec![];
    for (name, kind, field, value, ends) in components {
        all.push(format!(r#"{{ "type": "source_component", "source_component_id": "{name}", "name": "{name}", "ftype": "{kind}", "{field}": {value} }}"#));
        for (pin, wire) in ends.iter().enumerate() {
            let pin = pin + 1;
            all.push(format!(r#"{{ "type": "source_port", "source_port_id": "{name}_{pin}", "source_component_id": "{name}", "name": "pin{pin}", "pin_number": {pin} }}"#));
            all.push(format!(r#"{{ "type": "source_trace", "connected_source_port_ids": ["{name}_{pin}"], "connected_source_net_ids": ["{wire}"] }}"#));
            if !wires.contains(wire) {
                wires.push(wire);
                all.push(format!(r#"{{ "type": "source_net", "source_net_id": "{wire}", "name": "{wire}" }}"#));
            }
        }
    }
    let mesh = PartMesh { vertices: vec![], indices: vec![], edges: vec![], triangle_count: 0 };
    vec![StudyPlacedPart { mesh, transform: vec![], name: Some("/Circuit/Board".into()), material: None, circuits: vec![format!("[{}]", all.join(","))] }]
}

struct Table {
    failed: bool,
    desk: StudyDesk,
}

impl Table {
    fn ask(&self, study: &str, boards: &[StudyPlacedPart]) -> Result<StudyOutcome, Error> {
        let outcome = self.desk.answer(study_from_json(study.into())?, boards.to_vec())?;
        for f in &outcome.findings {
            println!("      {}{} {:.5} {}, off by {:?}", f.mix.as_ref().map_or(String::new(), |mix| format!("{mix}: ")), f.name, f.value, study_unit_sign(f.unit), f.off.whole());
        }
        outcome.assumed.iter().chain(&outcome.found).for_each(|sentence| println!("      {sentence}"));
        Ok(outcome)
    }

    fn row(&mut self, what: &str, outcome: &StudyOutcome, name: &str, known: f64) {
        let got = outcome.findings.iter().find(|f| f.name == name).map_or(f64::NAN, |f| f.value);
        let off = got / known - 1.0;
        let is_fine = off.abs() <= 0.02;
        self.failed |= !is_fine;
        println!("{} {what:<62} {got:>11.6} {known:>11.6} {:>+6.2}% of 2%", if is_fine { ' ' } else { '!' }, 100.0 * off);
    }

    fn refuses(&mut self, what: &str, study: &str, boards: &[StudyPlacedPart], word: &str) {
        let said = self.ask(study, boards).err().map(|fault| fault.to_string());
        println!("      {}", said.as_deref().unwrap_or("nothing"));
        let holds = said.is_some_and(|said| said.contains(word));
        self.failed |= !holds;
        println!("{} {what} is refused", if holds { ' ' } else { '!' });
    }
}

fn main() -> Result<ExitCode, Error> {
    let mut table = Table { failed: false, desk: StudyDesk::new(100_000_000) };
    let steady = |of: &str, more: &str| {
        format!(
            r#"{{ "name": "Fed", "kind": "circuit", "of": "{of}", "held": [{{ "how": "voltage", "on": "IN", "amount": 5 }}, {{ "how": "voltage", "on": "GND", "amount": 0 }}]{more} }}"#
        )
    };
    let fed = |cause: &str, amount: &str, seconds: f64| {
        format!(
            r#"{{ "name": "Fed", "kind": "circuit", "of": "R1", "seconds": {seconds}, "held": [{{ "how": "voltage", "on": "GND", "amount": 0 }}],
                "loads": {{ "in": {{ "what": "{cause}", "on": "IN", "amount": {amount} }} }} }}"#
        )
    };

    let filter = board(&[("R1", "simple_resistor", "resistance", 1e3, ["IN", "MID"]), ("C1", "simple_capacitor", "capacitance", 1e-6, ["MID", "GND"])]);
    let full = table.ask(&steady("C1", ""), &filter)?;
    table.row("1 µF behind 1 kΩ is full after", &full, "settles_after", 50f64.ln() * 1e-3);
    table.row("    with the first rush of", &full, "current", 5e-3);
    let early = table.ask(&steady("C1", r#", "seconds": 0.001"#), &filter)?;
    table.row("    and after 1 ms it has", &early, "voltage", 5.0 * (1.0 - (-1f64).exp()));

    let coil = board(&[("R1", "simple_resistor", "resistance", 10.0, ["IN", "MID"]), ("L1", "simple_inductor", "inductance", 1e-2, ["MID", "GND"])]);
    let through = table.ask(&steady("L1", ""), &coil)?;
    table.row("10 mH behind 10 Ω let everything through after", &through, "settles_after", 50f64.ln() * 1e-3);
    table.row("    which is", &through, "current", 0.5);

    let lamp = board(&[("R1", "simple_resistor", "resistance", 330.0, ["IN", "MID"]), ("LED1", "simple_led", "x", 0.0, ["MID", "GND"])]);
    // What is over the lamp and what is over the resistor make 5 V.
    let (mut low, mut high) = (0.0f64, 5.0 / 330.0);
    for _ in 0..100 {
        let amps = (low + high) / 2.0;
        let over = 2.0 * 0.025_865 * (amps / 3.2e-19f64).ln_1p();
        if over + 330.0 * amps < 5.0 { low = amps } else { high = amps }
    }
    let lit = table.ask(&steady("LED1", ""), &lamp)?;
    table.row("a red lamp behind 330 Ω gets", &lit, "current", low);
    table.row("    and warms with", &lit, "loss", low * (5.0 - 330.0 * low));

    let two = board(&[("R1", "simple_resistor", "resistance", 1e4, ["IN", "MID"]), ("R2", "simple_resistor", "resistance", 2e4, ["MID", "GND"])]);
    let shared = table.ask(&steady("R2", ""), &two)?;
    table.row("the larger of two resistors has two thirds", &shared, "voltage", 10.0 / 3.0);
    let whole = table.ask(&steady("R2", "").replace(r#""of": "R2", "#, ""), &two)?;
    table.row("    and the board takes", &whole, "current", 5.0 / 3e4);
    table.row("    and warms with", &whole, "loss", 25.0 / 3e4);

    let one = board(&[("R1", "simple_resistor", "resistance", 100.0, ["IN", "GND"])]);
    let dimmed = table.ask(&fed("pulses", "[5, 1000, 0.3]", 0.05), &one)?;
    table.row("100 Ω that get 5 V for 30% of the time warm with", &dimmed, "loss", 0.3 * 0.25);
    let socket = table.ask(&fed("alternates", "[325, 50]", 0.2), &one)?;
    table.row("100 Ω on a socket warm with", &socket, "loss", 325.0f64.powi(2) / 200.0);
    let driven = table.ask(&fed("current", "0.02", 0.01), &one)?;
    table.row("100 Ω with 20 mA have", &driven, "voltage", 2.0);

    table.refuses("a model without a board", &steady("R1", ""), &[], "no circuit board");
    table.refuses("a component that is not there", &steady("R9", ""), &one, "R1");
    table.refuses("a pin that is not there", &steady("R1", "").replace("IN", "R1.3"), &one, "R1.1");
    table.refuses("two voltages on one wire", &steady("R1", "").replace("GND", "R1.1"), &one, "one wire");
    table.refuses("a switched pin without a time", &fed("pulses", "[5, 1000, 0.3]", 1.0).replace(r#""seconds": 1, "#, ""), &one, "seconds");
    table.refuses("a way in without a way out", &fed("pulses", "[5, 1000, 0.3]", 1.0).replace(r#"{ "how": "voltage", "on": "GND", "amount": 0 }"#, ""), &one, "way out");
    table.refuses("a limit on rest that never comes", &steady("C1", r#", "seconds": 0.001, "expect": { "settles_after": { "below": 1 } }"#), &filter, "does not come to rest");

    println!("{}", if table.failed { "Something left its band." } else { "All of it is as it should be." });
    Ok(if table.failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
