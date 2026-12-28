use crate::protocol::*;

fn any_work() -> ShadeWork {
    let stage = match kani::any::<u8>() % 5 {
        0 => ShadeStage::Rest,
        1 => ShadeStage::Draw,
        2 => ShadeStage::Fill,
        3 => ShadeStage::Floor,
        _ => ShadeStage::Ready,
    };
    ShadeWork { stage, done: kani::any(), triangles: kani::any::<u32>() as u64, is_late: kani::any() }
}

fn any_shade_event() -> ShadeEvent {
    match kani::any::<u8>() % 3 {
        0 => ShadeEvent::Shape { triangles: kani::any() },
        1 => ShadeEvent::Light,
        _ => ShadeEvent::Picture,
    }
}

/// A stage that is entered has work left, and nothing is late before the grid is begun.
fn shade_holds(work: &ShadeWork) -> bool {
    let total = shade_total(work);
    work.triangles <= u32::MAX as u64
        && if total == 0 { work.done == 0 } else { work.done < total }
        && (!work.is_late || !matches!(work.stage, ShadeStage::Rest | ShadeStage::Draw))
}

#[kani::proof]
fn shade_invariant_is_inductive() {
    assert!(shade_holds(&shade_initial()));
    let work = any_work();
    kani::assume(shade_holds(&work));
    assert!(shade_holds(&shade_step(work, any_shade_event()).next));
}

/// Whatever the model and whatever happens, one picture has at most one share of one kind of work, and only a picture
/// has any.
#[kani::proof]
fn a_picture_has_a_bounded_share_of_the_shade() {
    let work = any_work();
    kani::assume(shade_holds(&work));
    let event = any_shade_event();
    match shade_step(work, event).effect {
        ShadeEffect::None => {}
        effect => {
            assert!(event == ShadeEvent::Picture);
            match effect {
                ShadeEffect::Draw { count, .. } => assert!(count > 0 && count <= SHADE_TRIANGLES),
                ShadeEffect::Fill { from, count } => assert!(count > 0 && count <= SHADE_ROWS_SHARE && from + count <= SHADE_ROWS),
                ShadeEffect::Floor { from, count } => assert!(count > 0 && count <= SHADE_FLOOR_SHARE && from + count <= SHADE_FLOOR),
                _ => {}
            }
        }
    }
}

/// Every share begins where the last one ended, and a stage ends only when all of it is done. So what is shown is whole.
#[kani::proof]
fn the_shade_is_shown_only_when_whole() {
    let work = any_work();
    kani::assume(shade_holds(&work));
    let step = shade_step(work, ShadeEvent::Picture);
    let (from, count) = match step.effect {
        ShadeEffect::Draw { from, count } => (from, count),
        ShadeEffect::Fill { from, count } | ShadeEffect::Floor { from, count } => (from as u64, count as u64),
        ShadeEffect::Show => return assert!(work.stage == ShadeStage::Ready),
        ShadeEffect::None => return assert!(work.stage == ShadeStage::Rest),
    };
    assert!(from == work.done);
    if step.next.stage == work.stage {
        assert!(step.next.done == from + count);
    } else {
        assert!(from + count == shade_total(&work) && step.next.done == 0);
        let after = match work.stage {
            ShadeStage::Draw => ShadeStage::Fill,
            ShadeStage::Fill => ShadeStage::Floor,
            _ => ShadeStage::Ready,
        };
        assert!(step.next.stage == after);
    }
}

/// Pictures until the shade is shown, at most.
fn pictures_left(work: &ShadeWork) -> u64 {
    let shares = |left: u64, share: u64| left.div_ceil(share);
    let fill = shares(SHADE_ROWS as u64, SHADE_ROWS_SHARE as u64);
    let floor = shares(SHADE_FLOOR as u64, SHADE_FLOOR_SHARE as u64);
    let left = shade_total(work) - work.done;
    match work.stage {
        ShadeStage::Rest => 0,
        ShadeStage::Draw => shares(left, SHADE_TRIANGLES) + fill + floor + 1,
        ShadeStage::Fill => shares(left, SHADE_ROWS_SHARE as u64) + floor + 1,
        ShadeStage::Floor => shares(left, SHADE_FLOOR_SHARE as u64) + 1,
        ShadeStage::Ready => 1,
    }
}

/// Each picture brings the shade one picture nearer, and a light that keeps turning never holds it up. After the model
/// is drawn it takes 14 pictures, an eighth of a second at 120 a second.
#[kani::proof]
fn the_shade_always_arrives() {
    let work = any_work();
    kani::assume(shade_holds(&work) && work.stage != ShadeStage::Rest);
    let lit = shade_step(work, ShadeEvent::Light).next;
    assert!(pictures_left(&lit) == pictures_left(&work));
    let step = shade_step(work, ShadeEvent::Picture);
    if work.stage == ShadeStage::Ready {
        assert!(step.effect == ShadeEffect::Show);
    } else {
        assert!(pictures_left(&step.next) == pictures_left(&work) - 1);
    }
    assert!(work.stage == ShadeStage::Draw || pictures_left(&work) <= 14);
}

/// A light that turned after the grid was begun is taken up by another one.
#[kani::proof]
fn no_turn_of_the_light_is_lost() {
    let work = any_work();
    kani::assume(shade_holds(&work));
    let lit = shade_step(work, ShadeEvent::Light).next;
    let is_ahead = lit.stage == ShadeStage::Draw || lit.stage == ShadeStage::Fill && lit.done == 0;
    assert!(is_ahead || lit.is_late);
    if lit.is_late {
        let step = shade_step(lit, ShadeEvent::Picture);
        assert!(if lit.stage == ShadeStage::Ready { step.next.stage == ShadeStage::Fill } else { step.next.is_late });
    }
}

/// Whatever the model's sides, the coarsest grid fits its picture. `shade_grid` answers with one that was found to fit,
/// or with this one.
#[kani::proof]
fn the_coarsest_grid_always_fits() {
    let (x, y, z) = (kani::any(), kani::any(), kani::any());
    let grid = shade_laid(SHADE_COARSEST, x, y, z);
    assert!(shade_fits(&grid));
    assert!(grid.across.min(grid.deep).min(grid.layers) >= SHADE_RIM);
}

/// In a grid that fits, every cell lies inside the picture.
#[kani::proof]
fn a_grid_that_fits_stays_in_its_picture() {
    let (across, deep, layers) = (kani::any::<u32>(), kani::any::<u32>(), kani::any::<u32>());
    kani::assume((SHADE_RIM..=244).contains(&across) && (SHADE_RIM..=244).contains(&deep) && (SHADE_RIM..=244).contains(&layers));
    let grid = ShadeGrid { longest: 0, across, deep, layers, columns: SHADE_COLUMNS / across };
    kani::assume(shade_fits(&grid));
    let layer = kani::any::<u32>();
    kani::assume(layer < layers);
    assert!((layer % grid.columns + 1) * across <= SHADE_COLUMNS);
    assert!((layer / grid.columns + 1) * deep <= SHADE_ROWS);
}
