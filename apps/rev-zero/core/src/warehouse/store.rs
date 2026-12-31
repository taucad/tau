//! Carries out what a project adds, updates and removes: the copies in `parts/`, and `parts/lock.json`.
//!
//! Nothing here decides: what may change is in `protocol/part_add.rs`, what two devices make of it in
//! `protocol/part_meet.rs`, and who may write in `parts/` in `protocol/part_guard.rs`. Empty until parts can be added.
