//! What a size does to how far a part gives way, from one answer and from how its surface moves with the size. No second
//! solve: material that is added where the part is worked hard helps much, and elsewhere little.
//!
//! It is the rate at one place of the slider. It says nothing of what happens far away from it.

use crate::{Mesh, Refusal, Solved, Values, cube, size_rules::between};

/// How the surface moves with a size, for a little less of it and for a little more. A size often stands just where the
/// shape changes its kind, so one side can have a rate when the other has none.
#[derive(Debug, Clone, PartialEq)]
pub struct Moves {
    /// The reason stands where there is no rate.
    pub below: Result<Speeds, String>,
    pub above: Result<Speeds, String>,
}

/// How fast the surface goes outwards when a size grows by 1.
#[derive(Debug, Clone, PartialEq)]
pub struct Speeds {
    /// For each triangle at its three corners, in millimetres for one unit of the size.
    pub speed: Vec<[f64; 3]>,
    /// From which to which size this holds.
    pub holds: (f64, f64),
}

/// How much more work the loads do for each unit of a size: with one load, how much further it moves, times that load.
/// Less than 0 when the part gets stiffer. The loads stay as they are.
///
/// Where the part is held or loaded its surface has to stay, along its own direction. The cubes have to be fine:
/// on cubes of 1 mm a rib of 4.4 mm was 5% off, and on 0.75 mm 2%.
pub fn work_rate(solved: &Solved, speeds: &Speeds) -> Result<f64, Refusal> {
    let Solved { part, bits, stress, .. } = solved;
    let speeds = &speeds.speed;
    let Values::Solid(stiffness) = &part.material else { return Err(Refusal::Unusable("a material")) };
    if speeds.len() != part.mesh.triangles.len() || !speeds.iter().flatten().all(|v| v.is_finite()) {
        return Err(Refusal::Unusable("how the surface moves"));
    }
    if part.body != Default::default() {
        return Err(Refusal::Unusable("a load on the inside"));
    }
    let moves = |t: usize| speeds[t].iter().any(|v| *v != 0.0);
    if (0..speeds.len()).any(|t| moves(t) && part.touch[t] != Default::default()) {
        return Err(Refusal::Unusable("a surface that moves where it is held or loaded"));
    }
    let gives = inverse(stiffness).ok_or(Refusal::Unusable("a material"))?;
    let (mut sum, mut seen, mut all) = (0.0, 0.0, 0.0);
    for (bit, stress) in bits.iter().zip(stress) {
        let triangle = bit.triangle as usize;
        let speed = at(&part.mesh, triangle, &speeds[triangle], bit.at);
        if speed == 0.0 {
            continue;
        }
        all += bit.area * speed.abs();
        // Where too little of the part is around to tell, what is known of the rest stands for it.
        let Some(stress) = stress else { continue };
        seen += bit.area * speed.abs();
        sum -= bit.area * speed * cube::dot(&cube::times(&gives, stress), stress);
    }
    if all > 0.0 && seen < 0.9 * all {
        return Err(Refusal::Unusable("a part this thin on this grid"));
    }
    Ok(if all > 0.0 { 1e-3 * sum * all / seen } else { 0.0 })
}

/// A size that was solved for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tried {
    pub size: f64,
    pub value: f64,
    /// Of the value, for each unit of the size.
    pub rate: f64,
}

/// The size to try next so that a value comes down to `limit`, between the ends of a slider. The last of
/// `tried` counts, and the others say where not to look.
///
/// It takes the value to follow a power of the size, as bending does. The result still has to be solved for: only that
/// says whether it does.
pub fn next_size(tried: &[Tried], limit: f64, ends: [f64; 2]) -> Option<f64> {
    let last = tried.last()?;
    if !(last.size > 0.0 && last.value > 0.0 && limit > 0.0 && last.rate != 0.0 && ends[0] < ends[1]) {
        return None;
    }
    let grows = last.rate > 0.0;
    let [mut low, mut high] = ends;
    for t in tried {
        // Too much of the value: it lies above when the value falls with the size.
        if (t.value > limit) == grows { high = high.min(t.size) } else { low = low.max(t.size) }
    }
    let power = last.rate * last.size / last.value;
    let guess = last.size * (limit / last.value).powf(1.0 / power);
    Some(if guess == last.size { guess } else { between(guess, low, high) })
}

/// The speed at a place on a triangle, from those of its corners.
fn at(mesh: &Mesh, triangle: usize, speeds: &[f64; 3], place: [f64; 3]) -> f64 {
    if speeds[0] == speeds[1] && speeds[1] == speeds[2] {
        return speeds[0];
    }
    let [a, b, c] = mesh.triangles[triangle].map(|i| mesh.points[i as usize]);
    let to = |p: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| p[x] - a[x]) };
    let (u, v, w) = (to(b), to(c), to(place));
    let (uu, uv, vv, wu, wv) = (cube::dot(&u, &u), cube::dot(&u, &v), cube::dot(&v, &v), cube::dot(&w, &u), cube::dot(&w, &v));
    let all = uu * vv - uv * uv;
    if all <= 0.0 {
        return speeds.iter().sum::<f64>() / 3.0;
    }
    // A bit may stand for several triangles, and its middle lie a little beside this one.
    let s = ((wu * vv - wv * uv) / all).clamp(0.0, 1.0);
    let t = ((wv * uu - wu * uv) / all).clamp(0.0, 1.0 - s);
    speeds[0] + s * (speeds[1] - speeds[0]) + t * (speeds[2] - speeds[0])
}

/// Strain from stress (Gauss and Jordan). A material that takes work to bend needs no change of rows.
fn inverse(m: &[[f64; 6]; 6]) -> Option<[[f64; 6]; 6]> {
    let mut left = *m;
    let mut right: [[f64; 6]; 6] = std::array::from_fn(|i| std::array::from_fn(|j| f64::from(u8::from(i == j))));
    for i in 0..6 {
        let by = left[i][i];
        if by <= 0.0 || by.is_nan() {
            return None;
        }
        left[i] = left[i].map(|v| v / by);
        right[i] = right[i].map(|v| v / by);
        for j in (0..6).filter(|j| *j != i) {
            let by = left[j][i];
            for k in 0..6 {
                left[j][k] -= by * left[i][k];
                right[j][k] -= by * right[i][k];
            }
        }
    }
    Some(right)
}
