//! Which others an agent is told of, and as what.

/// What an agent is to those beside it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Duty {
    /// It hands the work out.
    Leads,
    /// It does the work.
    Works,
    /// It only finds things out.
    Helps,
}

/// `leads`: it hands the changes on. `changes`: it may change the model.
pub fn duty(leads: bool, changes: bool) -> Duty {
    match (leads, changes) {
        (true, _) => Duty::Leads,
        (false, true) => Duty::Works,
        (false, false) => Duty::Helps,
    }
}

/// The roles that an agent of this one is told of, one bit each: the coordinator, itself, and all that they can start,
/// directly or through others. `starts` has the roles that each role can start.
pub fn told_of(starts: &[u8], role: u8) -> u8 {
    let mut told = 1 | 1_u8.checked_shl(u32::from(role)).unwrap_or(0);
    // Each round adds a role or changes nothing, so there is nothing left to add after as many rounds as there are roles.
    for _ in 0..starts.len() {
        for (place, started) in starts.iter().enumerate().take(8) {
            if told >> place & 1 == 1 {
                told |= started;
            }
        }
    }
    told
}
