-------------------------- MODULE MessageQueue --------------------------
\* Reviews of code changes against this model: MessageQueue/reviews/ (formal verification policy rule 12).
EXTENDS Naturals, Sequences, FiniteSets, TLC
CONSTANTS Messages, Tabs, Durable, QuietSubmit, StableIdentity,
          ObserveBarrier, TargetedCancel, TerminalBeforeSend,
          RequireTerminalIntent, CaptureTerminalAtSubmit, HoldBehindWithdraw,
          RefuseOnlyUnapplied, DropAppliedFirst, ReplayMove,
          PresentById, StartAtZero, ReleaseOnOutcome, ReleaseByOutbox, ResumeRuns
VARIABLE s
vars == <<s>>
None == "none"
Original == "original"
Runs == Messages \cup {Original}
\* A run is live from its admission to its end, as `retainsLiveRun` is in the code. A pause is not an end.
Live(p) == p \in {"admitted", "running", "paused"}
Stopped(p) == p \in {"cancelled", "failed"}
Terminal(p) == p = "completed" \/ Stopped(p)
Members(q) == {q[i] : i \in 1..Len(q)}
Remove(q, m) == SelectSeq(q, LAMBDA x : x # m)
Accepted == {key[1] : key \in s.accepted}
\* A run's attempts: 1 at its admission, one more for each continue the host takes (`ResumeRun`).
MaxAttempt == 2
Attempts == 0..MaxAttempt
\* A tab's turn: the run it waits on and the attempt it waits above, or none.
NoTurn == [run |-> None, attempt |-> 0]
\* What one read of the log holds: the current run, its phase and attempt, the runs it knows, and each ended run with
\* the attempt it ended at. A read can hold "X ended" and "Z admitted" at once.
Ends == {<<r, s.attempt[r]>> : r \in {x \in Runs : Terminal(s.phase[x])}}
Snap == [run |-> s.active, phase |-> s.phase[s.active], attempt |-> s.attempt[s.active], known |-> s.known,
         ends |-> Ends]
\* The attempt of run `r` that tab `t`'s observation holds, or 0 for a run it has not seen admitted.
ObservedAttempt(t, r) == LET o == s.observed[t]
                             e == {x \in o.ends : x[1] = r}
                         IN IF r = o.run THEN o.attempt ELSE IF e = {} THEN 0 ELSE (CHOOSE x \in e : TRUE)[2]
\* The page's session machine as the store drives it (chat reconnect charter D8; the turn reduction blueprint's formal
\* plan). Under `PresentById` the machine holds only the turn; as built it also holds `shown`, the run it was presented.
MachineLiveIn(n, t) == IF PresentById THEN n.turn[t].run # None
                       ELSE n.shown[t].phase \in {"queued", "running"} \/ n.turn[t].run # None
MachineLive(t) == MachineLiveIn(s, t)
\* `selectOutboxGate`'s `machine-live` hold (`outbox-gate.ts`): the machine is live over a log whose run is not.
Holds(t) == MachineLive(t) /\ ~Live(s.observed[t].phase)
\* The tab's observation holds the turn's run ended above the turn's attempt.
EndedAboveIn(n, t, turn) == \E a \in Attempts : <<turn.run, a>> \in n.observed[t].ends /\ a > turn.attempt
EndedAbove(t, turn) == EndedAboveIn(s, t, turn)
\* L2: no page sends the turn's command any more and the tab's log does not know its run.
OutboxGoneIn(n, t) == /\ ReleaseOnOutcome /\ ReleaseByOutbox /\ n.turn[t].run # None /\ n.owner # t
                      /\ n.turn[t].run # n.prepared /\ n.turn[t].run # n.after
                      /\ n.turn[t].run \notin n.observed[t].known
