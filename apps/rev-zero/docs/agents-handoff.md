# Handoff: the tree of agents

Unfinished work, written 2026-12-26. Nothing in the app uses it yet. Delete this file when the work is merged.

## What is here

- `core/src/agents.rs`: one pure function, `tree_step`, that decides who may start, message, wait for, stop and resolve
  whom, which tools an agent may run, and what the app owes each agent. A topology and its roles are data. It compiles
  in the core (`cargo check --lib`). The Swift bindings were not generated from it.
- `core/proofs/src/agents.rs`: 29 Kani harnesses, each one step from any tree that satisfies the invariant `board_fits`.
- There is no Swift: no app code starts an agent.

This branch starts from the compact composer (#4049) as it was before its merge. `protocol.rs` may have changed since.

## What is machine-checked

Kani 0.69, on exactly these two files, with eight seats. **8 of 29 harnesses have passed.** None has failed.

| Harness | Time |
| --- | --- |
| `a_new_tree_fits_every_sound_topology` | 1 s |
| `the_shipped_topologies_are_sound` | 2 s |
| `a_sound_topology_hands_nothing_down_that_it_lacks` | 1 s |
| `a_tree_from_disk_is_checked_by_the_invariant` | 43 s |
| `no_change_lands_over_one_it_did_not_see` | 110 s |
| `a_message` | 258 s |
| `stopping_an_agent` | 292 s |
| `a_failure` | 586 s |

`a_timer` passed on this machine with eight seats under an earlier version of the proofs (133 s), and with six seats
under these.

## What is only stated

**The other 21 harnesses have no recorded result on these files:** `the_machine_never_fails`,
`an_idle_tree_fits_every_topology`, `what_every_fitting_tree_is_like`, `a_reply`, `a_timer` (see above),
`finished_tools`, `a_check`, `a_tool_result`, `a_start`, `a_question`, `the_persons_words`, `stop`,
`stopping_one_thread`, `resolving_a_thread`, `reopening_a_thread`, `releasing_a_thread`, `an_interruption`, `going_on`,
`a_change_of_model`, `nothing_is_lost_at_the_boundary` and `the_shipped_step_is_the_proved_step`.

So the invariant is not yet shown to survive every event, and **"no agent can stall" is not proved.** Also open:

- That a run ends follows from the one-step results by an argument in words. No tool checked it.
- No deliberate mistake was made to see a proof fail, so nothing shows yet that the harnesses can catch one.
- The proofs assume that the app gives everything it owes a deadline, saves the tree before it acts, asks `tree_allows`
  before every tool, sends one event at a time and reports changes truthfully.

## Known trouble

- **Time.** The eight took about 1,290 s of solver time, and the slowest are among the rest. The whole set will not fit
  the 20-minute proof job as it is. Six seats take about half as long as eight in the one harness timed at both with
  these files (146 s against 292 s, though the longer one shared the machine).
- **Memory.** An earlier draft with twelve seats ran out of 15 GB with four proofs at once. The existing
  `an_unread_file_changes_nothing` also ran out with three at once and passes alone in 91 s.

## What came next

1. Run the other 21, one or two at a time. Then choose: fewer seats, a proof job split in parts, or smaller harnesses.
2. For each property, make one small mistake in the machine and see its proof fail.
3. Have someone who did not write it try to break the design.
4. Only then write the app's side, against `tree_step`, `tree_owes`, `tree_allows`, `tree_write_target`,
   `tree_adoption_target`, `tree_seat` and `tree_fits`, without copying a rule into Swift.
