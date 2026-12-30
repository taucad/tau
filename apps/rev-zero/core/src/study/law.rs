//! What a material does, when a study says it for itself: a matrix that turns a slope into what flows, or a strain into a
//! stress.
//!
//! The matrix goes to the engine as it is. So a matrix that gave energy from nothing would give an answer that means
//! nothing, or none at all. It is looked at with exact fractions, in the way that `specs/study-law/OwnLaw.lean` proves right:
//! take out one row and column after the other, and refuse it when a corner is not above 0.

use dashu_ratio::RBig;

use super::{Study, StudyKind, kind_row};

/// Rows of a law for this kind: the directions of a slope, the numbers of a strain, or 0 for a kind that takes none.
pub(super) const fn law_size(kind: StudyKind) -> usize {
    match kind {
        StudyKind::Heat | StudyKind::Seepage | StudyKind::Charge | StudyKind::Current | StudyKind::Equation => 3,
        StudyKind::Strength => 6,
        _ => 0,
    }
}

/// A material's law has to be this far from giving nothing, as a share of its own diagonal. The engine works with
/// rounded numbers and cannot tell less from nothing.
const LEAST: f64 = 1e-6;

/// What is wrong with a law, if anything is.
pub(super) fn checked_law(kind: StudyKind, law: &[f64]) -> Result<(), String> {
    let (size, word) = (law_size(kind), kind_row(kind).word);
    if law.is_empty() {
        return if kind == StudyKind::Equation { Err("A study of equation needs “law”, 3 rows of 3 numbers.".into()) } else { Ok(()) };
    }
    if size == 0 {
        return Err(format!("A study of {word} takes no “law”."));
    }
    if law.len() != size * size {
        return Err(format!("“law” has to be {size} rows of {size} numbers for a study of {word}."));
    }
    let mut left = Vec::with_capacity(law.len());
    for value in law {
        left.push(RBig::try_from(*value).map_err(|_| "“law” has to have numbers only.".to_owned())?);
    }
    for i in 0..size {
        for j in 0..i {
            // What pulls one way has to pull as much the other way, or going round in a circle gives energy.
            if law[i * size + j] != law[j * size + i] {
                return Err(format!("“law” has to be its own mirror image: row {} and column {} differ.", i + 1, j + 1));
            }
        }
    }
    if costs(size, left) {
        Ok(())
    } else {
        Err("“law” gives energy from nothing, or costs none, for some direction. Every direction has to cost some.".into())
    }
}

/// Whether a matrix that is its own mirror image costs some in every direction.
fn costs(size: usize, mut left: Vec<RBig>) -> bool {
    let Ok(least) = RBig::try_from(LEAST) else { return false };
    let whole: Vec<RBig> = (0..size).map(|i| left[i * size + i].clone()).collect();
    for last in (0..size).rev() {
        let corner = left[last * size + last].clone();
        // `least` makes it a little stricter than the proof needs. What is above that share of the diagonal is above 0.
        if whole[last] <= RBig::ZERO || corner <= &whole[last] * &least {
            return false;
        }
        for i in 0..last {
            for j in 0..last {
                let taken = &left[i * size + last] * &left[last * size + j] / &corner;
                left[i * size + j] -= taken;
            }
        }
    }
    true
}

/// A number that a slope costs at least, in whichever direction, times its square: a material that conducts like this alike in
/// all directions conducts nowhere better than `law`. At least 0.7 of the largest such number. `None` for a law that is not its
/// own mirror image or costs nothing in some direction.
pub(crate) fn conducts_at_least(law: &[[f64; 3]; 3]) -> Option<f64> {
    if (0..3).any(|i| (0..i).any(|j| law[i][j] != law[j][i])) {
        return None;
    }
    let exact: Vec<RBig> = law.iter().flatten().map(|v| RBig::try_from(*v).ok()).collect::<Option<_>>()?;
    let holds = |least: &f64| {
        let Ok(less) = RBig::try_from(*least) else { return false };
        *least > 0.0 && costs(3, exact.iter().enumerate().map(|(at, v)| if at % 4 == 0 { v - &less } else { v.clone() }).collect())
    };
    // No direction costs less than the least on the diagonal does, and that one is tried a little below, too.
    let most = law[0][0].min(law[1][1]).min(law[2][2]);
    std::iter::successors(Some(most * 0.999), |least| Some(least * 0.7)).take(40).find(holds)
}

/// A slope's law of the study's own, for the engine. `None` when the table says it.
pub fn study_flux_law(study: &Study) -> Option<[[f64; 3]; 3]> {
    rows(study)
}

/// A strain's law of the study's own, in MPa. `None` when the table says it.
pub fn study_solid_law(study: &Study) -> Option<[[f64; 6]; 6]> {
    rows(study)
}

fn rows<const N: usize>(study: &Study) -> Option<[[f64; N]; N]> {
    let (rows, rest) = study.law.as_chunks::<N>();
    (rest.is_empty()).then_some(())?;
    rows.try_into().ok()
}
