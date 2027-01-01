//! Proofs of `core/src/materials/`.

use crate::materials::*;
use crate::protocol::Design;

/// One longer than the longest id. A longer name differs from each id by its length alone.
const LONGEST: usize = 22;

/// A name leads to the row that has it, or to none when no row has it. It never leads to another material.
///
/// Names are compared byte by byte, so any bytes stand for any name.
#[kani::proof]
#[kani::unwind(100)]
fn a_name_leads_to_its_own_row_or_to_none() {
    let bytes: [u8; LONGEST] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= LONGEST);
    // SAFETY: nothing here reads the name as letters.
    let name = unsafe { std::str::from_utf8_unchecked(&bytes[..length]) };
    let found = material(name).map(std::ptr::from_ref);
    let mut rows_with_the_name = 0;
    for row in materials() {
        assert!(row.id.len() < LONGEST);
        let has_it = row.id == name;
        assert!(has_it == (found == Some(std::ptr::from_ref(row))));
        rows_with_the_name += usize::from(has_it);
    }
    assert!(rows_with_the_name == usize::from(found.is_some()));
}

/// Every row can be true of a real material: it has weight, it resists, it does not grow when squeezed, and it gives way
/// before it breaks.
#[kani::proof]
#[kani::unwind(100)]
fn every_row_can_be_real() {
    for row in materials() {
        assert!(row.density > 0.0 && row.density.is_finite());
        assert!(row.young.is_none_or(|young| young > 0.0 && young.is_finite()));
        assert!(row.poisson.is_none_or(|ratio| (0.0..0.5).contains(&ratio)));
        assert!(row.heat.conductivity.is_none_or(|heat| heat > 0.0 && heat.is_finite()));
        assert!(row.heat.specific_heat.is_none_or(|heat| heat > 0.0 && heat.is_finite()));
        assert!(row.electric.resistivity.is_none_or(|ohms| ohms > 0.0 && ohms.is_finite()));
        // Less load lasts longer, and none of it is above what breaks the material at once.
        for pair in row.fatigue.windows(2) {
            assert!(pair[0].stress > pair[1].stress && pair[0].cycles < pair[1].cycles);
        }
        for point in row.fatigue {
            assert!(point.stress > 0.0 && row.tensile_strength.is_none_or(|breaks| point.stress < breaks));
        }
        if let (Some(gives), Some(breaks)) = (row.yield_strength, row.tensile_strength) {
            assert!(gives > 0.0 && gives <= breaks);
        }
    }
}

/// Each further name in the library for assemblies stands for a row that exists, so that none is left out in silence.
#[kani::proof]
#[kani::unwind(100)]
fn every_other_name_has_a_row() {
    for (_, id, _) in usd::ALSO {
        assert!(material(id).is_some());
    }
    for (_, id) in workshop::NAMES {
        assert!(material(id).is_some());
    }
}

/// Each way of making a thing has a usual material, and it is one that can be made in that way.
#[kani::proof]
#[kani::unwind(100)]
fn what_is_usual_can_be_made_so() {
    for design in [Design::Printing, Design::Resin, Design::SheetMetal, Design::Machining, Design::Woodworking] {
        assert!(usual(design).is_some_and(|row| is_made_by(design, row)));
    }
    assert!(usual(Design::Realistic).is_none());
}

/// The same for a fluid: its name leads to it or to none, and each can flow, warm up and carry heat.
#[kani::proof]
#[kani::unwind(100)]
fn a_name_leads_to_its_own_fluid_or_to_none() {
    const LONGEST: usize = 12;
    let bytes: [u8; LONGEST] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= LONGEST);
    // SAFETY: nothing here reads the name as letters.
    let name = unsafe { std::str::from_utf8_unchecked(&bytes[..length]) };
    let found = fluid(name).map(std::ptr::from_ref);
    for row in fluids() {
        assert!(row.id.len() < LONGEST);
        assert!((row.id == name) == (found == Some(std::ptr::from_ref(row))));
        assert!(row.density > 0.0 && row.viscosity > 0.0 && row.specific_heat > 0.0 && row.conductivity > 0.0);
    }
}
