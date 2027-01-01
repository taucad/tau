//! Which files of a project's `parts/` a person and the assistant may write (docs/decisions/warehouse.md, D708).
//!
//! `names_model_file` asks for every name that somebody wants to write under. The scene asks a second time for what an agent
//! brings: a change made by the warehouse leaves whole what it writes, and one made by hand does not.

/// Whether a file at this path may be written by anybody but the warehouse itself. Only the project's own parts in
/// `parts/own/` are open in `parts/`, and all outside it is.
///
/// Capitals make no difference, because on a phone's disk `Parts` and `parts` are one folder. The path is made plain first, as a
/// disk reads it: `a/../parts/x` is in `parts/`. `is_link` says whether the place that the first so many steps of the plain path
/// name is a link, which could lead anywhere, so nothing is written through one. Nothing is written outside the project either.
pub fn part_may_write(path: &[u8], is_link: impl Fn(usize) -> bool) -> bool {
    part_steps_may_write(path.split(|byte| *byte == b'/'), is_link)
}

/// The same for a path in its steps.
pub fn part_steps_may_write<'a>(steps: impl Iterator<Item = &'a [u8]>, is_link: impl Fn(usize) -> bool) -> bool {
    // Three steps say whose folder it is.
    let (mut first, mut depth) = ([&[][..]; 3], 0_usize);
    for step in steps {
        if step == b".." {
            if depth == 0 {
                return false;
            }
            depth -= 1;
        } else if !step.is_empty() && step != b"." {
            if depth < first.len() {
                first[depth] = step;
            }
            depth += 1;
        }
    }
    let mut count = 1;
    while count <= depth {
        if is_link(count) {
            return false;
        }
        count += 1;
    }
    if depth == 0 || !first[0].eq_ignore_ascii_case(b"parts") {
        return true;
    }
    depth > 2 && first[1].eq_ignore_ascii_case(b"own")
}

/// Whether a change lands that writes in the copies of a library. `whole` is whether each package that it writes in is then what
/// the lock file lists, with all it needs.
///
/// An agent's has to leave them so, and that is what the warehouse's own changes do. The person's is taken as it is: what another
/// device brings comes that way too, and a copy that is not whole is shown as a fault and not built.
pub fn part_copies_land(is_agents: bool, whole: bool) -> bool {
    !is_agents || whole
}
