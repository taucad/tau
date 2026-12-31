use crate::drive::*;

fn any_drive() -> Drive {
    Drive {
        stiffness: kani::any(),
        damping: kani::any(),
        target: kani::any(),
        speed: kani::any(),
        most: kani::any(),
        yields: kani::any(),
    }
}

/// The drive that a form is. A spring has no speed and no limit, and a motor never stays bent.
fn drive(form: Form) -> Drive {
    match form {
        Form::Spring { stiffness, damping, target, yields } => Drive { stiffness, damping, target, speed: 0.0, most: None, yields },
        Form::Motor { stiffness, damping, target, speed, most } => Drive { stiffness, damping, target, speed, most, yields: None },
    }
}

/// The same number. Both zeros are one, and what is not a number is not changed into one.
fn same(a: f64, b: f64) -> bool {
    a == b || (a.is_nan() && b.is_nan())
}

fn same_if_any(a: Option<f64>, b: Option<f64>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => same(a, b),
        (None, None) => true,
        _ => false,
    }
}

/// Every number of a drive that is written is written, whatever the numbers are.
#[kani::proof]
fn a_drive_is_written_whole() {
    let given = any_drive();
    if let Ok(form) = given.form() {
        let back = drive(form);
        assert!(same(back.stiffness, given.stiffness) && same(back.damping, given.damping) && same(back.target, given.target));
        assert!(same(back.speed, given.speed));
        assert!(same_if_any(back.most, given.most) && same_if_any(back.yields, given.yields));
    }
}

/// A drive is refused only when it stays bent and has something beside that, and the refusal names all of that and nothing
/// else.
#[kani::proof]
fn a_refusal_names_what_is_lost() {
    let given = any_drive();
    let beside = given.form().err();
    assert!(beside.is_some() == (given.yields.is_some() && (given.most.is_some() || given.speed != 0.0)));
    if let Some(Beside { most, speed }) = beside {
        assert!(most.is_some() || speed.is_some());
        assert!(same_if_any(most, given.most));
        assert!(speed.is_some() == (given.speed != 0.0) && speed.is_none_or(|speed| same(speed, given.speed)));
    }
}
