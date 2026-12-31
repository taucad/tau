------------------------------- MODULE Layout -------------------------------
(***************************************************************************)
(* What the app learns from a layout, and the screen then shows. README.md *)
(* beside this file says what holds and which code performs each action.   *)
(*                                                                         *)
(* While something slides, the system may lay the same screen out at       *)
(* another moment of the way each time it is asked. So whether a part is   *)
(* in sight can be another answer in every layout (`sees`).                *)
(*                                                                         *)
(* Switch. The first value is the design, the second is what the app did   *)
(* before.                                                                 *)
(*   Tells "after":  what was learned changes the screen after the layout  *)
(*         "within": it does so at once, and the layout is done again      *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS Tells,
          MaxTold    \* how much can be told before the app gets its turn. The state is no larger than this

VARIABLES at,      \* "layout", "drawn", or "rest", where nothing asks for another layout
          known,   \* what the last layout saw
          shown,   \* what the screen shows of it
          told,    \* what will change the screen, the oldest first
          slides   \* something is still on its way

vars == <<at, known, shown, told, slides>>

Init == at = "layout" /\ known = FALSE /\ shown = FALSE /\ told = <<>> /\ slides = TRUE

\* A layout sees whether the part is in sight. Without anything on its way it sees the same as the one before.
Lay ==
  /\ at = "layout"
  /\ \E sees \in IF slides THEN BOOLEAN ELSE {known} :
       /\ known' = sees
       /\ IF Tells = "within"
          THEN /\ shown' = sees
               /\ at' = IF sees # shown THEN "layout" ELSE "drawn"
               /\ UNCHANGED told
          ELSE /\ told' = IF sees # known THEN Append(told, sees) ELSE told
               /\ at' = "drawn"
               /\ UNCHANGED shown
  /\ UNCHANGED slides

\* The app has its turn: all that was told changes the screen, in its order.
Turn ==
  /\ at = "drawn" \/ (at = "rest" /\ (told # <<>> \/ slides))
  /\ shown' = IF told = <<>> THEN shown ELSE told[Len(told)]
  /\ told' = <<>>
  /\ at' = IF slides \/ shown' # shown THEN "layout" ELSE "rest"
  /\ UNCHANGED <<known, slides>>

\* The slide comes to its end, which it cannot in the middle of a layout: its time stands still there.
Stop == at # "layout" /\ slides /\ slides' = FALSE /\ UNCHANGED <<at, known, shown, told>>

Next == Lay \/ Turn \/ Stop

FairSpec == Init /\ [][Next]_vars /\ WF_vars(Lay) /\ WF_vars(Turn) /\ SF_vars(Stop)

(* ------------------------------ What holds ------------------------------ *)

TypeOK ==
  /\ at \in {"layout", "drawn", "rest"}
  /\ {known, shown, slides} \subseteq BOOLEAN
  /\ Len(told) <= MaxTold

\* Every layout comes to its end, and the app draws.
AlwaysDraws == []<>(at # "layout")

\* Once nothing slides any more the app comes to rest, and shows what the last layout saw.
ComesToRest == <>[](at = "rest" /\ shown = known)
=============================================================================