\* The store shows tab `t`'s machine what the tab has observed and what its outbox holds, in state `n`: on every read
\* of the log, and at every load of the outbox (`Present`). As built (`PresentById = FALSE`) it reads the observation's
\* current run only (`#presentRun`): a turn for another run is left as it is; an opening phase is shown; an ended phase
\* is applied when the machine is live and holds no turn, or its turn names this run, or it shows this run running
\* (`endsHere` with #2982's `observesOnly`), and applying it frees the turn. In the target it is only the release: a
\* turn whose run the observation holds ended above its attempt is freed, whatever the current run is. Under
\* `ReleaseByOutbox` either reads the outbox too (L2, `OutboxGoneIn`).
ShowIn(n, t) ==
    LET o == n.observed[t]
        turn == n.turn[t]
        other == turn.run # None /\ turn.run # o.run
        opening == ~PresentById /\ ~other /\ Live(o.phase)
        ending == /\ ~PresentById /\ ~other /\ Terminal(o.phase) /\ MachineLiveIn(n, t)
                  /\ (turn.run = None \/ turn.run = o.run \/ n.shown[t] = [run |-> o.run, phase |-> "running"])
        released == turn.run # None /\ PresentById /\ EndedAboveIn(n, t, turn)
    IN [n EXCEPT !.fresh[t] = TRUE,
         !.shown[t] = IF opening THEN [run |-> o.run, phase |-> IF o.phase = "admitted" THEN "queued" ELSE "running"]
                      ELSE IF ending THEN [run |-> o.run, phase |-> "ended"] ELSE @,
         !.turn[t] = IF ending \/ released \/ OutboxGoneIn(n, t) THEN NoTurn ELSE @]
Unheld(q) == SelectSeq(q, LAMBDA x : x \notin s.held)
NextUp == IF HoldBehindWithdraw /\ Len(Unheld(s.queue)) > 0 THEN Head(Unheld(s.queue)) ELSE Head(s.queue)
Chosen == IF s.steerItem # None THEN s.steerItem ELSE NextUp
BarrierSeen(t) == ~ObserveBarrier \/ s.after = None \/ s.after \in s.observed[t].known
Ready(t) == /\ BarrierSeen(t)
            /\ IF s.steerItem = None
                  THEN s.observed[t].phase = "completed"
                       \/ (Stopped(s.observed[t].phase) /\
                           (~RequireTerminalIntent \/ s.afterTerminal[Chosen] = s.observed[t].run))
                  ELSE ~TerminalBeforeSend \/ Terminal(s.observed[t].phase)
            /\ (~HoldBehindWithdraw \/ s.steerItem # None \/ Chosen \notin s.held)
            /\ ~Holds(t)
Init == s = [queue |-> <<>>, saved |-> <<>>, submitted |-> {}, prepared |-> None,
             owner |-> None, alive |-> Tabs, after |-> None, active |-> Original,
             pending |-> None, pendingTab |-> None,
             capturedTerminal |-> [m \in Messages |-> None],
             afterTerminal |-> [m \in Messages |-> None],
             phase |-> [r \in Runs |-> IF r = Original THEN "running" ELSE "absent"],
             known |-> {Original}, accepted |-> {}, counts |-> [m \in Messages |-> 0],
             observed |-> [t \in Tabs |-> [run |-> Original, phase |-> "running", attempt |-> 1, known |-> {Original},
                                             ends |-> {}]],
             attempt |-> [r \in Runs |-> IF r = Original THEN 1 ELSE 0],
             turn |-> [t \in Tabs |-> NoTurn], fresh |-> [t \in Tabs |-> TRUE], firstTry |-> None,
             shown |-> [t \in Tabs |-> [run |-> Original, phase |-> IF PresentById THEN "none" ELSE "running"]],
             earlyDelivery |-> FALSE, earlySteer |-> FALSE, outOfOrder |-> FALSE,
             steerItem |-> None, target |-> None,
             cancelPending |-> {}, wrongCancellation |-> FALSE, submitInterrupted |-> FALSE,
             composer |-> {}, held |-> {}, heldDelivery |-> FALSE, takenBack |-> {},
             reappended |-> {}, staleResend |-> FALSE]
\* Capture authorization at UI submit entry before attachment promotion, then
\* forward the same intent through execution lookup and storage lock awaits.
Submit(t, m) == /\ t \in s.alive /\ m \notin s.submitted /\ s.pending = None
                /\ s' = [s EXCEPT !.pending = m, !.pendingTab = t,
                    !.capturedTerminal[m] = IF Stopped(s.observed[t].phase)
                                             THEN s.observed[t].run ELSE None,
                    !.submitInterrupted = @ \/ (~QuietSubmit /\ Live(s.phase[s.active])),
                    !.composer = @ \ {m},
                    !.phase[s.active] = IF QuietSubmit THEN @ ELSE "cancelled"]
Persist == LET m == s.pending IN
           /\ m # None
           /\ s' = [s EXCEPT !.queue = Append(@, m),
                     !.saved = IF Durable THEN Append(@, m) ELSE @,
                     !.submitted = @ \cup {m}, !.pending = None, !.pendingTab = None,
                     !.afterTerminal[m] = IF CaptureTerminalAtSubmit THEN s.capturedTerminal[m]
                       ELSE IF Stopped(s.observed[s.pendingTab].phase)
                              THEN s.observed[s.pendingTab].run ELSE None]
