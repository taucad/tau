/-!
NewChatExecution — the execution a new chat starts on (`apps/libs/chat-ui/src/utils/new-chat-execution.ts`).

A new chat with no execution of its own starts on the last execution used, of any agent: an external
agent (Codex, Claude Code) is kept as chosen, and a Tau execution keeps its host and level. Two rewrites
exist. A Tau model the loaded catalog no longer offers moves to the catalog's recommended model (else
its first); without a usable catalog nothing is rewritten, and `readiness` says why a Tau model cannot
start — the reason the picker shows and admission refuses with. An external agent's model that the
agent's current, non-empty model list does not contain moves to the agent's default (no model), keeping
every other choice (R10 of `claude-agent-permissions-and-model-resolution`); an unknown or empty list
proves nothing, so the model is kept.

Model ids, hosts, levels, agents and the rest of an external selection are abstracted to `Nat`: the
decision only ever compares them for equality. The TypeScript is checked against this model through the goldens
`NewChatExecutionOracle.lean` writes (`new-chat-execution.differential.test.ts`).
-/
namespace NewChatExecution

/-- A Tau execution: model, optional pinned host, optional reasoning level. -/
structure Tau where
  model : Nat
  host : Option Nat
  effort : Option Nat
  deriving DecidableEq, Repr

/-- An external agent's selection: the agent, its model (`none` is the agent's default) and the rest (host,
configuration), opaque to the decision. -/
structure Acp where
  agent : Nat
  model : Option Nat
  rest : Nat
  deriving DecidableEq, Repr

inductive Exec where
  | tau (t : Tau)
  | acp (a : Acp)
  deriving DecidableEq, Repr

structure Row where
  id : Nat
  recommended : Bool
  deriving DecidableEq, Repr

inductive Catalog where
  | loading
  | unavailable
  | loaded (rows : List Row)
  deriving DecidableEq, Repr

inductive Readiness where
  | ready
  | checking
  | catalogUnavailable
  | notOffered
  deriving DecidableEq, Repr

def offers (rows : List Row) (m : Nat) : Bool := rows.any (·.id == m)

def readiness (m : Nat) : Catalog → Readiness
  | .loading => .checking
  | .unavailable => .catalogUnavailable
  | .loaded [] => .catalogUnavailable
  | .loaded rows => if offers rows m then .ready else .notOffered

/-- The recommended row, else the first. -/
def fallback (rows : List Row) : Option Nat :=
  match rows.find? (·.recommended) with
  | some r => some r.id
  | none => rows.head?.map (·.id)

/-- A Tau execution whose model the loaded catalog does not offer moves to the fallback; nothing else changes. -/
def heal (t : Tau) : Catalog → Tau
  | .loaded rows =>
    match fallback rows with
    | some f => if offers rows t.model then t else { t with model := f }
    | none => t
  | _ => t

/-- What each external agent lists now: `none` when nothing is known. -/
abbrev Lists := Nat → Option (List Nat)

/-- Whether a model id is evidence of withdrawal: the agent's list is known, non-empty, and lacks it. -/
def stale (l : Lists) (agent m : Nat) : Bool :=
  match l agent with
  | none => false
  | some ms => !ms.isEmpty && !ms.contains m

/-- An external selection whose model its agent no longer lists moves to the agent's default; nothing else changes. -/
def healAcp (a : Acp) (l : Lists) : Acp :=
  match a.model with
  | none => a
  | some m => if stale l a.agent m then { a with model := none } else a

/-- The new chat's execution, from the last execution used, the last Tau choice, the catalog and the agents' lists. -/
def resolve (last : Option Exec) (lastTau : Tau) (c : Catalog) (l : Lists) : Exec :=
  match last.getD (.tau lastTau) with
  | .acp a => .acp (healAcp a l)
  | .tau t => .tau (heal t c)

