use crate::protocol::*;

fn any_glide() -> Glide {
    let glide = Glide { elapsed: kani::any(), length: kani::any() };
    kani::assume((GLIDE_SHORTEST..=GLIDE_LONGEST).contains(&glide.length) && glide.elapsed < glide.length);
    glide
}

/// A glide is never longer than its limit, whatever came before, and every tick brings it nearer to its end.
#[kani::proof]
fn glides_end() {
    let start = glide_start(kani::any());
    assert!(start.elapsed == 0 && (GLIDE_SHORTEST..=GLIDE_LONGEST).contains(&start.length));
    let (glide, by) = (any_glide(), kani::any());
    match glide_tick(glide, by) {
        Some(next) => assert!(next.length == glide.length && next.elapsed - glide.elapsed == by && next.elapsed < next.length),
        None => assert!(glide.elapsed.saturating_add(by) >= glide.length),
    }
}

/// It starts where the picture was and at the speed it had, so a build that arrives makes no jump and no jerk.
#[kani::proof]
fn glides_start_where_the_picture_was() {
    let shares = glide_shares(glide_start(kani::any()));
    assert!(shares.offset == 1.0 && shares.speed == 0.0);
    assert!(shares.offset_change == 0.0 && shares.speed_change == 1.0);
}

/// It ends exactly on the build, at rest.
#[kani::proof]
fn glides_end_on_the_build() {
    let length = any_glide().length;
    let shares = glide_shares(Glide { elapsed: length, length });
    assert!(shares.offset == 0.0 && shares.speed == 0.0);
    assert!(shares.offset_change == 0.0 && shares.speed_change == 0.0);
}

/// From rest a point goes straight from its old place to its new one: never back, never beyond either.
#[kani::proof]
fn glides_never_turn_back() {
    let (offset, speed, change, _) = glide_parts(any_glide());
    let whole = 1u64 << 36;
    assert!(offset <= whole && change <= 0);
    // The most that an earlier speed can carry it is four parts in 27 of what that speed would cover.
    assert!(speed * 27 <= whole * 4);
}

/// Working out a glide never holds a build back for more than an eighth of its own time, or a moment for a quick one.
#[kani::proof]
fn glides_wait_little() {
    let (build, more): (u32, u32) = (kani::any(), kani::any());
    let patience = glide_patience(build);
    assert!((GLIDE_PATIENCE..=GLIDE_PATIENCE_MOST).contains(&patience));
    assert!(patience == GLIDE_PATIENCE || patience <= build / 8);
    assert!(build > more || patience <= glide_patience(more));
}