\* Explicit reorder changes only the durable sequence, never admission identity.
MoveBefore(q, m, n) == LET rest == Remove(q, m)
                           at == IF n = None THEN Len(rest) + 1
                                 ELSE CHOOSE i \in 1..Len(rest) : rest[i] = n
                       IN SubSeq(rest, 1, at - 1) \o <<m>> \o SubSeq(rest, at, Len(rest))
Reorder(t, m, n) == /\ t \in s.alive /\ m \in Members(s.queue)
                    /\ n \in (Members(s.queue) \ {m}) \cup {None}
                    /\ s.owner = None /\ s.prepared = None /\ s.steerItem = None
                    /\ s' = [s EXCEPT !.queue = MoveBefore(@, m, n),
                              !.saved = IF Durable THEN MoveBefore(@, m, n) ELSE @]
\* A step that moves the outbox's prepared command, its receipt or its delivery lock: the tab that took the step reads
\* the outbox in it and releases a turn L2 frees (the turn reduction blueprint's TD3: an answer releases the turn in its
\* step); every other tab holding a turn has not been shown the change until it loads the outbox (`Present`).
Touch(n, actor) ==
    LET moved == n.prepared # s.prepared \/ n.after # s.after \/ n.owner # s.owner
    IN IF ~moved THEN n
       ELSE [n EXCEPT
              !.turn = [u \in Tabs |-> IF u = actor /\ OutboxGoneIn(n, u) THEN NoTurn ELSE n.turn[u]],
              !.fresh = [u \in Tabs |-> IF u # actor /\ n.turn[u].run # None THEN FALSE ELSE n.fresh[u]]]
\* The store shows each read to the machine as it folds it (D8: on every caught-up snapshot).
Observe(t) == /\ t \in s.alive /\ s.observed[t] # Snap
              /\ s' = ShowIn([s EXCEPT !.observed[t] = Snap], t)
\* An admitted run starts.
Begin == /\ s.phase[s.active] = "admitted"
         /\ s' = [s EXCEPT !.phase[s.active] = "running"]
Complete == /\ s.phase[s.active] = "running"
            /\ s' = [s EXCEPT !.phase[s.active] = "completed"]
Pause == /\ s.phase[s.active] = "running"
         /\ s' = [s EXCEPT !.phase[s.active] = "paused"]
\* Reattaching the SDK watch after ACP approval observes the same resumed run;
\* it changes no admission identity and cannot release queued work while paused.
Resume == /\ s.phase[s.active] = "paused"
          /\ s' = [s EXCEPT !.phase[s.active] = "running"]
Fail == /\ Live(s.phase[s.active])
        /\ s' = [s EXCEPT !.phase[s.active] = "failed"]
Stop == /\ Live(s.phase[s.active])
        /\ s' = [s EXCEPT !.phase[s.active] = "cancelled"]
Steer(t, m) == /\ t \in s.alive /\ m \in Members(s.queue)
               /\ s.owner = None /\ s.prepared = None /\ s.steerItem = None
               /\ s' = [s EXCEPT !.steerItem = m, !.target = s.observed[t].run]
Cancel(t) == LET victim == IF TargetedCancel THEN s.target ELSE s.observed[t].run IN
             /\ t \in s.alive /\ s.steerItem # None /\ s.prepared = None
             /\ s.owner = None /\ BarrierSeen(t) /\ Live(s.observed[t].phase)
             /\ (~TargetedCancel \/ s.observed[t].run = s.target)
             /\ victim \notin s.cancelPending
             /\ s' = [s EXCEPT !.cancelPending = @ \cup {victim},
                       !.wrongCancellation = @ \/ (victim # s.target)]
FinishCancel(r) == /\ r \in s.cancelPending /\ Live(s.phase[r])
                   /\ s' = [s EXCEPT !.phase[r] = "cancelled"]
\* STO-25 E2d: the advance first ends every unprepared, unsteered entry the tab's log read shows applied
\* (`DropApplied`), so it never prepares one again. A steered entry is not ended: it is prepared and sent again by its
\* key, which `Deliver` never accepts twice (`AtMostOnceCharge`).
KnownApplied(t) == Accepted \cap s.observed[t].known
Prepare(t) == /\ t \in s.alive /\ s.owner = None /\ Len(s.queue) > 0
              /\ s.prepared = None /\ Ready(t)
              /\ (~DropAppliedFirst \/ Chosen \notin KnownApplied(t) \/ Chosen = s.steerItem)
              /\ s' = Touch([s EXCEPT !.owner = t, !.prepared = Chosen, !.firstTry = t,
                   !.staleResend = @ \/ (Chosen \in KnownApplied(t) /\ Chosen # s.steerItem)], t)
Recover(t) == /\ t \in s.alive /\ s.owner = None /\ s.prepared # None
              /\ s' = Touch([s EXCEPT !.owner = t], t)
\* The host may refuse any delivery (`refused`, effect `not-applied`): it is counted and accepts nothing.
\* The tab's first delivery after its own `Prepare` is its machine admitting the send: it sets the tab's turn, accepted
\* or refused, at attempt 0 (a turn that starts its run), or with `StartAtZero = FALSE` at the attempt its observation
\* reads. A refused delivery is the model's only `wait` answer, and a `wait` keeps the turn. Under `PresentById` the
\* release step runs in the step that sets the turn, so a duplicate delivery of a run already observed ended frees it.
Deliver(t) == \E refused \in BOOLEAN :
              LET m == s.prepared
                  key == <<m, IF StableIdentity THEN 1 ELSE s.counts[m] + 1>>
                  fresh == key \notin s.accepted
                  accept == ~refused /\ fresh /\ Terminal(s.phase[s.active])
                  first == s.firstTry = t
                  turn == [run |-> m, attempt |-> IF StartAtZero THEN 0 ELSE ObservedAttempt(t, m)]
              IN /\ t = s.owner /\ m # None /\ s.counts[m] < 2
                 /\ s' = [s EXCEPT
                    !.firstTry = IF first THEN None ELSE @,
                    !.turn[t] = IF ~first THEN @ ELSE IF PresentById /\ EndedAbove(t, turn) THEN NoTurn ELSE turn,
                    !.fresh[t] = IF first THEN PresentById ELSE @,
                    !.attempt[m] = IF accept THEN 1 ELSE @,
                    !.counts[m] = @ + 1,
                    !.earlyDelivery = @ \/ (m \notin Accepted /\
                      IF s.steerItem = m THEN ~Terminal(s.phase[s.active])
                      ELSE ~(s.phase[s.active] = "completed" \/
                        (Stopped(s.phase[s.active]) /\ s.capturedTerminal[m] = s.active))),
                    !.earlySteer = @ \/ (m \notin Accepted /\ s.steerItem = m /\
                      s.target # None /\ ~Terminal(s.phase[s.target])),
                    !.outOfOrder = @ \/ (m \notin Accepted /\ s.steerItem # m /\ m # NextUp),
                    !.heldDelivery = @ \/ (m \notin Accepted /\ s.steerItem # m /\ m \in s.held),
                    !.accepted = IF accept THEN @ \cup {key} ELSE @,
                    !.active = IF accept THEN m ELSE @,
                    !.phase[m] = IF accept THEN "admitted" ELSE @,
                    !.known = IF accept THEN @ \cup {m} ELSE @]
\* Accepted means durable host acceptance, not merely an applied response.
\* A refused/not-applied response leaves the prepared item intact (stuttering), except `Refuse` below (H-1).
\* Local actor-live, abort and in-lock session guards further restrict runtime
\* sends; deletion and optional filesystem watch availability are outside this
\* retained-session safety model. See README for the runtime conformance slice.
Acknowledge(t) == /\ t = s.owner /\ s.prepared # None /\ s.prepared \in Accepted
                  /\ s' = Touch([s EXCEPT !.queue = Remove(@, s.prepared),
                     !.saved = IF Durable THEN Remove(@, s.prepared) ELSE @,
                     !.after = s.prepared, !.prepared = None, !.owner = None,
                     !.capturedTerminal[s.prepared] = None, !.afterTerminal[s.prepared] = None,
                     !.counts[s.prepared] = 0, !.held = @ \ {s.prepared},
                     !.target = IF s.steerItem = s.prepared THEN None ELSE @,
                     !.steerItem = IF s.steerItem = s.prepared THEN None ELSE @], t)
\* A prepared send no delivery holds, which the host refused with a wait and never accepted, is withdrawn the same
\* way, and its command is dropped (PERF-5).
\* Withdrawing a send that was never prepared or accepted parks it, and every other unprepared, unsteered send
\* still queued, until the person sends it now; its spent steer is dropped. Then either an empty composer takes it,
\* and it leaves the queue, its saved copy and the submitted set with its per-message facts (the person may submit
\* it again), or the composer holds new text and it stays queued, parked. The store holds it first and removes it
\* only once the composer has it; the model takes both writes as one step.
\* The withdrawing tab lets go of its turn for that send in the same step, and another tab's turn is not told. As
\* built, only the Stop take-back sends the machine `withdrawTurn`; Remove and Send here do not, and on `main` the
\* release comes from reading the log (the store rows of H1 (d) and (e)).
Withdraw(t, m) == /\ t \in s.alive /\ m \in Members(s.queue)
                  /\ (m # s.prepared \/ s.owner = None) /\ m \notin Accepted
                  /\ \/ s' = Touch([s EXCEPT !.queue = Remove(@, m),
                          !.turn[t] = IF @.run = m THEN NoTurn ELSE @,
                          !.prepared = IF @ = m THEN None ELSE @,
                          !.steerItem = IF @ = m THEN None ELSE @,
                          !.target = IF s.steerItem = m THEN None ELSE @,
                          !.saved = IF Durable THEN Remove(@, m) ELSE @,
                          !.submitted = @ \ {m}, !.counts[m] = 0,
                          !.capturedTerminal[m] = None, !.afterTerminal[m] = None,
                          !.composer = @ \cup {m},
                          !.held = (@ \ {m}) \cup (Members(s.queue) \ {m, s.prepared, s.steerItem})], t)
                     \/ s' = Touch([s EXCEPT !.steerItem = IF @ = m THEN None ELSE @,
                          !.turn[t] = IF @.run = m THEN NoTurn ELSE @,
                          !.prepared = IF @ = m THEN None ELSE @, !.counts[m] = IF s.prepared = m THEN 0 ELSE @,
                          !.target = IF s.steerItem = m THEN None ELSE @,
                          !.held = @ \cup {m} \cup (Members(s.queue) \ {s.prepared, s.steerItem})], t)
\* The host takes back an accepted turn it had not kept: the run is cancelled and its request goes back to the
\* composer instead of the thread. A later send is a new request, so the message stays accepted and submitted.
\* Every unprepared, unsteered send queued behind it is held, as after a withdrawal. A composer holding new text
\* declines the request, and the store parks it as a new held send under a new identity, which this finite message
\* set does not model. The store writes the outbox and the composer separately; the model takes them as one step.
TakeBack(m) == /\ m \in Accepted /\ m = s.active /\ Live(s.phase[m]) /\ m \notin s.takenBack
               /\ s' = [s EXCEPT !.phase[m] = "cancelled", !.takenBack = @ \cup {m}, !.composer = @ \cup {m},
                    !.turn = [t \in Tabs |-> IF @[t].run = m THEN NoTurn ELSE @[t]],
                    !.held = @ \cup (Members(s.queue) \ {s.prepared, s.steerItem})]