theorem fallback_offered (rows : List Row) (f : Nat) (h : fallback rows = some f) : offers rows f = true := by
  unfold fallback at h
  unfold offers
  split at h
  · rename_i r hr
    simp only [Option.some.injEq] at h
    subst h
    exact List.any_eq_true.mpr ⟨r, List.mem_of_find?_eq_some hr, by simp⟩
  · cases rows with
    | nil => simp at h
    | cons r rs =>
      simp only [List.head?_cons, Option.map_some, Option.some.injEq] at h
      subst h
      simp

theorem fallback_exists (rows : List Row) (h : rows ≠ []) : ∃ f, fallback rows = some f := by
  unfold fallback
  split
  · exact ⟨_, rfl⟩
  · cases rows with
    | nil => exact absurd rfl h
    | cons r rs => exact ⟨r.id, by simp⟩

/-- A remembered external agent whose model is not stale is the new chat's execution, whatever the catalog says. -/
theorem acp_continuity (a : Acp) (lastTau : Tau) (c : Catalog) (l : Lists)
    (h : ∀ m, a.model = some m → stale l a.agent m = false) : resolve (some (.acp a)) lastTau c l = .acp a := by
  simp only [resolve, Option.getD, healAcp]
  cases hm : a.model with
  | none => rfl
  | some m => simp [h m hm]

/-- An external agent on its default model is kept, whatever anything lists. -/
theorem acp_default_kept (a : Acp) (lastTau : Tau) (c : Catalog) (l : Lists) (h : a.model = none) :
    resolve (some (.acp a)) lastTau c l = .acp a :=
  acp_continuity a lastTau c l (by simp [h])

/-- With nothing known about the agent's models, the remembered model is kept: the host judges availability. -/
theorem acp_unknown_kept (a : Acp) (lastTau : Tau) (c : Catalog) (l : Lists) (h : l a.agent = none) :
    resolve (some (.acp a)) lastTau c l = .acp a :=
  acp_continuity a lastTau c l (by intro m _; simp [stale, h])

/-- A model the agent lists is kept exactly. -/
theorem acp_listed_kept (a : Acp) (lastTau : Tau) (c : Catalog) (l : Lists) (m : Nat) (ms : List Nat)
    (hm : a.model = some m) (hl : l a.agent = some ms) (hin : ms.contains m = true) :
    resolve (some (.acp a)) lastTau c l = .acp a := by
  apply acp_continuity
  intro m' hm'
  rw [hm] at hm'
  cases hm'
  unfold stale
  rw [hl]
  simp only [hin]
  simp

/-- A model the agent's known, non-empty list lacks is never sent: the chat starts on the agent's default. -/
theorem acp_stale_heals (a : Acp) (lastTau : Tau) (c : Catalog) (l : Lists) (m : Nat) (ms : List Nat)
    (hm : a.model = some m) (hl : l a.agent = some ms) (hne : ms ≠ []) (hout : ms.contains m = false) :
    resolve (some (.acp a)) lastTau c l = .acp { a with model := none } := by
  have hs : stale l a.agent m = true := by
    unfold stale
    rw [hl]
    simp only [hout]
    cases ms with
    | nil => exact absurd rfl hne
    | cons _ _ => rfl
  simp [resolve, Option.getD, healAcp, hm, hs]

/-- Healing changes only the model: the agent and every other choice survive. -/
theorem healAcp_keeps_rest (a : Acp) (l : Lists) : (healAcp a l).agent = a.agent ∧ (healAcp a l).rest = a.rest := by
  unfold healAcp
  split
  · simp
  · split <;> simp

/-- After healing, the model is the default or one that is not stale. -/
theorem healAcp_sendable (a : Acp) (l : Lists) (m : Nat) (h : (healAcp a l).model = some m) :
    stale l a.agent m = false := by
  unfold healAcp at h
  cases hm : a.model with
  | none => simp [hm] at h
  | some m' =>
    simp only [hm] at h
    by_cases hs : stale l a.agent m' = true
    · simp [hs] at h
    · simp only [hs, Bool.false_eq_true, ite_false] at h
      rw [hm] at h
      cases h
      simpa using hs

