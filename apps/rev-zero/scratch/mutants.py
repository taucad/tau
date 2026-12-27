#!/usr/bin/env python3
"""Deliberate mistakes in the tree of agents, each of which a named proof must catch.

For every mistake: copy the core's proved sources and the proofs to a scratch folder, make one
small change to the machine (or, for two, to the invariant), and run the one harness that should
fail. A mistake is caught when Kani reports that harness as failed. A harness that still passes
means the proofs say less than the page claims.

    python3 mutants.py <taucad/tau checkout> <out folder> [parallel] [only-name ... | part/parts]

Needs Kani 0.69. Writes <out>/mutants.tsv: name, harness, verdict, seconds, first failed check.
"""

import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MACHINE = "src/protocol/agents.rs"
TABLE = threading.Lock()

# (name, harness that must fail, text to replace, replacement, which occurrence)
MUTANTS = [
    # --- nothing stalls
    ("done-without-waiting", "a_reply", "let mates = has_reporting_child(tree, slot);", "let mates = false;", 0),
    (
        "report-only-to-a-waiting-starter",
        "a_reply",
        "Some(wake) if ended && slot != ROOT && reports && parent < MAXIMUM_AGENTS =>",
        "Some(wake) if ended && slot != ROOT && reports && parent < MAXIMUM_AGENTS && tree.agents[parent].phase == Phase::Waiting =>",
        0,
    ),
    (
        "any-ticket-answers",
        "a_timer",
        "tree.agents[slot].phase == phase && tree.agents[slot].ticket == ticket",
        "tree.agents[slot].phase == phase",
        0,
    ),
    ("retries-without-end", "a_failure", "Failure::Transient if this.retries < MAXIMUM_RETRIES => {", "Failure::Transient if this.retries < u8::MAX => {", 0),
    (
        "wait-for-nobody",
        "finished_tools",
        "if this.inbox == 0 && wait && has_reporting_child(tree, slot) {",
        "if this.inbox == 0 && wait {",
        0,
    ),
    (
        "check-answers-in-another-phase",
        "a_check",
        "TreeEvent::Checked { agent, ticket, .. } => Some((agent, ticket, Phase::Checking)),",
        "TreeEvent::Checked { agent, ticket, .. } => Some((agent, ticket, Phase::Tools)),",
        0,
    ),
    (
        "answer-out-of-turn-on-the-device",
        "a_reply",
        "if current(tree, seat, ticket, phase) && !in_line(tree, usize::from(seat)) =>",
        "if current(tree, seat, ticket, phase) =>",
        0,
    ),
    ("device-always-to-the-lowest-seat", "a_reply", "let first = if last < MAXIMUM_AGENTS { last + 1 } else { 0 };", "let first = 0;", 0),
    ("question-while-agents-report", "a_question", "            if has_reporting_child(tree, slot) {\n                return refused(Refusal::Busy);\n            }\n", "", 0),
    ("question-over-unread-words", "a_question", "            if this.inbox > 0 {\n                return refused(Refusal::Unread);\n            }\n", "", 0),
    ("asked-forgets-its-report", "a_question", "agent.reports &= agent.durable && outcome == Outcome::Asked;", "agent.reports = false;", 0),
    # --- stop always wins
    (
        "stop-spares-the-coordinator",
        "stop",
        "            let mut slot = 0;\n            while slot < MAXIMUM_AGENTS {\n                if at_work(tree.agents[slot].phase) {\n                    end(&mut tree.agents[slot], Outcome::Stopped);",
        "            let mut slot = 1;\n            while slot < MAXIMUM_AGENTS {\n                if at_work(tree.agents[slot].phase) {\n                    end(&mut tree.agents[slot], Outcome::Stopped);",
        0,
    ),
    (
        "stop-one-spares-those-below",
        "stopping_one_thread",
        "then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: true, tell: Some(false), reads: false });",
        "then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: false, tell: Some(false), reads: false });",
        0,
    ),
    (
        "stop-agent-of-another",
        "stopping_an_agent",
        "if target == ROOT || usize::from(tree.agents[target].parent) != slot {",
        "if target == ROOT {",
        0,
    ),
    (
        "resolve-of-another",
        "resolving_a_thread",
        "if target == ROOT || usize::from(tree.agents[target].parent) != slot {",
        "if target == ROOT {",
        0,
    ),
    ("release-while-busy-below", "releasing_a_thread", "    if works_at_or_below(tree, slot) {\n        return Answer::Refused { why: Refusal::Busy };\n    }\n", "", 0),
    # --- permissions
    ("start-with-more-than-the-starter", "a_start", "} else if !permits(starter.grants, started.grants) {", "} else if false {", 0),
    ("start-without-the-right", "a_start", "            if !permits(this.grants, MAY_START) {\n                return refused(Refusal::NotPermitted);\n            }\n            if !may_start", "            if !may_start", 0),
    ("start-in-the-same-layer", "a_start", "started.layer <= starter.layer ||", "started.layer < starter.layer ||", 0),
    ("worker-with-its-own-variant", "a_start", "    if own && !started.durable {\n        return Answer::Refused { why: Refusal::NotAllowed };\n    }\n", "", 0),
    ("number-used-again", "a_start", "    tree.births += 1;\n", "", 0),
    ("start-not-counted", "a_start", "                tree.started += 1;\n", "", 0),
    ("message-not-counted", "a_message", "            tree.sent += 1;\n", "", 0),
    (
        "peer-of-a-role-that-takes-none",
        "a_message",
        "let peers = rule(rules, this.role).peers && rule(rules, that.role).peers;",
        "let peers = rule(rules, this.role).peers;",
        0,
    ),
    (
        "write-without-the-right",
        "what_every_fitting_tree_is_like",
        "tool_allowed(tree, agent, ticket, MAY_CHANGE).then(|| tree.agents[usize::from(agent)].variant)",
        "tool_allowed(tree, agent, ticket, 0).then(|| tree.agents[usize::from(agent)].variant)",
        0,
    ),
    (
        "choose-a-variant-of-another",
        "what_every_fitting_tree_is_like",
        "(chosen != ROOT && usize::from(owner.parent) == chooser && owner.variant == owner.id)",
        "(chosen != ROOT && owner.variant == owner.id)",
        0,
    ),
    ("unsound-roles-pass", "a_sound_topology_hands_nothing_down_that_it_lacks", "                    sound &= permits(role.grants, started.grants);\n", "", 0),
    (
        "coordinator-without-full-access-passes",
        "a_sound_topology_hands_nothing_down_that_it_lacks",
        "role.layer == 0 && role.durable && role.grants == MAY_EVERYTHING",
        "role.layer == 0 && role.durable",
        0,
    ),
    ("inspector-that-reads", "the_shipped_topologies_are_sound", "worker(8, MAY_LOOK),", "worker(8, MAY_LOOK | MAY_READ),", 0),
    # --- spending
    ("budget-never-asks", "a_reply", "if tree.spent >= limits.budget {", "if false {", 0),
    ("steps-of-a-role-not-kept", "a_reply", "step.decision == TurnDecision::RunTools && step.next.steps < allowed", "step.decision == TurnDecision::RunTools", 0),
    (
        "going-on-always-refills",
        "going_on",
        "            } else {\n                tree.why &= !bit;\n            }",
        "            } else {\n                tree.why &= !bit;\n                tree.calls = 0;\n                tree.spent = 0;\n            }",
        0,
    ),
    ("going-on-answers-half-the-question", "going_on", "                tree.why &= !ASKS;\n                tree.calls = 0;", "                tree.why &= !bit;\n                tree.calls = 0;", 0),
    ("phone-gives-the-machines-reason", "an_interruption", "if bit & OWN != 0 || tree.why & bit != 0 {", "if tree.why & bit != 0 {", 0),
    ("second-reason-replaces-the-first", "an_interruption", "            tree.why |= pause_bit(why);\n        }\n        let free", "            tree.why = pause_bit(why);\n        }\n        let free", 0),
    ("reason-while-idle-forgotten", "an_interruption", "                // Nobody is at work. The next request waits for it.\n                tree.why |= bit;", "                // Nobody is at work. The next request waits for it.", 0),
    (
        "pause-keeps-tickets",
        "an_interruption",
        "enter(agent, if agent.phase == Phase::Backoff { Phase::Calling } else { agent.phase });",
        "agent.phase = if agent.phase == Phase::Backoff { Phase::Calling } else { agent.phase };",
        0,
    ),
    ("failure-not-counted", "a_failure", "            tree.calls = tree.calls.saturating_add(1);\n            match failure {", "            match failure {", 0),
    ("failed-request-drops-unread-words", "a_failure", "outcome: Outcome::Failed, below: false, tell: Some(true), reads: true });", "outcome: Outcome::Failed, below: false, tell: Some(true), reads: false });", 0),
    # --- the person
    ("words-refused-by-a-limit", "the_persons_words", "            if !tree.agents[slot].durable {\n                return refused(Refusal::NotAllowed);\n            }\n", "            if !tree.agents[slot].durable || tree.sent >= rules.limits.messages {\n                return refused(Refusal::NotAllowed);\n            }\n", 0),
    (
        "waking-forgets-a-change",
        "the_persons_words",
        "agent.turn = TurnState { verdict: agent.turn.verdict, told: agent.turn.told, ..turn_initial() };",
        "agent.turn = turn_initial();",
        0,
    ),
    ("reopened-at-work", "reopening_a_thread", "seat(tree, above, tree.agents[above], role, started, own, local, Some((outcome, reports)))", "seat(tree, above, tree.agents[above], role, started, own, local, None)", 0),
    ("reopened-forgets-its-question", "reopening_a_thread", "Some((outcome, reports)) => reports && outcome == Outcome::Asked,", "Some(_) => false,", 0),
    ("reopened-owes-a-report-it-never-owed", "reopening_a_thread", "Some((outcome, reports)) => reports && outcome == Outcome::Asked,", "Some((outcome, _)) => outcome == Outcome::Asked,", 0),
    ("reopened-thread-skips-its-check", "reopening_a_thread", "    if rests.is_some() && permits(agent.grants, MAY_CHANGE) {", "    if false {", 0),
    ("words-keep-a-question-open", "the_persons_words", "            tree.why &= !WORDS_END;\n", "", 0),
    ("words-end-the-phones-reasons", "the_persons_words", "            tree.why &= !WORDS_END;\n", "            tree.why = 0;\n", 0),
    ("words-do-not-refill-the-starts", "the_persons_words", "            tree.started = 0;\n            tree.sent = 0;\n            let resting", "            let resting", 0),
    ("agents-stop-ends-over-unanswered-words", "stopping_an_agent", "            if unanswered_at_or_below(tree, target) {\n                return refused(Refusal::Answering);\n            }\n", "", 0),
    ("agents-stop-sees-only-unread-words", "stopping_an_agent", "found |= here && agent.durable && at_work(agent.phase) && (agent.inbox > 0 || agent.carries > 0);", "found |= here && agent.durable && at_work(agent.phase) && agent.inbox > 0;", 0),
    ("agents-stop-looks-only-at-the-one-it-names", "stopping_an_agent", "        let here = other == slot || lies_below(&agent, slot, other);\n        found |= here && agent.durable", "        let here = other == slot;\n        found |= here && agent.durable", 0),
    (
        "persons-stop-waits-for-words",
        "stopping_one_thread",
        "then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: true, tell: Some(false), reads: false });",
        "then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: true, tell: Some(true), reads: true });",
        0,
    ),
    ("stop-rewrites-how-a-resting-thread-ended", "stopping_one_thread", "    if !at_work(agent.phase) {\n        // It was at rest, and only what lies below it was at work. How its own work ended, and\n        // a question it rests on, stay as they are.\n        return None;\n    }\n", "", 0),
    ("device-kept-by-one-that-asks-again", "a_reply", "    if passes || !holds_device(tree, usize::from(tree.device)) {", "    if !holds_device(tree, usize::from(tree.device)) {", 0),
    ("request-drops-the-words-it-carries", "finished_tools", "    agent.carries = agent.carries.saturating_add(agent.inbox);\n    agent.inbox = 0;", "    agent.inbox = 0;", 0),
    ("woken-agent-forgets-what-woke-it", "a_reply", "            call(&mut agent);\n            agent.carries = agent.carries.saturating_add(1);", "            call(&mut agent);", 0),
    ("going-on-drops-words", "going_on", "                if agent.phase == Phase::Calling {\n                    carry(agent);\n                }", "                if agent.phase == Phase::Calling {\n                    agent.inbox = 0;\n                }", 0),
    ("reply-leaves-words-carried", "a_reply", "            this.carries = 0;\n", "", 0),
    (
        "report-dropped-when-a-go-is-used-up",
        "a_reply",
        "        deliver(tree, hears);\n    }\n    settle(",
        "        let busy = matches!(tree.agents[hears.slot].phase, Phase::Calling | Phase::Tools | Phase::Backoff | Phase::Checking);\n        if !(then.pause.is_some() && hears.report && busy) {\n            deliver(tree, hears);\n        }\n    }\n    settle(",
        0,
    ),
    ("cost-not-added", "a_reply", "            tree.spent = tree.spent.saturating_add(cost);\n", "            let _ = cost;\n", 0),
    ("step-not-counted", "a_reply", "                    let step = turn_step(this.turn, true, false);\n                    this.turn = step.next;\n", "                    let step = turn_step(this.turn, true, false);\n", 0),
    (
        "seat-counts-from-zero-for-its-next-agent",
        "a_start",
        "        ticket: tree.agents[slot].ticket,\n",
        "        ticket: if local || tree.confined { tree.agents[slot].ticket } else { 0 },\n",
        0,
    ),
    ("resolve-puts-away-a-question", "resolving_a_thread", "                if asks_at_or_below(tree, target) {\n                    return refused(Refusal::Busy);\n                }\n", "", 0),
    ("resolve-puts-away-a-question-below", "resolving_a_thread", "        let here = other == slot || lies_below(&agent, slot, other);\n        found |= here && agent.phase == Phase::Resting", "        let here = other == slot;\n        found |= here && agent.phase == Phase::Resting", 0),
    # --- what the fourth review found that no proof would catch
    ("agent-woken-from-rest-forgets-what-woke-it", "the_persons_words", "            begin_turn(&mut agent);\n            agent.carries = agent.carries.saturating_add(1);", "            begin_turn(&mut agent);", 0),
    ("message-that-wakes-is-not-carried", "a_message", "            begin_turn(&mut agent);\n            agent.carries = agent.carries.saturating_add(1);", "            begin_turn(&mut agent);", 0),
    ("restarted-tree-claims-a-measurement", "the_host_asks_the_proved_questions", "    board.agents[ROOT].turn.verdict = Verdict::Unchecked;\n", "", 0),
    ("retries-kept-after-an-answer", "a_reply", "            this.retries = 0;\n            // The answer was given", "            // The answer was given", 0),
    ("fault-never-told", "a_check", "            TurnDecision::Repair => call(&mut agent),", "            TurnDecision::Repair if agent.inbox == 0 && !mates => outcome = Some(Outcome::Flawed),\n            TurnDecision::Repair => call(&mut agent),", 0),
    ("done-reported-as-flawed", "a_reply", "TurnDecision::Finish => outcome = Some(Outcome::Done),", "TurnDecision::Finish => outcome = Some(Outcome::Flawed),", 0),
    ("declined-reported-as-gave-up", "a_reply", "Ending::Refused => outcome = Some(Outcome::Declined),", "Ending::Refused => outcome = Some(Outcome::GaveUp),", 0),
    ("cut-off-answer-is-no-failure", "a_reply", "                        this.turn = turn_tool_result(this.turn, true, false);\n", "", 0),
    ("failed-tool-not-counted", "a_tool_result", "this.turn = turn_tool_result(this.turn, failed, changed);", "this.turn = turn_tool_result(this.turn, false && failed, changed);", 0),
    ("answer-gives-back-a-start", "a_reply", "            tree.spent = tree.spent.saturating_add(cost);\n", "            tree.spent = tree.spent.saturating_add(cost);\n            tree.started = tree.started.saturating_sub(1);\n            tree.sent = tree.sent.saturating_sub(1);\n", 0),
    ("route-keeps-the-ticket", "a_change_of_model", "            if tree.agents[slot].phase == Phase::Calling {\n                // Its request goes to the other model, under a new ticket.\n                call(&mut tree.agents[slot]);\n            }\n", "", 0),
    # --- measuring
    ("done-without-a-check", "a_reply", "TurnDecision::Check => enter(&mut agent, Phase::Checking),", "TurnDecision::Check => outcome = Some(Outcome::Done),", 0),
    ("change-marks-nobody", "a_tool_result", "            if changed {\n                landed(tree, this.variant);\n            }\n", "", 0),
    (
        "change-marks-a-reader",
        "a_change_that_landed",
        "agent.phase != Phase::Free && agent.variant == copy && permits(agent.grants, MAY_CHANGE)",
        "agent.phase != Phase::Free && agent.variant == copy",
        0,
    ),
    (
        "change-marks-every-copy",
        "a_change_that_landed",
        "agent.phase != Phase::Free && agent.variant == copy && permits(agent.grants, MAY_CHANGE)",
        "agent.phase != Phase::Free && permits(agent.grants, MAY_CHANGE)",
        0,
    ),
    ("old-check-clears-a-new-change", "a_tool_result", "    if agent.phase == Phase::Checking {\n        enter(agent, Phase::Checking);\n    }\n", "", 0),
    ("change-lands-over-another", "no_change_lands_over_one_it_did_not_see", "if written[index].base != written[index].current {", "if false {", 0),
    # --- a refusal without a reason
    ("agent-can-never-stop-another", "stopping_an_agent", "if unanswered_at_or_below(tree, target) {", "if true || unanswered_at_or_below(tree, target) {", 0),
    ("agent-can-never-resolve", "resolving_a_thread", "if asks_at_or_below(tree, target) {", "if true || asks_at_or_below(tree, target) {", 0),
    ("wait-that-never-waits", "finished_tools", "if this.inbox == 0 && wait && has_reporting_child(tree, slot) {", "if false && this.inbox == 0 && wait && has_reporting_child(tree, slot) {", 0),
    ("start-always-refused", "a_start", "if tree.started >= limits.in_all {", "if true || tree.started >= limits.in_all {", 0),
    ("message-always-refused", "a_message", "if tree.sent >= limits.messages {", "if true || tree.sent >= limits.messages {", 0),
    ("question-always-refused", "a_question", "            if this.inbox > 0 {\n                return refused(Refusal::Unread);", "            if true || this.inbox > 0 {\n                return refused(Refusal::Unread);", 0),
    # --- never fails, the start, the boundary
    ("numbers-overflow", "the_machine_never_fails", "    if tree.births == u32::MAX {\n        return Answer::Refused { why: Refusal::NoRoom };\n    }\n", "", 0),
    ("new-tree-without-a-coordinator", "a_new_tree_fits_every_sound_topology", "agents[ROOT].phase = Phase::Resting;", "agents[ROOT].phase = Phase::Free;", 0),
    (
        "idle-with-counts",
        "an_idle_tree_fits_every_topology",
        "    fits &= !idle || (tree.calls == 0 && tree.spent == 0 && tree.started == 0 && tree.sent == 0 && tree.why & OWN == 0);\n",
        "",
        0,
    ),
    ("device-lost-at-the-boundary", "nothing_is_lost_at_the_boundary", "            device: tree.device,\n", "            device: NO_SEAT,\n", 0),
    ("reasons-lost-at-the-boundary", "nothing_is_lost_at_the_boundary", "            why: self.why,\n", "            why: self.why & 1,\n", 0),
    ("one-step-role-passes", "a_sound_topology_hands_nothing_down_that_it_lacks", "role.steps >= 2 && role.steps <= MAXIMUM_STEPS", "role.steps >= 1 && role.steps <= MAXIMUM_STEPS", 0),
    ("restart-gives-a-number-again", "the_host_asks_the_proved_questions", "    if births > board.births {\n        board.births = births;\n    }\n", "", 0),
    ("restart-forgets-the-device", "the_host_asks_the_proved_questions", "    board.confined = confined;\n", "", 0),
    ("restart-leaves-the-coordinator-elsewhere", "the_host_asks_the_proved_questions", "    board.agents[ROOT].local = confined;\n", "", 0),
    # --- what the person keeps on the device
    ("started-elsewhere-while-kept-on-the-device", "a_start", "        local: local || tree.confined,\n", "        local,\n", 0),
    ("moved-off-the-device", "a_change_of_model", "            if tree.confined && !local {\n                return refused(Refusal::NotAllowed);\n            }\n", "", 0),
    ("keeping-leaves-one-elsewhere", "keeping_to_the_device", "if on && agent.phase != Phase::Free && !agent.local {", "if on && agent.phase == Phase::Calling && !agent.local {", 0),
    ("keeping-keeps-a-request-elsewhere", "keeping_to_the_device", "                        // Its request to another model is void. It is in line for the one on the device.\n                        call(agent);\n", "", 0),
    ("nine-roles-read-as-eight", "a_topology_crosses_whole", "        if count > MAXIMUM_ROLES {\n            return None;\n        }\n", "        let count = if count > MAXIMUM_ROLES { MAXIMUM_ROLES } else { count };\n", 0),
    (
        "stop-ignored-under-too-many-roles",
        "stop_works_under_any_topology",
        "    let rules = Rules::of(topology).unwrap_or(Rules { roles: [NO_ROLE; MAXIMUM_ROLES], count: 0, limits: topology.limits });",
        "    let Some(rules) = Rules::of(topology) else { return TreeStep { next: tree, answer: Answer::Ignored } };",
        0,
    ),
    (
        "host-asks-another-question",
        "the_host_asks_the_proved_questions",
        "    Board::of(tree).and_then(|board| write_target(&board, agent, ticket))",
        "    Board::of(tree).and_then(|board| write_target(&board, agent, ticket.wrapping_add(1)))",
        0,
    ),
]