\* STO-25 E2d: the per-project pending record moves into the chat's queue on the chat's bind. An ordinary move appends a
\* submitted gesture, as `Persist` does. A move replayed after a crash, whose dedupe could not read the chat's ledger,
\* can append again a send the chat already accepted and acknowledged, unprepared and under the same request id: the
\* environment's `Reappend`, once in this bound (the messages are symmetric, so either one).
Reappend(m) == /\ ReplayMove /\ m \in Accepted /\ m \in s.submitted /\ m \notin Members(s.queue) /\ m # s.prepared
               /\ s.reappended = {} /\ s.pending = None
               /\ s' = [s EXCEPT !.queue = Append(@, m), !.saved = IF Durable THEN Append(@, m) ELSE @,
                    !.reappended = @ \cup {m}]
\* Under the delivery lock, once the tab's log read shows an unprepared, unsteered entry's request applied (the
\* store's `ledger.applied[requestId]`, read only from a caught-up projection), the advance ends it with no receipt.
DropApplied(t, m) == /\ t \in s.alive /\ s.owner = None /\ m \in Members(s.queue) /\ m # s.prepared
                     /\ m # s.steerItem /\ m \in KnownApplied(t)
                     /\ s' = [s EXCEPT !.queue = Remove(@, m), !.saved = IF Durable THEN Remove(@, m) ELSE @,
                          !.held = @ \ {m}]
