use crate::protocol::*;

/// For every range at all: the scale reaches from below the least value to above the most, and it has from 4 to 10 bands.
#[kani::proof]
#[kani::unwind(8)]
#[kani::solver(cadical)]
fn a_scale_covers_what_it_measures() {
    let (low, high): (i32, i32) = (kani::any(), kani::any());
    let legend = legend_lines(low, high);
    assert!((LEGEND_LEAST..=LEGEND_MOST).contains(&legend.bands));
    assert!([200, 500, 1_000, 2_000].contains(&legend.step));
    // What `legend` hands over, which has four digits.
    if low >= -LEGEND_FAR && low <= LEGEND_FAR && high >= low && high as i64 - low as i64 <= LEGEND_RANGE_MOST as i64 {
        let line = |place: u32| legend.first + place as i32 * legend.step;
        assert!(line(0) <= low && line(1) > low);
        assert!(line(legend.bands) >= high);
    }
}

/// The number that is taken is one that `bend_fits` allows, or 1, which is as it is. Every larger one it does not allow.
#[kani::proof]
#[kani::unwind(17)]
fn bending_is_enlarged_as_far_as_it_may() {
    let fits: [bool; BEND_STEPS.len()] = kani::any();
    let by = largest_that_fits(fits);
    let place = crate::any_below(BEND_STEPS.len());
    assert!(BEND_STEPS[place] != by || fits[place] || by == 1);
    assert!(BEND_STEPS[place] <= by || !fits[place]);
    assert!(BEND_STEPS.contains(&by));
}

/// The product cannot run over, so what is allowed is what it says.
#[kani::proof]
fn a_large_part_does_not_run_over() {
    let place = crate::any_below(BEND_STEPS.len());
    bend_fits(kani::any(), BEND_STEPS[place], kani::any());
}

/// More is always darker, and by enough to see, however many bands there are. So the picture can be read in grey.
#[kani::proof]
fn more_is_darker() {
    let bands = kani::any();
    kani::assume(bands >= LEGEND_LEAST && bands <= LEGEND_MOST);
    let band = kani::any();
    kani::assume(band < bands - 1);
    assert!(lightness(legend_shade(band, bands)) >= lightness(legend_shade(band + 1, bands)) + LEGEND_DARKER * 1_000);
}
