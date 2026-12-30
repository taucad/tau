use crate::around::{self, Around};
use crate::edge;
use crate::near::{Exact, FAR, Look, P, SHARES, Shown, Stray, TURN, WIDE, mul, sub};
use crate::protocol::*;

fn any_met() -> FaceMet {
    match kani::any::<u8>() % 3 {
        0 => FaceMet::Within(kani::any()),
        1 => FaceMet::FreeForm,
        _ => FaceMet::Open,
    }
}

/// Everything that can have been met: some triangles that are near, and perhaps one of either other kind.
fn any_faces() -> FacesMet {
    let start = FacesMet::default().meet(FaceMet::Within(kani::any()));
    let start = if kani::any() { start.meet(FaceMet::FreeForm) } else { start };
    if kani::any() { start.meet(FaceMet::Open) } else { start }
}

/// Whether an answer is true of a triangle.
fn is_so(answer: FaceStray, met: FaceMet) -> bool {
    match (answer, met) {
        (FaceStray::Within(most), FaceMet::Within(ticks)) => ticks <= most,
        (FaceStray::Within(_), _) => false,
        _ => true,
    }
}

/// A distance is given only when every triangle is within it: it is so for the triangle just met, and what was so of any other
/// stays so with each that follows and when halves are put together.
#[kani::proof]
fn a_distance_holds_for_every_triangle() {
    let (before, met, other) = (any_faces(), any_met(), any_met());
    let after = before.meet(met);
    assert!(is_so(after.answer(), met));
    if is_so(before.answer(), other) {
        assert!(is_so(after.answer(), other));
        assert!(is_so(before.and(any_faces()).answer(), other));
        assert!(is_so(any_faces().and(before).answer(), other));
    }
}

/// One free-form face or one open triangle is enough, and nothing met later makes up for it.
#[kani::proof]
fn what_is_not_known_stays_so() {
    let met = any_met();
    kani::assume(!matches!(met, FaceMet::Within(_)));
    let after = any_faces().meet(met).meet(any_met()).and(any_faces());
    assert!(!matches!(after.answer(), FaceStray::Within(_)));
}

/// The distance is that of some triangle and not more, in whatever order they come.
#[kani::proof]
fn a_distance_is_no_larger_than_the_largest() {
    let (a, b): (u32, u32) = (kani::any(), kani::any());
    let met = FacesMet::default().meet(FaceMet::Within(a)).meet(FaceMet::Within(b));
    assert!(met.answer() == FaceStray::Within(a.max(b)));
    assert!(met == FacesMet::default().meet(FaceMet::Within(b)).meet(FaceMet::Within(a)));
    assert!(FacesMet::default().answer() == FaceStray::Within(0));
}

fn any_corners() -> [P; 3] {
    kani::any()
}

/// Any face, with numbers as large as they may come.
fn any_exact() -> Exact {
    let (c, n, r) = (kani::any(), kani::any(), kani::any());
    match kani::any::<u8>() % 5 {
        0 => Exact::Plane { c, n },
        1 => Exact::Cylinder { c, n, r },
        2 => Exact::Cone { c, n, r, t: kani::any(), w: kani::any() },
        3 => Exact::Ball { c, r },
        _ => Exact::Torus { c, n, ring: r, tube: kani::any() },
    }
}

fn is_large(face: Exact, most: i128) -> bool {
    let long = |way: P| way.iter().any(|side| !(-TURN..=TURN).contains(side));
    let wide = |size: i128| !(-most..=most).contains(&size);
    match face {
        Exact::Plane { n, .. } => long(n),
        Exact::Cylinder { n, r, .. } => long(n) || wide(r),
        Exact::Cone { n, r, t, w, .. } => long(n) || wide(r) || long([t, w, 0]),
        Exact::Ball { r, .. } => wide(r),
        Exact::Torus { n, ring, tube, .. } => long(n) || wide(ring) || wide(tube),
    }
}

fn wide(sizes: [i128; 3]) -> bool {
    sizes.iter().any(|size| !(-WIDE..=WIDE).contains(size))
}

fn turn(number: i64, most: i64) -> bool {
    !(-most..=most).contains(&number)
}

/// Whatever numbers arrive, those that are too large are refused before anything is worked out with them, so nothing is cut off.
/// That what is left fits is `Geo.near_fits` and `Geo.far_fits`.
#[kani::proof]
fn what_is_too_large_is_refused() {
    let (face, corners, e) = (any_exact(), any_corners(), kani::any());
    let look = Look { g: kani::any(), w: kani::any(), lo: kani::any(), hi: kani::any() };
    let shown = Shown { look, k: kani::any(), l: kani::any(), turn: kani::any(), wide: kani::any() };
    let is_shown_large = wide(look.lo) || wide(look.hi) || look.g.iter().chain(&shown.turn).any(|side| turn(*side, TURN))
        || [look.w, shown.k, shown.l, shown.wide].iter().any(|long| turn(*long, 2 * TURN));
    kani::cover!(face.ways(e, &shown, corners).is_some());
    if is_large(face, WIDE) || is_shown_large || e > FAR {
        assert!(face.ways(e, &shown, corners).is_none());
    }
}