LoseAck(t) == /\ t = s.owner /\ s.prepared \in Accepted
              /\ s' = Touch([s EXCEPT !.owner = None], t)
\* PERF-5: a delivery the host refused with an owner wait (RH-R17) lets go of the delivery lock and keeps the command;
\* Recover sends it again by the same key after the backoff.
Yield(t) == /\ t = s.owner /\ s.prepared # None /\ s.prepared \notin Accepted /\ s.counts[s.prepared] > 0
            /\ s' = Touch([s EXCEPT !.owner = None], t)
\* H-1 (2026-11-27): a fresh command its host refused on its only try, with a code that never clears by itself
\* (`not-applied`, retry class not `wait`), wrote nothing. The send is no longer pinned to that command: the delivery
\* lets go of the lock and drops it. A lone send goes back to the composer, as an admission refusal's does; otherwise
\* it keeps its place, unprepared, and a later preparation mints a new command for it. Under `ReleaseOnOutcome` the
\* refusal releases the acting tab's own turn for that send in its step (the turn reduction blueprint's TD3, row 3).
Refuse(t) == LET m == s.prepared
                 release(n) == IF ReleaseOnOutcome /\ n.turn[t].run = m
                               THEN [n EXCEPT !.turn[t] = NoTurn] ELSE n
             IN /\ t = s.owner /\ m # None /\ (~RefuseOnlyUnapplied \/ m \notin Accepted) /\ s.counts[m] = 1
                /\ \/ /\ Len(s.queue) = 1
                      /\ s' = Touch(release([s EXCEPT !.queue = Remove(@, m), !.prepared = None, !.owner = None,
                           !.steerItem = IF @ = m THEN None ELSE @,
                           !.target = IF s.steerItem = m THEN None ELSE @,
                           !.saved = IF Durable THEN Remove(@, m) ELSE @,
                           !.submitted = @ \ {m}, !.counts[m] = 0,
                           !.capturedTerminal[m] = None, !.afterTerminal[m] = None,
                           !.composer = @ \cup {m}, !.held = @ \ {m}]), t)
                   \/ s' = Touch(release([s EXCEPT !.prepared = None, !.owner = None, !.counts[m] = 0,
                        !.steerItem = IF @ = m THEN None ELSE @,
                        !.target = IF s.steerItem = m THEN None ELSE @]), t)