theorem healAcp_idempotent (a : Acp) (l : Lists) : healAcp (healAcp a l) l = healAcp a l := by
  cases hm : a.model with
  | none => simp [healAcp, hm]
  | some m =>
    by_cases hs : stale l a.agent m = true
    · simp [healAcp, hm, hs]
    · simp [healAcp, hm, hs]

/-- Knowing no agent's models heals nothing. -/
theorem healAcp_unknown (a : Acp) : healAcp a (fun _ => none) = a := by
  unfold healAcp
  split <;> simp [stale]

/-- A remembered Tau execution whose model the loaded catalog offers is kept exactly. -/
theorem tau_continuity (t lastTau : Tau) (rows : List Row) (l : Lists) (h : offers rows t.model = true) :
    resolve (some (.tau t)) lastTau (.loaded rows) l = .tau t := by
  simp only [resolve, Option.getD, heal]
  split <;> simp [h]

/-- Without a loaded catalog, and with nothing known about any agent's models, the new chat starts on exactly what
was remembered. -/
theorem loading_keeps (last : Option Exec) (lastTau : Tau) :
    resolve last lastTau .loading (fun _ => none) = last.getD (.tau lastTau) := by
  unfold resolve
  split <;> simp_all [heal, healAcp_unknown]

theorem unavailable_keeps (last : Option Exec) (lastTau : Tau) :
    resolve last lastTau .unavailable (fun _ => none) = last.getD (.tau lastTau) := by
  unfold resolve
  split <;> simp_all [heal, healAcp_unknown]

/-- With nothing remembered, the last Tau choice is resolved under the same rules. -/
theorem legacy_fallback (lastTau : Tau) (c : Catalog) (l : Lists) :
    resolve none lastTau c l = resolve (some (.tau lastTau)) lastTau c l :=
  rfl

/-- Repair changes only the model: the host and the level survive. -/
theorem heal_keeps_host_effort (t : Tau) (c : Catalog) : (heal t c).host = t.host ∧ (heal t c).effort = t.effort := by
  unfold heal
  split
  · split
    · split <;> simp
    · simp
  · simp

theorem heal_offered (t : Tau) (rows : List Row) (h : rows ≠ []) : offers rows (heal t (.loaded rows)).model = true := by
  obtain ⟨f, hf⟩ := fallback_exists rows h
  simp only [heal, hf]
  by_cases ho : offers rows t.model = true
  · simp [ho]
  · simp [ho, fallback_offered rows f hf]

