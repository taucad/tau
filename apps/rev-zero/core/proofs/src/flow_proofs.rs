use crate::any_below;
use crate::flow::exchange::{Number, Sums, arrives, leaves};
use crate::flow::plan::{self, Ask, Choice, Kind, Next, Refused, Warm};
use crate::flow::rules::{Side, Source, WAYS, mirrored, opposite, source};

/// Every way has one opposite and one image in each mirror, and both lead back.
#[kani::proof]
#[kani::unwind(20)]
fn opposites_and_images_lead_back() {
    let (way, axis) = (any_below(19), any_below(3));
    let (back, image) = (opposite(way), mirrored(way, axis));
    assert!(opposite(back) == way && mirrored(image, axis) == way);
    for a in 0..3 {
        assert!(WAYS[back][a] == -WAYS[way][a]);
        assert!(WAYS[image][a] == if a == axis { -WAYS[way][a] } else { WAYS[way][a] });
    }
}

fn any_side() -> Side {
    match any_below(5) {
        0 => Side::Around,
        1 => Side::Mirror,
        2 => Side::Wall,
        3 => Side::In,
        _ => Side::Out,
    }
}

/// What a cube sends off arrives exactly once. Following a way back out of a cube leads into the box or to a wall, and
/// from there the opposite way leads back to where it began. So no air is lost or doubled between cubes, whatever the
/// size of the box, up to 65,535 cubes along each edge, and whatever stands at its six sides.
#[kani::proof]
#[kani::unwind(20)]
fn what_leaves_arrives_once() {
    let size: [u16; 3] = kani::any();
    let size = size.map(usize::from);
    let at: [usize; 3] = kani::any();
    kani::assume((0..3).all(|a| at[a] < size[a]));
    let sides = [[any_side(), any_side()], [any_side(), any_side()], [any_side(), any_side()]];
    let way = any_below(19);
    if let Source::Cube(from, left) = source(size, sides, at, way) {
        assert!((0..3).all(|a| from[a] < size[a]));
        match source(size, sides, from, opposite(left)) {
            Source::Cube(back, turned) => assert!((0..3).all(|a| back[a] == at[a]) && turned == opposite(way)),
            Source::Wall(..) => assert!(false),
        }
    }
}

/// A whole number that may be divided only where nothing is left over.
#[derive(Clone, Copy, PartialEq)]
struct Whole(i32);

impl std::ops::Add for Whole {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self(self.0 + other.0)
    }
}

impl std::ops::Sub for Whole {
    type Output = Self;
    fn sub(self, other: Self) -> Self {
        Self(self.0 - other.0)
    }
}

impl Number for Whole {
    fn times(self, over: i32, under: i32) -> Self {
        assert!(self.0 % under == 0);
        Self(self.0 / under * over)
    }
}

/// What a cube sends on adds up to the mass, the momentum and the stress it was to have, whatever flux it carries. So a
/// collision makes and loses none of them. The solver runs this same code on rounded numbers, and the proof on whole ones.
///
/// A `Number` can only be added, taken away and scaled by a fixed share, so whatever comes out is a sum of what each number
/// that went in gives by itself. It is therefore enough to send in one number at a time, each of the nineteen. 72 is the
/// smallest that every share divides, and `times` checks that it does.
#[kani::proof]
#[kani::unwind(20)]
fn a_collision_loses_nothing() {
    let one = any_below(19);
    let given = |number: usize| Whole(if number == one { 72 } else { 0 });
    let sums = Sums {
        mass: given(0),
        momentum: [given(1), given(2), given(3)],
        stress: [given(4), given(5), given(6), given(7), given(8), given(9)],
    };
    let flux = [[given(10), given(11), given(12)], [given(13), given(14), given(15)], [given(16), given(17), given(18)]];
    let back = arrives(&leaves(&sums, &flux));
    match any_below(3) {
        0 => assert!(back.mass == sums.mass),
        1 => {
            let a = any_below(3);
            assert!(back.momentum[a] == sums.momentum[a]);
        }
        _ => {
            let s = any_below(6);
            // Along one axis still air presses too, with a third of its mass.
            let pressing = if s < 3 { sums.mass.0 / 3 } else { 0 };
            assert!(back.stress[s].0 == sums.stress[s].0 + pressing);
        }
    }
}

