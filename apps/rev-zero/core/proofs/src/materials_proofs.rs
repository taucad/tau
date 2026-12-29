//! Proofs of `core/src/materials/`.

use crate::materials::*;

/// One longer than the longest id. A longer name differs from each id by its length alone.
const LONGEST: usize = 22;

/// A name leads to the row that has it, or to none when no row has it. It never leads to another material.
///
/// Names are compared byte by byte, so any bytes stand for any name.
#[kani::proof]
#[kani::unwind(70)]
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
#[kani::unwind(70)]
fn every_row_can_be_real() {
    for row in materials() {
        assert!(row.density > 0.0 && row.density.is_finite());
        assert!(row.young.is_none_or(|young| young > 0.0 && young.is_finite()));
        assert!(row.poisson.is_none_or(|ratio| (0.0..0.5).contains(&ratio)));
        if let (Some(gives), Some(breaks)) = (row.yield_strength, row.tensile_strength) {
            assert!(gives > 0.0 && gives <= breaks);
        }
    }
}

/// Each further name in the library for assemblies stands for a row that exists, so that none is left out in silence.
#[kani::proof]
#[kani::unwind(70)]
fn every_other_name_has_a_row() {
    for (_, id, _) in usd::ALSO {
        assert!(material(id).is_some());
    }
}
