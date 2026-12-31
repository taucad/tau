//! The parts of circuits that come with the app: a breadboard, a Pico WH, a servo, a jumper, a USB port and a supply of 5 V.
//! Every project has them in its folder `electronics`, as it has the materials, unless it has a file of the same name there.
//!
//! Nothing here decides: it hands out the files of `content/electronics`, and `protocol/library.rs` says how a number stands.

use super::model::SourceOfNumber;
use crate::protocol::library::{Basis, basis};

/// A file of the library by its path in a project.
pub(crate) fn file(path: &str) -> Option<&'static [u8]> {
    macro_rules! files {
        ($($name:literal),*) => {
            match path {
                $(concat!("electronics/", $name) => Some(include_bytes!(concat!("../../../content/electronics/", $name))),)*
                _ => None,
            }
        };
    }
    files!(
        "breadboard-830.scad", "breadboard-830.usda", "jumper.usda", "pico-wh.scad", "pico-wh.usda", "sg90-body.scad", "sg90-horn.scad",
        "sg90.usda", "supply-5v.scad", "supply-5v.usda", "usb-host.scad", "usb-host.usda"
    )
}

impl SourceOfNumber {
    /// How far the number can be relied on.
    pub fn basis(&self) -> Basis {
        basis(!self.source.trim().is_empty(), self.is_assumed)
    }
}
