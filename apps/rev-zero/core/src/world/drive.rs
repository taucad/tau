//! What drives a joint, and what of it MuJoCo can take.

/// A spring, a damper or a motor. What it pushes with is `stiffness · (target − position) + damping · (speed − its speed)`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Drive {
    /// N/m, or N·m to a radian.
    pub stiffness: f64,
    /// N·s/m, or N·m·s to a radian.
    pub damping: f64,
    /// Metres, or radians.
    pub target: f64,
    /// m/s, or radians a second.
    pub speed: f64,
    /// The most it can push with. `None` has no limit.
    pub most: Option<f64>,
    /// How far from its target it goes before it stays bent.
    pub yields: Option<f64>,
}

/// A drive in one of the two forms that MuJoCo has for it. Each has all the numbers that it can carry, and what writes it
/// takes every one of them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Form {
    /// The joint's own spring. Only this one can stay bent, and nothing limits it.
    Spring { stiffness: f64, damping: f64, target: f64, yields: Option<f64> },
    /// A motor that is told where to be. It has a greatest force and a speed, and never stays bent.
    Motor { stiffness: f64, damping: f64, target: f64, speed: f64, most: Option<f64> },
}

/// What neither form can carry beside a yield. One of the two is always there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Beside {
    pub most: Option<f64>,
    pub speed: Option<f64>,
}

impl Drive {
    /// The form that has every number of this drive, or what it is that no form has.
    pub fn form(self) -> Result<Form, Beside> {
        let Self { stiffness, damping, target, speed, most, yields } = self;
        let moves = speed != 0.0;
        if yields.is_some() && (most.is_some() || moves) {
            return Err(Beside { most, speed: moves.then_some(speed) });
        }
        Ok(if most.is_some() || moves {
            Form::Motor { stiffness, damping, target, speed, most }
        } else {
            Form::Spring { stiffness, damping, target, yields }
        })
    }
}
