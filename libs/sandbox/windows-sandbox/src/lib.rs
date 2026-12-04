//! What the launcher (`tau-sandbox-launcher.exe`) and the component (`tau-sandbox-component.exe`) share: the launcher
//! protocol and its frames and spec ([`protocol`], [`frame`], [`spec`]), the install record, path checks, and the
//! Win32 helpers both executables call. See README.md for the model, the subcommands, the install record and the
//! framed launch protocol.
//!
//! Everything here is compiled into the component, so a change here is a change to the component (C02:
//! `component-versions.json`). The launcher's own code (the ACL journal, `launch`, `restore`) lives in
//! `src/launcher`, the component's own (`runner`, `setup`, `revoke`, `plan`) in `src/component`.
//!
//! The protocol, spec validation, record format and path checks are portable and unit-tested on any host; everything
//! that touches Win32 lives in `win/` and builds only for Windows.

// The portable modules exist for the Windows subcommands; on other hosts only their tests use them.
#![cfg_attr(not(windows), allow(dead_code))]
// The Win32 helpers take `HANDLE`s, which are opaque kernel handles Rust never dereferences; the lint reads them as raw
// pointers now that the helpers are a library's public functions.
#![allow(clippy::not_unsafe_ptr_arg_deref)]

pub mod appcontainer;
pub mod cli;
pub mod cmdline;
pub mod frame;
pub mod install;
pub mod paths;
pub mod protocol;
pub mod spec;
#[cfg(windows)]
pub mod win;
