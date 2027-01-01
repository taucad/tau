//! Which pin sits in which hole, from where the parts are put, and which holes a wire takes.
//!
//! Nothing here decides: `protocol/wiring.rs` says which hole a pin is over, which holes are free and which is nearest, and
//! this looks the places up. A place is millimetres in the frame of the board, whose holes open towards Z, one for each pin
//! of the circuit that has one.

use super::circuit::{By, Circuit, Join, Kind, Sets};
use super::wiring::{NoEnd, end_for, is_covered, seat, shift};

pub type Places = [Option<[f64; 3]>];

fn pins_of(circuit: &Circuit, part: u32) -> std::ops::Range<u32> {
    let part = &circuit.parts[part as usize];
    part.first_pin..part.first_pin + part.pins
}

/// Where a part's pins went.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Seated {
    pub joins: Vec<Join>,
    /// Pins that stand over no hole. One without a number, such as those of a USB socket, has no place among the holes.
    pub over_none: Vec<u32>,
}

/// Seats a part in the board that it says it is seated in, by where its pins stand.
pub fn seat_part(circuit: &Circuit, places: &Places, part: u32, board: u32) -> Seated {
    seat_moved(circuit, places, part, board, [0.0; 3])
}

fn seat_moved(circuit: &Circuit, places: &Places, part: u32, board: u32, by: [f64; 3]) -> Seated {
    let at = |pin: u32| places[pin as usize].map(|at| (pin, at));
    let holes: Vec<_> = pins_of(circuit, board).filter_map(at).collect();
    let pins: Vec<_> = pins_of(circuit, part).filter_map(at).map(|(pin, at)| (pin, std::array::from_fn(|i| at[i] + by[i]))).collect();
    let mut seated = Seated::default();
    seat(&pins, &holes, |pin, hole| match hole {
        Some(hole) => seated.joins.push(Join { a: pin, b: hole, by: By::Seat }),
        None => seated.over_none.push(pin),
    });
    seated
}

/// Where a part goes when one of its pins is to be in a hole: by how much it moves, and what is then seated. The part is
/// not turned. `None` when the pin or the hole has no place.
pub fn put_part(circuit: &Circuit, places: &Places, pin: u32, hole: u32) -> Option<([f64; 3], Seated)> {
    let by = shift(places[pin as usize]?, places[hole as usize]?);
    let part = |pin: u32| circuit.pins[pin as usize].part;
    Some((by, seat_moved(circuit, places, part(pin), part(hole), by)))
}

/// Where the two ends of a wire go to join two pins, each as near as can be to where the other goes. The error is the pin that
/// has no room for one, and why.
pub fn holes_for_wire(circuit: &Circuit, sets: &Sets, places: &Places, a: u32, b: u32) -> Result<[u32; 2], (u32, NoEnd)> {
    let lying = lying(circuit, places);
    let start = hole_for(circuit, sets, places, &lying, a, b, None).map_err(|why| (a, why))?;
    let end = hole_for(circuit, sets, places, &lying, b, start, Some(start)).map_err(|why| (b, why))?;
    Ok([start, end])
}

/// A part that lies on a board, with the places of the holes that it is in: it lies over what is between them.
struct Lies {
    part: u32,
    board: u32,
    holes: Vec<[f64; 3]>,
}

/// Every part but a wire that is in a board.
fn lying(circuit: &Circuit, places: &Places) -> Vec<Lies> {
    let part = |pin: u32| circuit.pins[pin as usize].part;
    let mut lying: Vec<Lies> = Vec::new();
    for [pin, hole] in circuit.joins.iter().filter(|join| join.by == By::Seat).map(|join| super::wiring::put_in(circuit, join)) {
        let is_board = circuit.parts[part(hole) as usize].kind == Kind::Breadboard;
        let (true, Some(at)) = (is_board && circuit.parts[part(pin) as usize].kind != Kind::Wire, places[hole as usize]) else { continue };
        match lying.iter_mut().find(|one| one.part == part(pin) && one.board == part(hole)) {
            Some(one) => one.holes.push(at),
            None => lying.push(Lies { part: part(pin), board: part(hole), holes: vec![at] }),
        }
    }
    lying
}

fn hole_for(circuit: &Circuit, sets: &Sets, places: &Places, lying: &[Lies], to: u32, towards: u32, used: Option<u32>) -> Result<u32, NoEnd> {
    let towards = places[towards as usize].or(places[to as usize]);
    let is_under = |pin: u32| {
        let board = circuit.pins[pin as usize].part;
        places[pin as usize].is_some_and(|at| lying.iter().any(|one| one.board == board && is_covered(at, &one.holes)))
    };
    // Along the rows and the columns. A pin whose place nobody knows is taken last.
    let far = |pin: u32| match (places[pin as usize], towards) {
        (Some(at), Some(towards)) => shift(at, towards).iter().map(|way| way.abs()).sum(),
        _ => f64::INFINITY,
    };
    end_for(circuit, &sets.metal, to, used, is_under, far)
}