/// The same for what shows a place to be too far.
#[kani::proof]
fn what_is_too_large_for_a_place_is_refused() {
    let (face, corners, e) = (any_exact(), any_corners(), kani::any());
    let spot = Stray { shares: kani::any(), k: kani::any(), l: kani::any(), lo: kani::any(), hi: kani::any(), gap: kani::any() };
    kani::cover!(face.placed(e, &spot, corners).is_some());
    if is_large(face, WIDE / i128::from(SHARES)) || wide([spot.lo, spot.hi, spot.gap]) || turn(spot.k, 2 * TURN) || turn(spot.l, 2 * TURN) || e > FAR {
        assert!(face.placed(e, &spot, corners).is_none());
    }
}

/// A way that is not refused is short enough to be multiplied with any direction.
#[kani::proof]
fn a_way_that_is_not_refused_fits() {
    let (a, c, n): (P, P, P) = (kani::any(), kani::any(), kani::any());
    kani::assume(n.iter().all(|side| (-TURN..=TURN).contains(side)));
    if let Some(way) = sub(a, c) {
        assert!((0..3).all(|axis| i128::from(way[axis]) == i128::from(a[axis]) - i128::from(c[axis])));
        assert!(mul(n, way).abs() <= 3 << 60);
    }
}

/// The same for a place that is given in shares.
#[kani::proof]
fn a_place_that_is_not_refused_fits() {
    let spot = Stray { shares: kani::any(), ..Stray::default() };
    if let Some(place) = spot.place(any_corners(), kani::any()) {
        assert!(place.iter().all(|side| (-FAR..=FAR).contains(side)));
    }
}

/// A side of a triangle counts as inside its face only when just one other triangle meets it, the other way round. Otherwise it is as
/// far off as its edge, and if it has none, or more meet there, nothing is known.
#[kani::proof]
fn a_side_is_shared_or_follows_an_edge() {
    let (this, back) = (kani::any(), kani::any());
    let edge = if kani::any() { Some(any_met()) } else { None };
    let met = FaceMet::of_side(this, back, edge);
    if this == 1 && back == 1 {
        assert!(met == FaceMet::Within(0));
    } else if this == 1 && back == 0 {
        assert!(met == edge.unwrap_or(FaceMet::Open));
    } else {
        assert!(met == FaceMet::Open);
    }
}

/// A distance on a round face is given only when two of them are no more than its radius, and it is never changed.
#[kani::proof]
fn a_distance_is_small_beside_the_radius() {
    let (answer, tight) = (any_faces().answer(), if kani::any() { Some(kani::any::<u32>()) } else { None });
    let kept = answer.where_round(tight);
    match (kept, tight) {
        (FaceStray::Within(most), Some(tight)) => assert!(2 * u64::from(most) <= u64::from(tight) && kept == answer),
        (_, None) => assert!(kept == answer),
        (FaceStray::FreeForm, _) => assert!(answer == FaceStray::FreeForm),
        (FaceStray::Open, Some(tight)) => {
            assert!(!matches!(answer, FaceStray::Within(most) if 2 * u64::from(most) <= u64::from(tight)));
        }
    }
}

/// An edge with a number that is too large is refused, and so is one that is matched beyond the side or comes back on its way.
/// That the rest fits is `Geo.side_fits`.
#[kani::proof]
#[kani::unwind(5)]
fn a_large_edge_is_refused() {
    let (e, a, b): (i64, P, P) = (kani::any(), kani::any(), kani::any());
    let pins: [edge::Pin; 2] = kani::any();
    let large = |point: P| point.iter().any(|side| turn(*side, FAR));
    let is_large = large(a) || large(b) || pins.iter().any(|pin| large(pin.0)) || !(0..=FAR).contains(&e);
    if is_large || pins[0].1 != 0 || pins[1].1 != edge::PARTS {
        assert!(!edge::is_near(e, a, b, &pins));
    }
    assert!(!edge::is_near(e, a, b, &[]));
}

/// What says how much space is near a triangle is refused when a number in it is too large. That the rest fits is `Geo.round_sides` and
/// `Geo.round_fits`.
#[kani::proof]
#[kani::unwind(11)]
fn a_large_triangle_has_no_space_near_it() {
    let (e, most, corners): (i64, i128, [P; 3]) = (kani::any(), kani::any(), any_corners());
    let shown = Around { low: kani::any(), high: kani::any(), sides: kani::any() };
    let is_large = corners.as_flattened().iter().any(|side| turn(*side, 1 << 31))
        || shown.sides.iter().any(|side| !(0..=1 << 30).contains(side))
        || !(0..=1 << 20).contains(&e)
        || [shown.low, shown.high].iter().any(|wide| !(0..=1 << 61).contains(wide))
        || !(0..=1 << 126).contains(&most);
    kani::assume(is_large);
    assert!(!around::is_enough(e, most, &shown, corners));
}
