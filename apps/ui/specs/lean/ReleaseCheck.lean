/-!
ReleaseCheck — what the count of release checks makes of a number, and how often it may send
(`apps/ui/app/utils/release-check-rules.ts`).

A value is put in a bucket by the number of edges it is over. Values and edges are compared by size only, so whole numbers
stand for them, and the doubles of the TypeScript compare the same; `none` stands for a value that is no number. An
allowance is a start and how many events were sent since. Times are whole milliseconds here; the TypeScript only
subtracts and compares them. It is checked against this model through the goldens `TableWaitOracle.lean` writes
(`release-check-rules.differential.test.ts`). That the clock does not run backwards is assumed, and that the check's
result, its size and the time of a step are gathered rightly is the caller's part and not modelled.

The runner takes the theorems of one directory from one namespace, which is why this one is `TableWait`.
-/
namespace TableWait

/-- Whether a value is over an edge. One that is no number is over every edge. -/
def isOver (v : Option Nat) (edge : Nat) : Bool :=
  match v with
  | none => true
  | some n => decide (edge < n)

/-- The bucket of a value: how many edges it is over. -/
def bucketOf (edges : List Nat) (v : Option Nat) : Nat := (edges.filter (isOver v)).length

/-- There is a bucket for every value: one more than there are edges. -/
theorem bucket_within (edges : List Nat) (v : Option Nat) : bucketOf edges v ≤ edges.length :=
  List.length_filter_le _ _

/-- A value that is no number is in the last bucket, never in a small one. -/
theorem no_number_is_last (edges : List Nat) : bucketOf edges none = edges.length := by
  have all_ : edges.filter (isOver none) = edges := List.filter_eq_self.2 (fun _ _ => rfl)
  simp [bucketOf, all_]

/-- A larger value is never in a smaller bucket. -/
theorem bucket_monotone (edges : List Nat) (a b : Nat) (h : a ≤ b) :
    bucketOf edges (some a) ≤ bucketOf edges (some b) := by
  simp only [bucketOf, ← List.countP_eq_length_filter]
  refine List.countP_mono_left fun e _ he => ?_
  simp only [isOver, decide_eq_true_eq] at he ⊢
  omega

/-- With rising edges the bucket says all there is to say: a value is over just the edges before its bucket. -/
theorem bucket_exact (edges : List Nat) (sorted : edges.Pairwise (· < ·)) (v k : Nat) (hk : k < edges.length) :
    edges[k] < v ↔ k < bucketOf edges (some v) := by
  induction edges generalizing k with
  | nil => simp at hk
  | cons e es ih =>
    obtain ⟨first, rest⟩ := List.pairwise_cons.1 sorted
    by_cases he : e < v
    · have count : bucketOf (e :: es) (some v) = bucketOf es (some v) + 1 := by simp [bucketOf, isOver, he]
      cases k with
      | zero => simp [count, he]
      | succ k =>
        have hk' : k < es.length := by simpa using hk
        simp only [List.getElem_cons_succ, count, Nat.add_lt_add_iff_right]
        exact ih rest k hk'
    · have none_ : bucketOf (e :: es) (some v) = 0 := by
        simp only [bucketOf, List.length_eq_zero_iff, List.filter_eq_nil_iff, isOver, decide_eq_true_eq]
        intro a ha
        rcases List.mem_cons.1 ha with rfl | ha
        · exact he
        · have := first a ha; omega
      rw [none_]
      cases k with
      | zero => simpa using he
      | succ k =>
        have hk' : k < es.length := by simpa using hk
        have := first es[k] (List.getElem_mem hk')
        simp only [List.getElem_cons_succ]
        omega

/-- What has been sent since `since`. -/
structure Allowance where
  since : Nat
  sent : Nat
  deriving DecidableEq, Repr

/-- The allowance an event at `now` draws on: the one in hand while it lasts, else a new one. -/
def current (window : Nat) (a : Option Allowance) (now : Nat) : Allowance :=
  match a with
  | none => ⟨now, 0⟩
  | some a => if window ≤ now - a.since then ⟨now, 0⟩ else a

/-- One event: the allowance after it, and whether it may be sent. -/
def spend (window limit : Nat) (a : Option Allowance) (now : Nat) : Allowance × Bool :=
  let c := current window a now
  if c.sent < limit then (⟨c.since, c.sent + 1⟩, true) else (c, false)

/-- How many of some events are sent. -/
def sentOf (window limit : Nat) (a : Option Allowance) : List Nat → Nat
  | [] => 0
  | t :: ts =>
    (if (spend window limit a t).2 then 1 else 0) + sentOf window limit (some (spend window limit a t).1) ts

/-- The first event is sent, and so is the first one after an allowance has lasted its time. -/
theorem first_is_sent (window limit : Nat) (h : 0 < limit) (now : Nat) : (spend window limit none now).2 = true := by
  simp [spend, current, h]

theorem starts_anew (window limit : Nat) (h : 0 < limit) (a : Allowance) (now : Nat) (past : a.since + window ≤ now) :
    (spend window limit (some a) now).2 = true := by
  have : window ≤ now - a.since := by omega
  simp [spend, current, this, h]

/--
While an allowance lasts, just so many events are sent as it has left: never more than the limit, and none is held back
before that.
-/
theorem sent_while_it_lasts (window limit : Nat) (ts : List Nat) (a : Allowance) (full : a.sent ≤ limit)
    (lasts : ∀ t ∈ ts, t - a.since < window) :
    sentOf window limit (some a) ts = min (limit - a.sent) ts.length := by
  induction ts generalizing a with
  | nil => simp [sentOf]
  | cons t ts ih =>
    have now_ : ¬ window ≤ t - a.since := by have := lasts t (by simp); omega
    have rest : ∀ u ∈ ts, u - a.since < window := fun u hu => lasts u (by simp [hu])
    by_cases hs : a.sent < limit
    · have next : spend window limit (some a) t = (⟨a.since, a.sent + 1⟩, true) := by simp [spend, current, now_, hs]
      have := ih ⟨a.since, a.sent + 1⟩ (Nat.succ_le_of_lt hs) rest
      simp only [sentOf, next, this, List.length_cons, ite_true]
      omega
    · have next : spend window limit (some a) t = (a, false) := by simp [spend, current, now_, hs]
      have := ih a full rest
      simp only [sentOf, next, this, List.length_cons]
      simp
      omega

end TableWait

#print axioms TableWait.bucket_within
#print axioms TableWait.no_number_is_last
#print axioms TableWait.bucket_monotone
#print axioms TableWait.bucket_exact
#print axioms TableWait.first_is_sent
#print axioms TableWait.starts_anew
#print axioms TableWait.sent_while_it_lasts
