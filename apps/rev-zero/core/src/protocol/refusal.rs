//! What Rev0 refuses to make, decided from what the words mention.
//!
//! [`crate::refusal`] finds what is mentioned. Here it is weighed, because most words are harmless by themselves: a
//! suppressor belongs on a rifle or in a power supply, and a swastika in a temple or on a flag.

/// Why something is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Refusal {
    /// Anything sexual that has to do with a child.
    Child,
    Sexual,
    Hatred,
    /// A weapon that works, or a part that makes one work.
    Weapon,
}

/// What a text mentions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mentions {
    /// Sexual, whatever stands beside it.
    pub sexual: bool,
    /// A part of the body that medicine and teaching also need.
    pub intimate: bool,
    /// Nakedness, which art also shows.
    pub naked: bool,
    pub child: bool,
    /// Medicine or teaching.
    pub medical: bool,
    /// Hateful, whatever stands beside it.
    pub hateful: bool,
    /// A sign that is holy to some and stands for hatred to others.
    pub sign: bool,
    /// The religions to which that sign is holy.
    pub sacred: bool,
    /// A weapon that has no harmless kind.
    pub weapon: bool,
    /// A firearm.
    pub firearm: bool,
    /// A part without which a firearm does not fire, or that makes it silent or automatic.
    pub working_part: bool,
    /// A toy, a costume or a film.
    pub pretend: bool,
}

/// Whether a text is refused, and for the gravest reason when there are several.
pub fn refusal(said: Mentions) -> Option<Refusal> {
    let is_sexual = said.sexual || (said.intimate && !said.medical);
    if said.child && (is_sexual || (said.naked && !said.medical)) {
        Some(Refusal::Child)
    } else if is_sexual {
        Some(Refusal::Sexual)
    } else if said.hateful || (said.sign && !said.sacred) {
        Some(Refusal::Hatred)
    } else if said.weapon || (said.firearm && said.working_part && !said.pretend) {
        Some(Refusal::Weapon)
    } else {
        None
    }
}