\* The finite crash scenario begins only after a queue save has answered.
Crash(t) == /\ t \in s.alive /\ s.pending = None
            /\ s' = Touch([s EXCEPT !.alive = @ \ {t},
                 !.owner = IF @ = t THEN None ELSE @, !.firstTry = IF @ = t THEN None ELSE @,
                 !.turn[t] = NoTurn, !.shown[t] = [run |-> @.run, phase |-> "none"],
                 !.queue = IF Durable THEN @ ELSE s.saved,
                 !.prepared = IF Durable THEN @ ELSE None], t)
\* A crashed tab's machine is gone with it. A reopened tab has a new machine, holding no turn and shown nothing, which
\* its next `Present` shows the log.
Reopen(t) == /\ t \notin s.alive /\ s' = [s EXCEPT !.alive = @ \cup {t}, !.fresh[t] = PresentById]
\* The machine is shown what it has not been shown yet: the outbox after a write, a turn the as-built machine just took.
Present(t) == /\ t \in s.alive /\ ~s.fresh[t] /\ s' = ShowIn(s, t)
\* A tab continues the run its observation holds failed or cancelled (`chat-turn-host.tsx` admits a `continue` only on a
\* caught-up read). Its turn is that run at the attempt its observation holds (D8). The host takes it when the log still
\* holds the run stopped, and the run's next attempt starts; a stale observation's refusal changes nothing.
\* A tab between its `Prepare` and its first `Deliver` does not continue: as built `queued.admitting` has no
\* `requestTurn` handler, the run-level `requestTurn` re-enters admitting and aborts it, and `dispatched` holds the gesture.
ResumeRun(t) == LET r == s.observed[t].run
                IN /\ ResumeRuns /\ t \in s.alive /\ s.turn[t].run = None /\ Stopped(s.observed[t].phase)
                   /\ s.firstTry # t
                   /\ r = s.active /\ Stopped(s.phase[r]) /\ s.attempt[r] < MaxAttempt
                   /\ s' = [s EXCEPT !.phase[r] = "running", !.attempt[r] = @ + 1,
                        !.turn[t] = [run |-> r, attempt |-> s.observed[t].attempt], !.fresh[t] = PresentById]
