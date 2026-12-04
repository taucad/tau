//! Windows-only helpers both executables use. The launcher's own Win32 code is in `src/launcher/win`, the
//! component's in `src/component/win`.

pub mod container;
pub mod dpapi;
pub mod firewall;
pub mod job;
pub mod lowbox;
pub mod pipe;
pub mod profile;
pub mod record;
pub mod sid;
pub mod util;
pub mod volume;
pub mod wfp;
