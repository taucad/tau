------------------------------- MODULE Models -------------------------------
(***************************************************************************)
(* Which model every agent asks: in the app's default, in each project for *)
(* its coordinator and for the agents it starts, and in every setup. And   *)
(* the other settings that a project begins with: its setup, and what it   *)
(* designs for, which stands for variants and effort too.                  *)
(* README.md beside this file says what holds and what is bounded.         *)
(*                                                                         *)
(* The rules are pure functions in core/src/protocol (switching.rs and     *)
(* choice.rs), proved with Kani for every record. This model runs them one *)
(* after the other, in every order, over several projects, and compares    *)
(* what each agent asks with what the person was last told for it.         *)
(*                                                                         *)
(* Switches. The first value is the design, the second a mistake that the  *)
(* model has to catch. The first two are what the app did before.          *)
(*   Project  "kept": a project has its own settings since it was made     *)
(*            "live": one where nobody chose reads the app's defaults      *)
(*   Agent    "kept": an agent keeps the model it started with             *)
(*            "live": one that nobody chose for reads the project          *)
(*   Lost     "nothing": a pick for a project that is gone does nothing    *)
(*            "default": it changes the app's default                      *)
(*   Lifted   "own":  after "only this" an agent has its own model back    *)
(*            "project": it gets the coordinator's                         *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Projects,
          Agents,    \* the places of threads, or of the workers that the coordinator starts
          Cloud,     \* Tau's models
          Device,    \* models on this device, with which an assistant works alone
          Designs,   \* the values of a setting
          First,     \* the app's default at first
          MaxWords,  \* how often anything is done
          Project, Agent, Lost, Lifted

None == "none"
Models == Cloud \cup Device
\* Whether the coordinator starts agents with a model of their own (starts_with_own_model), for each setup. In "auto" the
\* request decides.
Setups == {"solo", "flat", "threaded", "auto"}
Starts(s) == s # "solo"

VARIABLES default,   \* the app's default
          defaults,  \* and its other defaults: a setup and a design
          there,     \* "no", "yes" or "gone", for each project
          setup,     \* of each project. None as for usual
          design,
          usual,     \* the coordinator's model. None: nobody chose, in the mistake "live"
          started,   \* what new agents start with. None: as the coordinator
          only,      \* "use only this", or None
          own,       \* the model of each agent, or None where there is no agent
          said,      \* somebody chose the model of this agent (for the mistake "live")
          free,      \* its own model was chosen after "only this"
          lead,      \* what the person was told the coordinator asks (kept to compare with)
          told,      \* and each agent (kept to compare with)
          set,       \* the setup and the design that they were told (kept to compare with)
          shown,     \* and what the next project starts with (kept to compare with)
          words

asked == <<usual, started, only, own, said, free, lead, told>>
settings == <<setup, design, set>>
vars == <<default, defaults, there, settings, asked, shown, words>>

\* ------------------------------------------------------- what is asked ----

\* setting_from, for the model, the setup and the design.
Setup(p) == IF setup[p] = None THEN defaults.setup ELSE setup[p]
Design(p) == IF design[p] = None THEN defaults.design ELSE design[p]
LeadAsks(p) == IF Project = "live" /\ usual[p] = None THEN default ELSE usual[p]
IsLocal(p) == LeadAsks(p) \in Device
\* model_in_force, and model_asked where the coordinator asks a model on this device: then nothing leaves it.
Asks(p, a) ==
  CASE IsLocal(p) -> LeadAsks(p)
    [] only[p] # None /\ ~free[p][a] -> only[p]
    [] Agent = "live" /\ ~said[p][a] -> IF started[p] # None THEN started[p] ELSE LeadAsks(p)
    [] OTHER -> own[p][a]
\* start_model.
StartsWith(p) == IF only[p] # None THEN only[p] ELSE IF started[p] # None THEN started[p] ELSE LeadAsks(p)
\* Agents that there are, and that are not put to rest by a model on this device.
Is(p, a) == there[p] = "yes" /\ own[p][a] # None

Init ==
  /\ default = First /\ shown = First
  /\ there = [p \in Projects |-> "no"]
  /\ defaults = [setup |-> "solo", design |-> CHOOSE d \in Designs : TRUE]
  /\ setup = [p \in Projects |-> None] /\ design = [p \in Projects |-> None]
  /\ set = [p \in Projects |-> defaults]
  /\ usual = [p \in Projects |-> First]
  /\ started = [p \in Projects |-> None]
  /\ only = [p \in Projects |-> None]
  /\ own = [p \in Projects |-> [a \in Agents |-> None]]
  /\ said = [p \in Projects |-> [a \in Agents |-> FALSE]]
  /\ free = [p \in Projects |-> [a \in Agents |-> FALSE]]
  /\ lead = [p \in Projects |-> First]
  /\ told = [p \in Projects |-> [a \in Agents |-> None]]
  /\ words = 0

\* ------------------------------------------------------------- what is done ----

\* The app's default: in its settings, or in the composer while no project is open.
PickDefault(m) ==
  /\ m # default
  /\ default' = m /\ shown' = m
  /\ UNCHANGED <<defaults, there, settings, asked>>

PickDefaults(s, d) ==
  /\ defaults # [setup |-> s, design |-> d] /\ (s = defaults.setup \/ d = defaults.design)
  /\ defaults' = [setup |-> s, design |-> d]
  /\ UNCHANGED <<default, there, settings, asked, shown>>

Make(p) ==
  /\ there[p] = "no"
  /\ there' = [there EXCEPT ![p] = "yes"]
  /\ setup' = [setup EXCEPT ![p] = IF Project = "live" THEN None ELSE defaults.setup]
  /\ design' = [design EXCEPT ![p] = IF Project = "live" THEN None ELSE defaults.design]
  /\ set' = [set EXCEPT ![p] = defaults]
  /\ usual' = [usual EXCEPT ![p] = IF Project = "live" THEN None ELSE default]
  /\ lead' = [lead EXCEPT ![p] = shown]
  /\ UNCHANGED <<default, defaults, started, only, own, said, free, told, shown>>

Delete(p) ==
  /\ there[p] = "yes"
  /\ there' = [there EXCEPT ![p] = "gone"]
  /\ UNCHANGED <<default, defaults, settings, asked, shown>>

\* A sheet that is still open for a project that was deleted, here or on another device.
PickLost(p, m) ==
  /\ there[p] = "gone"
  /\ default' = IF Lost = "default" THEN m ELSE default
  /\ UNCHANGED <<defaults, there, settings, asked, shown>>

ChangeSetup(p, s) ==
  /\ there[p] = "yes" /\ s # Setup(p)
  /\ setup' = [setup EXCEPT ![p] = s] /\ set' = [set EXCEPT ![p].setup = s]
  /\ UNCHANGED <<default, defaults, there, design, asked, shown>>

ChangeDesign(p, d) ==
  /\ there[p] = "yes" /\ d # Design(p)
  /\ design' = [design EXCEPT ![p] = d] /\ set' = [set EXCEPT ![p].design = d]
  /\ UNCHANGED <<default, defaults, there, setup, asked, shown>>

\* What an agent has back when a limit is lifted.
Back(p) == [a \in Agents |-> IF Lifted = "own" \/ only[p] = None \/ free[p][a] \/ own[p][a] = None THEN own[p][a] ELSE usual[p]]

\* "Coordinator" in the project, which lifts "only this".
PickLead(p, m) ==
  /\ there[p] = "yes"
  /\ usual' = [usual EXCEPT ![p] = m]
  /\ only' = [only EXCEPT ![p] = None]
  /\ own' = [own EXCEPT ![p] = Back(p)]
  /\ lead' = [lead EXCEPT ![p] = m]
  /\ UNCHANGED <<default, defaults, there, settings, started, said, free, told, shown>>

\* "Threads" or "Workers" in the project. None: as the coordinator.
PickStarted(p, m) ==
  /\ there[p] = "yes" /\ Starts(Setup(p)) /\ ~IsLocal(p)
  /\ started' = [started EXCEPT ![p] = m]
  /\ only' = [only EXCEPT ![p] = None]
  /\ own' = [own EXCEPT ![p] = Back(p)]
  /\ UNCHANGED <<default, defaults, there, settings, usual, said, free, lead, told, shown>>

\* "Use only this" and "any model again".
PickOnly(p, m) ==
  /\ there[p] = "yes" /\ (m = None) => only[p] # None
  /\ only' = [only EXCEPT ![p] = m]
  /\ usual' = [usual EXCEPT ![p] = IF m = None THEN @ ELSE m]
  /\ lead' = [lead EXCEPT ![p] = IF m = None THEN @ ELSE m]
  /\ own' = [own EXCEPT ![p] = IF m = None THEN Back(p) ELSE @]
  /\ free' = [free EXCEPT ![p] = [a \in Agents |-> FALSE]]
  /\ UNCHANGED <<default, defaults, there, settings, started, said, told, shown>>

\* The coordinator starts one. The person is told the model it starts with.
Start(p, a) ==
  /\ there[p] = "yes" /\ Starts(Setup(p)) /\ ~IsLocal(p) /\ own[p][a] = None
  /\ own' = [own EXCEPT ![p][a] = StartsWith(p)]
  /\ told' = [told EXCEPT ![p][a] = StartsWith(p)]
  /\ free' = [free EXCEPT ![p][a] = FALSE]
  /\ said' = [said EXCEPT ![p][a] = FALSE]
  /\ UNCHANGED <<default, defaults, there, settings, usual, started, only, lead, shown>>

\* A model for this one alone.
PickAgent(p, a, m) ==
  /\ Is(p, a) /\ ~IsLocal(p)
  /\ own' = [own EXCEPT ![p][a] = m]
  /\ told' = [told EXCEPT ![p][a] = m]
  /\ said' = [said EXCEPT ![p][a] = TRUE]
  /\ free' = [free EXCEPT ![p][a] = TRUE]
  /\ UNCHANGED <<default, defaults, there, settings, usual, started, only, lead, shown>>

Next ==
  /\ words < MaxWords /\ words' = words + 1
  /\ \/ \E m \in Models : PickDefault(m)
     \/ \E s \in Setups, d \in Designs : PickDefaults(s, d)
     \/ \E p \in Projects :
          \/ \E s \in Setups : ChangeSetup(p, s)
          \/ \E d \in Designs : ChangeDesign(p, d)
          \/ Make(p) \/ Delete(p)
          \/ \E m \in Models : PickLost(p, m) \/ PickLead(p, m)
          \/ \E m \in Cloud \cup {None} : PickStarted(p, m) \/ PickOnly(p, m)
          \/ \E a \in Agents : Start(p, a) \/ \E m \in Cloud : PickAgent(p, a, m)

Spec == Init /\ [][Next]_vars

\* ------------------------------------------------------------- what holds ----

\* A coordinator asks what the person was last told for it: the default when its project was made, and since then only what
\* they said for it or for the whole project.
CoordinatorKeeps == \A p \in Projects : there[p] = "yes" => LeadAsks(p) = lead[p]

\* So does every agent: what it started with, or their word for it since. "Use only this" holds over that while it stands,
\* and a model on this device holds over everything.
AgentKeeps == \A p \in Projects, a \in Agents : Is(p, a) /\ only[p] = None /\ ~IsLocal(p) => Asks(p, a) = told[p][a]

\* A project has the setup and the design that it was made with, or that were chosen in it since.
SettingsKeep == \A p \in Projects : there[p] = "yes" => Setup(p) = set[p].setup /\ Design(p) = set[p].design

OnlyHolds == \A p \in Projects, a \in Agents : Is(p, a) /\ only[p] # None /\ ~free[p][a] /\ ~IsLocal(p) => Asks(p, a) = only[p]

\* While the coordinator asks a model on this device, nobody in the project asks another.
NothingLeaves == \A p \in Projects, a \in Agents : Is(p, a) /\ lead[p] \in Device => Asks(p, a) = lead[p]

\* The app's default is what the person chose as such, and nothing in a project changes it.
DefaultKeeps == default = shown

TypeOK ==
  /\ default \in Models /\ words \in 0..MaxWords
  /\ \A p \in Projects :
       /\ there[p] \in {"no", "yes", "gone"} /\ setup[p] \in Setups \cup {None} /\ design[p] \in Designs \cup {None}
       /\ usual[p] \in Models \cup {None} /\ started[p] \in Cloud \cup {None} /\ only[p] \in Cloud \cup {None}
       /\ Project = "kept" => usual[p] # None
       /\ \A a \in Agents : own[p][a] \in Cloud \cup {None}
=============================================================================