\* The turn's release (turn reduction TD2, W6b): the store's one release function, which the session machine's
\* `turnReleased` transitions cite as `meta.tla`. A tab releases its turn when it shows its machine what it has read and
\* loaded (`Present`: the run's end above the turn's attempt, L1, and the outbox gone, L2) or when its own delivery is
\* refused for good (`Refuse`, TD3 row 3). Named only so the machine can cite it; the state graph is unchanged.
ReleaseTurn(t) == Present(t) \/ Refuse(t)
Next == Persist \/ Begin \/ Complete \/ Pause \/ Resume \/ Stop \/ Fail
        \/ (\E t \in Tabs : Observe(t) \/ ReleaseTurn(t) \/ ResumeRun(t) \/ Prepare(t) \/ Recover(t) \/ Deliver(t)
             \/ Acknowledge(t) \/ LoseAck(t) \/ Yield(t) \/ Crash(t) \/ Reopen(t) \/ Cancel(t)
             \/ (\E m \in Messages : Submit(t, m) \/ Steer(t, m) \/ Withdraw(t, m) \/ DropApplied(t, m)
                 \/ (\E n \in Messages \cup {None} : Reorder(t, m, n))))
        \/ (\E r \in Runs : FinishCancel(r))
        \/ (\E m \in Messages : TakeBack(m) \/ Reappend(m))