/// A grid is never larger than allowed, a flow near the speed of sound is always refused, an answer is called fine only
/// on a grid that is, and then no grid four cubes coarser would have been.
#[kani::proof]
#[kani::unwind(63)]
fn a_choice_keeps_its_promises() {
    let ask = Ask { reynolds: kani::any(), mach: kani::any(), block: kani::any() };
    match plan::choose(ask) {
        Ok(Choice { across, kind }) => {
            assert!(ask.mach <= plan::SQUEEZED);
            assert!(across >= plan::FEWEST && across <= plan::MOST);
            assert!(plan::fits(across, ask.block));
            if kind == Kind::Fine {
                assert!(plan::fine(ask.reynolds, across));
                assert!(!plan::fine(ask.reynolds, across - 4));
            }
        }
        Err(Refused::Squeezed) => assert!(ask.mach > plan::SQUEEZED),
        Err(Refused::TooLarge) => assert!(!plan::fits(plan::FEWEST, ask.block)),
    }
}

/// Half a box is worked out only for a part that is its own mirror image, in a stream too slow for whirls to leave by
/// turns, and only where the middle lies between two cubes.
#[kani::proof]
fn half_a_box_only_where_it_will_do() {
    let (reynolds, mirrored, cubes): (u32, bool, u32) = (kani::any(), kani::any(), kani::any());
    if plan::halved(reynolds, mirrored, cubes) {
        assert!(mirrored && reynolds < 47 && cubes / 2 * 2 == cubes);
    }
}

/// The range always holds what was worked out, and one that was a guess is never narrower than one that was not.
#[kani::proof]
fn a_range_holds_its_answer() {
    let sharp: bool = kani::any();
    let ([a, b], [c, d]) = (plan::range(Kind::Fine, sharp), plan::range(Kind::Fast, sharp));
    assert!(a < 100 && b > 100 && c <= a && d >= b);
}

/// Something that is no number never counts as settled, nothing settles before its time or while it changes more than
/// allowed, and every run ends.
#[kani::proof]
fn a_run_ends_and_only_a_still_one_settles() {
    let (change, allowed): (f64, f64) = (kani::any(), kani::any());
    let (stretch, fewest, most): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    match plan::next(change, allowed, stretch, fewest, most) {
        Next::Settled => assert!(change.is_finite() && change.abs() <= allowed && stretch >= fewest),
        Next::More => assert!(change.is_finite() && stretch < most),
        Next::Unsettled => assert!(!change.is_finite() || stretch >= most),
    }
}

/// A batch never runs past the end of its stretch and is never empty, so every stretch ends.
#[kani::proof]
fn a_batch_stays_in_its_stretch() {
    let (stretch, done): (u32, u32) = (kani::any(), kani::any());
    kani::assume(done < stretch);
    let steps = plan::batch(stretch, done);
    assert!(steps >= 1 && steps <= 100 && steps <= stretch - done);
}

/// Whenever a run settles, the last stretch and the one it was compared with were both worked out in single precision, and
/// in fast flow so was every stretch of the mean, which leaves out the first.
#[kani::proof]
fn what_counts_is_exact() {
    let (change, allowed): (f64, f64) = (kani::any(), kani::any());
    let (count, fewest, most): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    kani::assume(count >= 2);
    if plan::next(change, allowed, count, fewest, most) == Next::Settled {
        assert!(plan::exact(Kind::Fine, count - 1, fewest) && plan::exact(Kind::Fine, count - 2, fewest));
    }
    let counted: u32 = kani::any();
    assert!(plan::exact(Kind::Fast, counted, fewest) == (counted >= 1));
}

/// Rising air gets an answer only on a grid that fits, that shows the warm layer and every gap, and that could not be coarser.
#[kani::proof]
#[kani::unwind(63)]
fn a_warm_grid_keeps_its_promises() {
    let ask = Warm { rayleigh: kani::any(), mach: kani::any(), gap: kani::any(), block: kani::any() };
    match plan::warm(ask) {
        Ok(across) => {
            assert!(ask.mach <= plan::SQUEEZED);
            assert!(across >= 16 && across <= plan::MOST);
            assert!(plan::fits(across, ask.block));
            assert!(plan::layered(ask.rayleigh, across));
            assert!(plan::fine_warm(ask, across) && !plan::fine_warm(ask, across - 4));
        }
        Err(Refused::Squeezed) => assert!(ask.mach > plan::SQUEEZED),
        Err(Refused::TooLarge) => assert!(ask.mach <= plan::SQUEEZED),
    }
}