def replace_nth(text: str, old: str, new: str, nth: int, name: str) -> str:
    at = -1
    for _ in range(nth + 1):
        at = text.find(old, at + 1)
        if at < 0:
            raise SystemExit(f"{name}: the text to change is not in the machine")
    return text[:at] + new + text[at + len(old) :]


def run(mutant, core: Path, out: Path, limit: int):
    name, harness, old, new, nth = mutant
    scratch = out / "work" / name
    if scratch.exists():
        shutil.rmtree(scratch)
    scratch.mkdir(parents=True)
    # The proofs' crate includes several of the core's files by path, so all of them come along.
    shutil.copytree(core / "src", scratch / "src")
    shutil.copytree(core / "proofs", scratch / "proofs", ignore=shutil.ignore_patterns("target"))
    machine = scratch / MACHINE
    machine.write_text(replace_nth(machine.read_text(), old, new, nth, name))
    started = time.time()
    command = ["cargo", "kani", "--harness", f"agents::{harness}", "--features", "agents", "--exact", "-Z", "unstable-options", "--no-assertion-reach-checks", "--output-format=terse"]
    try:
        done = subprocess.run(command, cwd=scratch / "proofs", capture_output=True, text=True, timeout=limit)
        log = done.stdout + done.stderr
    except subprocess.TimeoutExpired as late:
        log = (late.stdout or b"").decode() + "\nTIMEOUT"
    seconds = round(time.time() - started)
    (out / f"{name}.log").write_text(log)
    if "VERIFICATION:- FAILED" in log and "Failed Checks:" in log:
        verdict = "caught"
    elif "VERIFICATION:- SUCCESSFUL" in log:
        verdict = "MISSED"
    elif "TIMEOUT" in log:
        verdict = "timeout"
    else:
        verdict = "error"
        print(name, log[-1500:], flush=True)
    first = next((line.split("Failed Checks:", 1)[1].strip() for line in log.splitlines() if "Failed Checks:" in line), "")
    shutil.rmtree(scratch, ignore_errors=True)
    row = (name, harness, verdict, seconds, first)
    # Written as each one ends, so a run that is cut off keeps what it found.
    with TABLE, open(out / "mutants.tsv", "a") as table:
        table.write("\t".join(str(cell) for cell in row) + "\n")
    return row


def main():
    core = Path(sys.argv[1]) / "apps/rev-zero/core"
    out = Path(sys.argv[2])
    parallel = int(sys.argv[3]) if len(sys.argv) > 3 else 2
    only = set(sys.argv[4:])
    out.mkdir(parents=True, exist_ok=True)
    chosen = [mutant for mutant in MUTANTS if not only or mutant[0] in only]
    if len(only) == 1 and "/" in sys.argv[4]:
        # Dealt out like cards, for machines side by side: "3/20".
        part, parts = map(int, sys.argv[4].split("/"))
        chosen = MUTANTS[part - 1 :: parts]
    with ThreadPoolExecutor(parallel) as pool:
        results = list(pool.map(lambda mutant: run(mutant, core, out, 3000), chosen))
    for row in results:
        print(*row, sep="\t")
    missed = [row for row in results if row[2] != "caught"]
    sys.exit(1 if missed else 0)


if __name__ == "__main__":
    main()