/-- With a loaded, non-empty catalog, a Tau default can start: no new chat opens on an unstartable model. -/
theorem startable_default (last : Option Exec) (lastTau t : Tau) (rows : List Row) (l : Lists) (h : rows ≠ [])
    (hr : resolve last lastTau (.loaded rows) l = .tau t) : readiness t.model (.loaded rows) = .ready := by
  unfold resolve at hr
  split at hr
  · simp at hr
  · rename_i t' _
    simp only [Exec.tau.injEq] at hr
    subst hr
    cases rows with
    | nil => exact absurd rfl h
    | cons r rs => simp [readiness, heal_offered t' (r :: rs) h]

theorem heal_idempotent (t : Tau) (c : Catalog) : heal (heal t c) c = heal t c := by
  cases c with
  | loaded rows =>
    cases hf : fallback rows with
    | none => simp [heal, hf]
    | some f =>
      by_cases ho : offers rows t.model = true
      · simp [heal, hf, ho]
      · simp [heal, hf, ho, fallback_offered rows f hf]
  | loading => simp [heal]
  | unavailable => simp [heal]

/-- An external new chat can start: its model is the agent's default or one its agent does not show withdrawn. -/
theorem sendable_acp (last : Option Exec) (lastTau : Tau) (c : Catalog) (l : Lists) (a : Acp) (m : Nat)
    (hr : resolve last lastTau c l = .acp a) (hm : a.model = some m) : stale l a.agent m = false := by
  unfold resolve at hr
  split at hr
  · rename_i a' _
    simp only [Exec.acp.injEq] at hr
    subst hr
    rw [(healAcp_keeps_rest a' l).1]
    exact healAcp_sendable a' l m hm
  · simp at hr

/-- Remembering the resolved default and resolving again changes nothing. -/
theorem resolve_idempotent (last : Option Exec) (lastTau : Tau) (c : Catalog) (l : Lists) :
    resolve (some (resolve last lastTau c l)) lastTau c l = resolve last lastTau c l := by
  cases h : last.getD (.tau lastTau) with
  | acp a => simp only [resolve, h, Option.getD_some, healAcp_idempotent]
  | tau t => simp only [resolve, h, Option.getD_some, heal_idempotent]

/-- As built at geospec `cd6ec2e40`: only Tau choices were remembered, and the catalog was never consulted. -/
def resolveToday (_last : Option Exec) (lastTau : Tau) (_c : Catalog) : Exec := .tau lastTau

/-- Today's counterexample (2026-10-03): after a Codex turn, the next new chat starts on Tau. -/
theorem today_drops_acp_continuity : resolveToday (some (.acp ⟨0, none, 0⟩)) ⟨7, none, none⟩ .unavailable ≠ .acp ⟨0, none, 0⟩ := by
  decide

/-- As built before R10 (2026-12-21): a remembered external agent was kept exactly, its model never checked. -/
def resolvePreR10 (last : Option Exec) (lastTau : Tau) (c : Catalog) (_l : Lists) : Exec :=
  match last.getD (.tau lastTau) with
  | .acp a => .acp a
  | .tau t => .tau (heal t c)

/-- The pre-R10 counterexample: a model the agent lists no longer (`7`, the agent lists only `1`) is inherited by the
new chat and sent, so every turn of it fails until the person switches by hand. -/
theorem preR10_sends_withdrawn_model :
    resolvePreR10 (some (.acp ⟨0, some 7, 0⟩)) ⟨1, none, none⟩ .loading (fun _ => some [1]) = .acp ⟨0, some 7, 0⟩ ∧
      stale (fun _ => some [1]) 0 7 = true := by
  decide

/-- Today's counterexample: a retired Tau model is kept although the catalog cannot start it. -/
theorem today_keeps_unstartable_model :
    resolveToday none ⟨7, none, none⟩ (.loaded [⟨1, true⟩]) = .tau ⟨7, none, none⟩ ∧
      readiness 7 (.loaded [⟨1, true⟩]) = .notOffered := by
  decide

end NewChatExecution

#print axioms NewChatExecution.fallback_offered
#print axioms NewChatExecution.fallback_exists
#print axioms NewChatExecution.acp_continuity
#print axioms NewChatExecution.acp_default_kept
#print axioms NewChatExecution.acp_unknown_kept
#print axioms NewChatExecution.acp_listed_kept
#print axioms NewChatExecution.acp_stale_heals
#print axioms NewChatExecution.healAcp_keeps_rest
#print axioms NewChatExecution.healAcp_sendable
#print axioms NewChatExecution.healAcp_idempotent
#print axioms NewChatExecution.healAcp_unknown
#print axioms NewChatExecution.sendable_acp
#print axioms NewChatExecution.tau_continuity
#print axioms NewChatExecution.loading_keeps
#print axioms NewChatExecution.unavailable_keeps
#print axioms NewChatExecution.legacy_fallback
#print axioms NewChatExecution.heal_keeps_host_effort
#print axioms NewChatExecution.heal_offered
#print axioms NewChatExecution.startable_default
#print axioms NewChatExecution.heal_idempotent
#print axioms NewChatExecution.resolve_idempotent
#print axioms NewChatExecution.today_drops_acp_continuity
#print axioms NewChatExecution.today_keeps_unstartable_model
#print axioms NewChatExecution.preR10_sends_withdrawn_model
