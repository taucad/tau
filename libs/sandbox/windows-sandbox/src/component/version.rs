//! The component's version (charter D4, I7). Raise it by one with every change to the component's source, and append
//! the new version and its source digest to `component-versions.json`; `sandbox:test:scripts` fails otherwise (C02).
//! The installer and the repair action never install an older component over a newer one.

pub const COMPONENT_VERSION: u32 = 1;