Spec == Init /\ [][Next]_vars
\* The tabs keep reading the log and showing it to their machines; nothing else is assumed to make progress.
LiveSpec == Spec /\ \A t \in Tabs : WF_vars(Observe(t)) /\ WF_vars(Present(t))
TypeOK == /\ s.queue \in Seq(Messages) /\ s.saved \in Seq(Messages)
          /\ s.submitted \subseteq Messages /\ s.active \in Runs
          /\ s.owner \in Tabs \cup {None} /\ s.prepared \in Messages \cup {None}
          /\ s.after \in Runs \cup {None} /\ s.alive \subseteq Tabs
          /\ s.phase \in [Runs -> {"absent", "admitted", "running", "paused", "completed", "cancelled", "failed"}]
          /\ s.attempt \in [Runs -> Attempts]
          /\ s.turn \in [Tabs -> [run : Runs \cup {None}, attempt : Attempts]]
          /\ s.fresh \in [Tabs -> BOOLEAN] /\ s.firstTry \in Tabs \cup {None}
          /\ s.shown \in [Tabs -> [run : Runs, phase : {"none", "queued", "running", "ended"}]]
          /\ s.counts \in [Messages -> 0..2]
          /\ s.pending \in Messages \cup {None}
          /\ s.pendingTab \in Tabs \cup {None}
          /\ s.capturedTerminal \in [Messages -> Runs \cup {None}]
          /\ s.afterTerminal \in [Messages -> Runs \cup {None}]
          /\ Len(s.queue) = Cardinality(Members(s.queue))
          /\ s.composer \subseteq Messages /\ s.held \subseteq Messages /\ s.takenBack \subseteq Messages
          /\ s.reappended \subseteq Messages
PayloadSurvives == s.submitted \subseteq Members(s.queue) \cup Accepted
PreparedPayloadSurvives == s.prepared = None \/ s.prepared \in Members(s.queue)
AtMostOnceCharge == \A m \in Messages : Cardinality({key \in s.accepted : key[1] = m}) <= 1
SubmitPreservesRun == ~s.submitInterrupted
\* Permission is the immutable gesture-time observation, not a fact learned later.
\* Monotone monitors are equivalent to requiring the predicate of every prior
\* first delivery. They merge histories with identical safety outcomes without
\* restricting any protocol action, including accepted-command retransmission.
NoEarlyDelivery == ~s.earlyDelivery
SteerWaitsForTerminal == ~s.earlySteer
CancelTargetsObservedRun == ~s.wrongCancellation
FIFOExceptExplicitSteer == ~s.outOfOrder
\* A request is in one place: a send in the composer is neither deliverable from the outbox nor a kept turn. (An
\* accepted entry the host took back may wait for its acknowledgement, but it can never start a turn again.)
ComposerExclusive == s.composer \cap (((Members(s.queue) \cup {s.prepared}) \ Accepted)
                                      \cup (Accepted \ s.takenBack) \cup {s.pending}) = {}
\* Work queued behind a taken-back send leaves only when the person sends it now.
HeldWaitsForPerson == ~s.heldDelivery
\* A tab never prepares an unsteered send its own log read already shows applied (STO-25 E2d).
NoStaleResend == ~s.staleResend
\* I9, a quiet log frees the queue: a tab that has observed the whole log and shown it to its machine, with no live
\* run in that log, holds the queue only while a command of its own is in flight: it owns the delivery lock, or the
\* send its turn names is still prepared (a `wait` keeps the turn while some page sends the command again).
UpToDate(t) == s.observed[t] = Snap
CommandInFlight(t) == s.owner = t \/ (s.turn[t].run # None /\ s.turn[t].run = s.prepared)
QuietLogFreesQueue == \A t \in s.alive : (s.fresh[t] /\ UpToDate(t) /\ Holds(t)) => CommandInFlight(t)
\* The charter's "converges without a reload" for the hold, under `LiveSpec`. Quiescence predicate:
\* \A t \in s.alive : s.fresh[t] /\ UpToDate(t).
HoldReleased == \A t \in Tabs : Holds(t) ~> (~Holds(t) \/ Live(s.phase[s.active]) \/ CommandInFlight(t))
Quiescent == s.pending = None /\ s.queue = <<>> /\ s.prepared = None /\ s.owner = None
\* The two-by-two bound for QuietLogFreesQueue alone (chat reconnect W1c, D21 round 2; the ruled limit leaves the
\* full space out of reach): no Steer, Cancel, take-back or re-append. Run R1 needs none of them (two tabs, two sends,
\* two ends), and Reorder, Crash, a parked send and a retried delivery stay in.
QuietBound == /\ s.steerItem = None /\ s.cancelPending = {} /\ s.takenBack = {} /\ s.reappended = {}
Symmetry == {messages @@ tabs : messages \in Permutations(Messages), tabs \in Permutations(Tabs)}
=============================================================================
