----------------------------- MODULE VoiceMinutes -----------------------------
(* Spoken conversation paid from Tau credit, one block of talking at a time. *)
(*                                                                          *)
(* The supplier's clock costs money from the moment a conversation starts,  *)
(* silence included. So the API holds the credit of a block before the      *)
(* block is talked, asks for the next block's hold a little before the      *)
(* current one runs out, and settles each block at the time that was used.  *)
(* The conversation can end at any moment, also while a hold is being       *)
(* asked for. The answer to a request can be lost after the database has    *)
(* committed it, and the process can die. What the process leaves behind,   *)
(* the recovery sweep settles after the block's deadline, from the evidence *)
(* the process recorded, or at nothing when it recorded none.               *)
(*                                                                          *)
(* Abstractions: a block is one unit of credit and is talked in one step.   *)
(* `talked` is what the block's receipt may charge. A hold and a receipt    *)
(* are database transactions under the account's row lock, so one step      *)
(* each. The day's allowance bounds the number of blocks.                   *)
EXTENDS Integers, FiniteSets

CONSTANTS
    Blocks,         \* the most blocks one conversation can talk
    Credit,         \* credit on the account at the start, in blocks
    Faults,         \* whether answers are lost, the process dies and the sweep overtakes it
    \* Design knobs. All TRUE is the design; each FALSE is a mistake that must be caught.
    HoldFirst,      \* a block is talked only under its own hold
    ReturnUnused,   \* the process gives back a hold it never talked under, also one that arrives after the end
    FenceReceipt,   \* a receipt is written only while the operation is pending
    SweepRuns       \* fairness: the recovery sweep runs

ASSUME Blocks \in Nat \ {0} /\ Credit \in Nat

VARIABLES
    talk,       \* "opening", "live" or "over"
    up,         \* the process lives
    cur,        \* the block being talked, 0 before the first
    asked,      \* [B -> "no", "sent", "known", "denied", "lost"]: what the process knows of a request
    op,         \* [B -> "none", "held", "closed"]: the ledger's operation
    talked,     \* [B -> 0..1]: the supplier's clock ran through the block
    evidence,   \* [B -> -1..1]: the use the process recorded for the block, -1 for none
    charged,    \* [B -> Nat]: what receipts took for the block
    credit      \* the account's balance, holds included

vars == <<talk, up, cur, asked, op, talked, evidence, charged, credit>>
B == 1..Blocks

Held == Cardinality({b \in B : op[b] = "held"})

Init ==
    /\ talk = "opening" /\ up = TRUE /\ cur = 0
    /\ asked = [b \in B |-> "no"]
    /\ op = [b \in B |-> "none"]
    /\ talked = [b \in B |-> 0]
    /\ evidence = [b \in B |-> -1]
    /\ charged = [b \in B |-> 0]
    /\ credit = Credit

--------------------------------------------------------------------------------
(* The conversation *)

\* The first hold before the supplier is called, and each next one while its predecessor is talked.
Ask(b) ==
    /\ up /\ talk # "over" /\ asked[b] = "no" /\ b = cur + 1
    /\ asked' = [asked EXCEPT ![b] = "sent"]
    /\ UNCHANGED <<talk, up, cur, op, talked, evidence, charged, credit>>

\* The ledger decides. The answer may be lost after the hold is committed.
Admit(b) ==
    /\ asked[b] = "sent" /\ op[b] = "none"
    /\ IF credit - Held >= 1
       THEN /\ op' = [op EXCEPT ![b] = "held"]
            /\ \E answer \in IF Faults THEN {"known", "lost"} ELSE {"known"} : asked' = [asked EXCEPT ![b] = answer]
       ELSE /\ op' = op
            /\ asked' = [asked EXCEPT ![b] = "denied"]
    /\ UNCHANGED <<talk, up, cur, talked, evidence, charged, credit>>

\* The supplier starts, or the clock passes from one block to the next.
Enter(b) ==
    /\ up /\ talk # "over" /\ b = cur + 1
    /\ cur > 0 => talked[cur] = 1
    /\ IF HoldFirst THEN asked[b] = "known" ELSE asked[b] # "no"
    /\ talk' = "live" /\ cur' = b
    /\ UNCHANGED <<up, asked, op, talked, evidence, charged, credit>>

Talk ==
    /\ up /\ talk = "live" /\ talked[cur] = 0
    /\ talked' = [talked EXCEPT ![cur] = 1]
    /\ UNCHANGED <<talk, up, cur, asked, op, evidence, charged, credit>>

\* The person or the supplier ends it, or a block runs out with no hold for the next.
End ==
    /\ talk # "over"
    /\ talk' = "over"
    /\ UNCHANGED <<up, cur, asked, op, talked, evidence, charged, credit>>

\* The process dies, and the supplier's socket with it.
Crash ==
    /\ Faults /\ up
    /\ up' = FALSE /\ talk' = "over"
    /\ UNCHANGED <<cur, asked, op, talked, evidence, charged, credit>>

--------------------------------------------------------------------------------
(* The ledger *)

Receipt(b, amount) ==
    IF FenceReceipt /\ op[b] # "held"
    THEN UNCHANGED <<op, charged, credit>>
    ELSE /\ op' = [op EXCEPT ![b] = "closed"]
         /\ charged' = [charged EXCEPT ![b] = @ + amount]
         /\ credit' = credit - amount

Left(b) == b < cur \/ talk = "over"

\* The process records what was talked of a block it has left, and nothing for one it never entered.
Record(b) ==
    /\ up /\ asked[b] = "known" /\ Left(b) /\ evidence[b] = -1
    /\ b > cur => ReturnUnused
    /\ evidence' = [evidence EXCEPT ![b] = talked[b]]
    /\ UNCHANGED <<talk, up, cur, asked, op, talked, charged, credit>>

\* Then it writes the receipt, once.
Settle(b) ==
    /\ up /\ asked[b] = "known" /\ evidence[b] # -1
    /\ Receipt(b, evidence[b])
    /\ asked' = [asked EXCEPT ![b] = "denied"]
    /\ UNCHANGED <<talk, up, cur, talked, evidence>>

\* The deadline lies beyond the end of the block, so the sweep never meets a block that is still being talked.
\* It can meet one the process is settling.
Sweep(b) ==
    /\ Faults /\ op[b] = "held" /\ (Left(b) \/ asked[b] = "lost")
    /\ Receipt(b, IF evidence[b] = -1 THEN 0 ELSE evidence[b])
    /\ UNCHANGED <<talk, up, cur, asked, talked, evidence>>

Next ==
    \/ Talk \/ End \/ Crash
    \/ \E b \in B : Ask(b) \/ Admit(b) \/ Enter(b) \/ Record(b) \/ Settle(b) \/ Sweep(b)

Fairness ==
    \A b \in B :
        /\ WF_vars(Admit(b)) /\ WF_vars(Record(b)) /\ WF_vars(Settle(b))
        /\ SweepRuns => WF_vars(Sweep(b))

Spec == Init /\ [][Next]_vars /\ Fairness

--------------------------------------------------------------------------------
(* Safety *)

TypeOK ==
    /\ talk \in {"opening", "live", "over"} /\ up \in BOOLEAN /\ cur \in 0..Blocks
    /\ asked \in [B -> {"no", "sent", "known", "denied", "lost"}]
    /\ op \in [B -> {"none", "held", "closed"}]
    /\ talked \in [B -> 0..1] /\ evidence \in [B -> -1..1]

\* While the supplier's clock runs, the credit it uses is held.
TalkIsHeld == talk = "live" => op[cur] = "held"

\* A block is charged at most once, and never for more than was talked.
ChargedAtMostTalked == \A b \in B : charged[b] <= talked[b]

\* The balance never falls below what is held.
NeverOverdrawn == credit >= Held

--------------------------------------------------------------------------------
(* Liveness. Quiescence: the conversation is over (`talk` never leaves it). *)

\* No credit stays held after a conversation.
NothingStaysHeld == <>[](talk = "over" => Held = 0)

\* Without faults, what was talked is paid.
TalkIsPaid == <>[](talk = "over" => \A b \in B : charged[b] = talked[b])
==============================================================================
