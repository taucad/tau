//! What the app cannot do yet. A lane that brings one moves its row to a file of its own, with what measures it.

use crate::{Analysis, How};

const fn waits(id: &'static str, group: &'static str, name: &'static str, source: &'static str, band: f64, reason: &'static str) -> Analysis {
    Analysis { id, group, name, example: None, source, band, how: How::Waits(reason) }
}

pub const STRENGTH: &[Analysis] = &[
    waits("F1", "Strength", "Stress and bending under a load", "Bending of a beam, and stress beside a hole in a plate", 0.05, "Strength"),
    waits("F2", "Strength", "The load at which it bends for good or breaks", "Formula for a beam", 0.15, "Strength"),
    waits("F3", "Strength", "Many loads at once, and the worst mix of them", "Each mix solved afresh", 0.001, "Strength"),
    waits("F4", "Strength", "Buckling", "Euler’s formula", 0.03, "Tones and buckling"),
    waits("F5", "Strength", "Fatigue: how many times it may be loaded", "Basquin’s law", 0.01, "Strength"),
    waits("F6", "Strength", "Pressure inside", "Lamé’s formula for a thick wall", 0.05, "Strength"),
    waits("F7", "Strength", "Spinning, gravity and being accelerated", "Formula for a spinning disc", 0.05, "Strength"),
    waits("F8", "Strength", "Printed parts, weaker between their layers", "Formula for each direction", 0.05, "Strength"),
    waits("F9", "Strength", "Rubber that stretches far", "A published case, to be chosen", 0.1, "A second engine"),
];

pub const VIBRATION: &[Analysis] = &[
    waits("V1", "Vibration and sound", "How it rings", "Formula for a beam", 0.02, "Tones and buckling"),
    waits("V2", "Vibration and sound", "How strongly it shakes", "Formula for one mass on one spring", 0.05, "Tones and buckling"),
    waits("V3", "Vibration and sound", "A drop or a knock", "Formula for a shock in the form of half a wave", 0.15, "Tones and buckling"),
    waits("V4", "Vibration and sound", "The tones of a room or a hollow", "Formulas for a box and a pipe", 0.02, "Tones and buckling"),
];

pub const FLOW: &[Analysis] = &[
    waits("Q1", "Flow", "Flow through something, and the pressure it costs", "Law of Hagen and Poiseuille for a round pipe", 0.03, "Flow"),
    waits("Q2", "Flow", "Flow round something: drag and lift", "M. Schäfer and S. Turek, 1996, case 2D-1", 0.05, "Flow"),
    waits("Q3", "Flow", "Whirls that shake", "M. Schäfer and S. Turek, 1996, case 2D-2", 0.05, "Flow"),
    waits("Q4", "Flow", "Fast flow with many small whirls", "Measured drag of a box, S. F. Hoerner", 0.2, "Flow"),
    waits("Q5", "Flow", "Water with a surface", "Measured collapse of a column of water", 0.1, "Flow"),
    waits("Q7", "Flow", "Propellers", "Measured propellers, University of Illinois", 0.15, "Flow"),
];

pub const ELECTRICITY: &[Analysis] = &[
    waits("E1", "Electricity and magnetism", "Charge, capacity and breakdown", "Formula for a coaxial cable", 0.03, "Electricity"),
    waits("E2", "Electricity and magnetism", "Current through a solid, and the heat of it", "Formula for a bar with a step", 0.03, "Electricity"),
    waits("E3", "Electricity and magnetism", "Magnets and coils at rest", "Formula for the field on the axis of a disc magnet", 0.05, "Electricity"),
    waits("E4", "Electricity and magnetism", "Circuits over time", "Formula for a capacitor that charges", 0.02, "Electricity"),
    waits("E5", "Electricity and magnetism", "Antennas and radio", "A published case, to be chosen", 0.1, "A second engine"),
];

pub const MAKING: &[Analysis] = &[
    waits("B1", "Making it", "The least material that still holds", "A published case, to be chosen", 0.05, "Lighter shapes"),
    waits("B2", "Making it", "What a size does to the result, and the best size", "The difference of two solves", 0.05, "Lighter shapes"),
    waits("B3", "Making it", "Warping that printing leaves", "Formula for a strip in layers", 0.2, "Lighter shapes"),
    waits("B4", "Making it", "Tolerances: how often it will fit", "Normal distribution", 0.02, "Lighter shapes"),
    waits("B5", "Making it", "Balance, floating and tipping", "Law of Archimedes", 0.01, "Lighter shapes"),
];
