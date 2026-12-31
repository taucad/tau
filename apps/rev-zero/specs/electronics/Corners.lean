/-!
# Why the corners are enough

The code is `core/src/electronics/study.rs`. It works out an island of a circuit at rest with each of its ranges at its
least and at its most, and says of the volts and amperes between that they lie within. Here is why that holds, for an
island of any size with any number of ranges, and why an answer is the only one.

At rest an island is made of three laws: ohms, a difference of volts that is given (a source, a regulator's output, a diode
that conducts), and amperes that are given. A held metal is a difference that is given over the ground, and a source with
ohms inside is two laws with a metal between them. Numbers are exact fractions, and ohms may be nought.
-/
namespace Islands

/-! ## Sums -/

def sumTo : Nat → (Nat → Rat) → Rat
  | 0, _ => 0
  | n + 1, f => sumTo n f + f n

theorem sumTo_same (n : Nat) (f g : Nat → Rat) (h : ∀ p, p < n → f p = g p) : sumTo n f = sumTo n g := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sumTo]; rw [ih (fun p hp => h p (by omega)), h n (by omega)]

theorem sumTo_mix (n : Nat) (a b : Rat) (f g : Nat → Rat) :
    sumTo n (fun p => a * f p + b * g p) = a * sumTo n f + b * sumTo n g := by
  induction n with
  | zero => simp only [sumTo]; grind
  | succ n ih => simp only [sumTo, ih]; grind

theorem sumTo_zero (n : Nat) (f : Nat → Rat) (h : ∀ p, p < n → f p = 0) : sumTo n f = 0 := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sumTo]; rw [ih (fun p hp => h p (by omega)), h n (by omega)]; grind

theorem sumTo_swap (n m : Nat) (f : Nat → Nat → Rat) :
    sumTo n (fun p => sumTo m (fun k => f p k)) = sumTo m (fun k => sumTo n (fun p => f p k)) := by
  induction n with
  | zero => simp only [sumTo]; rw [sumTo_zero m _ (fun _ _ => rfl)]
  | succ n ih =>
    simp only [sumTo, ih]
    have := sumTo_mix m 1 1 (fun k => sumTo n (fun p => f p k)) (fun k => f n k)
    rw [show (fun k => sumTo n (fun p => f p k) + f n k)
      = (fun k => 1 * sumTo n (fun p => f p k) + 1 * f n k) from funext fun k => by grind, this]
    grind

theorem sumTo_pick (n q : Nat) (hq : q < n) (v : Nat → Rat) : sumTo n (fun p => v p * (if p = q then 1 else 0)) = v q := by
  induction n with
  | zero => omega
  | succ n ih =>
    simp only [sumTo]
    by_cases h : q = n
    · subst h
      rw [sumTo_zero q _ (fun p hp => by have : p ≠ q := by omega
                                         simp only [this, ite_false]; grind)]
      simp only [ite_true]; grind
    · have : n ≠ q := by omega
      rw [ih (by omega)]; simp only [this, ite_false]; grind

/-- A sum of what is never below nought, that is nought, has nothing in it. -/
theorem sumTo_none (n : Nat) (f : Nat → Rat) (up : ∀ p, p < n → 0 ≤ f p) (none : sumTo n f = 0) : ∀ p, p < n → f p = 0 := by
  have sums : ∀ n, (∀ p, p < n → 0 ≤ f p) → 0 ≤ sumTo n f := by
    intro n up
    induction n with
    | zero => simp only [sumTo]; grind
    | succ n ih => simp only [sumTo]; have := ih (fun p hp => up p (by omega)); have := up n (by omega); grind
  induction n with
  | zero => intro p hp; omega
  | succ n ih =>
    simp only [sumTo] at none
    have a := sums n (fun p hp => up p (by omega))
    have b := up n (by omega)
    intro p hp
    by_cases h : p = n
    · subst h; grind
    · exact ih (fun p hp => up p (by omega)) (by grind) p (by omega)

/-- Of a sum that is nought, in which only one may be below nought, that one is not above it. -/
theorem sumTo_rest (n : Nat) (f : Nat → Rat) (k : Nat) (hk : k < n) (up : ∀ p, p < n → p ≠ k → 0 ≤ f p) (none : sumTo n f = 0) :
    f k ≤ 0 := by
  have sums : ∀ n, (∀ p, p < n → p ≠ k → 0 ≤ f p) → (if k < n then f k else 0) ≤ sumTo n f := by
    intro n up
    induction n with
    | zero => simp [sumTo]
    | succ n ih =>
      have := ih (fun p hp no => up p (by omega) no)
      simp only [sumTo]
      by_cases h : k = n
      · subst h; simp only [Nat.lt_irrefl, ite_false] at this; simp only [Nat.lt_succ_self, ite_true]; grind
      · have g := up n (by omega) (fun e => h e.symm)
        by_cases l : k < n
        · have l' : k < n + 1 := by omega
          simp only [l, l', ite_true] at this ⊢; grind
        · have l' : ¬ k < n + 1 := by omega
          simp only [l, l', ite_false] at this ⊢; grind
  have := sums n up
  simp only [hk, ite_true] at this; grind

theorem share {x y : Rat} (h0 : 0 ≤ x) (h1 : x ≤ y) (pos : 0 < y) : 0 ≤ x / y ∧ x / y ≤ 1 ∧ x / y * y = x := by
  have e : x / y * y = x := Rat.div_mul_cancel (by grind)
  refine ⟨?_, ?_, e⟩ <;> apply Classical.byContradiction <;> intro no
  · have := Rat.mul_pos (show 0 < -(x / y) by grind) pos; grind
  · have := Rat.mul_pos (show 0 < x / y - 1 by grind) pos; grind

/-- Two numbers of one sign have shares that weigh them alike. -/
theorem shares {a b : Rat} (h : 0 ≤ a * b) : ∃ s, 0 ≤ s ∧ s ≤ 1 ∧ (1 - s) * a = s * b := by
  have up : ∀ a b : Rat, 0 ≤ a → 0 ≤ b → ∃ s, 0 ≤ s ∧ s ≤ 1 ∧ (1 - s) * a = s * b := by
    intro a b ha hb
    by_cases z : a + b = 0
    · exact ⟨0, by grind, by grind, by grind⟩
    · have pos : 0 < a + b := by grind
      obtain ⟨h0, h1, e⟩ := share ha (show a ≤ a + b by grind) pos
      exact ⟨a / (a + b), h0, h1, by grind⟩
  by_cases ha : 0 ≤ a
  · by_cases hb : 0 ≤ b
    · exact up a b ha hb
    · by_cases z : a = 0
      · exact ⟨0, by grind, by grind, by grind⟩
      · have := Rat.mul_pos (show 0 < a by grind) (show 0 < -b by grind); grind
  · by_cases hb : 0 < b
    · have := Rat.mul_pos (show 0 < -a by grind) hb; grind
    · obtain ⟨s, h0, h1, e⟩ := up (-a) (-b) (by grind) (by grind)
      exact ⟨s, h0, h1, by grind⟩

/-! ## An island at rest -/

inductive What
  | Ohms
  | Gap
  | Flows
deriving DecidableEq

/-- `metals` metals, of which nought is the ground, and `laws` laws between them. The number of each law stands apart. -/
structure Island where
  metals : Nat
  laws : Nat
  one : Nat → Nat
  other : Nat → Nat
  what : Nat → What
  within : ∀ k, k < laws → one k < metals ∧ other k < metals
  ground : 0 < metals

/-- Volts of each metal, and amperes through each law from its first end to its second. -/
structure State where
  volts : Nat → Rat
  amps : Nat → Rat

variable (c : Island)

/-- The volts from a law's second end up to its first. -/
def across (s : State) (k : Nat) : Rat := s.volts (c.one k) - s.volts (c.other k)

/-- What a law says, with the number `x`. -/
def Obeys (w : What) (x u i : Rat) : Prop :=
  match w with
  | .Ohms => u = x * i
  | .Gap => u = x
  | .Flows => i = x

/-- What leaves a metal through all laws. -/
def leaves (i : Nat → Rat) (p : Nat) : Rat :=
  sumTo c.laws (fun k => i k * ((if p = c.one k then 1 else 0) - (if p = c.other k then 1 else 0)))

/-- An answer: each law is kept, and as much comes into each metal but the ground as goes out. -/
structure Solves (x : Nat → Rat) (s : State) : Prop where
  ground : s.volts 0 = 0
  obeys : ∀ k, k < c.laws → Obeys (c.what k) (x k) (across c s k) (s.amps k)
  cancel : ∀ p, 0 < p → p < c.metals → leaves c s.amps p = 0

/-- No ohms are below nought. -/
def Fair (x : Nat → Rat) : Prop := ∀ k, k < c.laws → c.what k = .Ohms → 0 ≤ x k

/-- So much of one state and so much of another. -/
def mix (a : Rat) (s : State) (b : Rat) (t : State) : State where
  volts p := a * s.volts p + b * t.volts p
  amps k := a * s.amps k + b * t.amps k

theorem leaves_mix (a b : Rat) (s t : State) (p : Nat) :
    leaves c (mix a s b t).amps p = a * leaves c s.amps p + b * leaves c t.amps p := by
  unfold leaves
  rw [← sumTo_mix]
  exact sumTo_same _ _ _ (fun k _ => by simp only [mix]; grind)

theorem across_mix (a b : Rat) (s t : State) (k : Nat) : across c (mix a s b t) k = a * across c s k + b * across c t k := by
  simp only [across, mix]; grind

/-- **What all laws take up together is nothing,** for volts and amperes that need not belong to each other. -/
theorem nothing_is_left (s : State) (ground : s.volts 0 = 0) (cancel : ∀ p, 0 < p → p < c.metals → leaves c s.amps p = 0) :
    sumTo c.laws (fun k => s.amps k * across c s k) = 0 := by
  have by_metal : sumTo c.metals (fun p => s.volts p * leaves c s.amps p) = 0 := by
    apply sumTo_zero
    intro p hp
    by_cases h : p = 0
    · subst h; rw [ground]; grind
    · rw [cancel p (by omega) hp]; grind
  rw [← by_metal]
  have inner : ∀ p, s.volts p * leaves c s.amps p
      = sumTo c.laws (fun k => s.volts p * (s.amps k * ((if p = c.one k then 1 else 0) - (if p = c.other k then 1 else 0)))) := by
    intro p
    have := sumTo_mix c.laws (s.volts p) 0
      (fun k => s.amps k * ((if p = c.one k then 1 else 0) - (if p = c.other k then 1 else 0))) (fun _ => 0)
    unfold leaves
    rw [show s.volts p * sumTo c.laws (fun k => s.amps k * ((if p = c.one k then 1 else 0) - (if p = c.other k then 1 else 0)))
      = s.volts p * sumTo c.laws (fun k => s.amps k * ((if p = c.one k then 1 else 0) - (if p = c.other k then 1 else 0)))
        + 0 * sumTo c.laws (fun _ => 0) by grind, ← this]
    exact sumTo_same _ _ _ (fun k _ => by grind)
  rw [sumTo_same _ _ _ (fun p _ => inner p), sumTo_swap]
  apply sumTo_same
  intro k hk
  obtain ⟨h1, h2⟩ := c.within k hk
  have a := sumTo_pick c.metals (c.one k) h1 s.volts
  have b := sumTo_pick c.metals (c.other k) h2 s.volts
  have m := sumTo_mix c.metals (s.amps k) (-s.amps k) (fun p => s.volts p * (if p = c.one k then 1 else 0))
    (fun p => s.volts p * (if p = c.other k then 1 else 0))
  rw [a, b] at m
  simp only [across]
  rw [show s.amps k * (s.volts (c.one k) - s.volts (c.other k)) = s.amps k * s.volts (c.one k) + -s.amps k * s.volts (c.other k) by grind,
    ← m]
  exact sumTo_same _ _ _ (fun p _ => by grind)

theorem square (x : Rat) : 0 ≤ x * x := by
  by_cases h : 0 ≤ x
  · exact Rat.mul_nonneg h h
  · have := Rat.mul_nonneg (show 0 ≤ -x by grind) (show 0 ≤ -x by grind); grind

theorem none_of_square {x : Rat} (h : x * x = 0) : x = 0 := by
  rcases Rat.mul_eq_zero.1 h with h | h <;> exact h

/-! ## One answer -/

/-- What two answers differ by takes up nothing in any law, whatever else the laws are, as long as each lets more through for
more volts. -/
theorem no_law_differs {s t : State} (g1 : s.volts 0 = 0) (g2 : t.volts 0 = 0)
    (c1 : ∀ p, 0 < p → p < c.metals → leaves c s.amps p = 0) (c2 : ∀ p, 0 < p → p < c.metals → leaves c t.amps p = 0)
    (rising : ∀ k, k < c.laws → 0 ≤ (s.amps k - t.amps k) * (across c s k - across c t k)) :
    ∀ k, k < c.laws → (s.amps k - t.amps k) * (across c s k - across c t k) = 0 := by
  have none := nothing_is_left c (mix 1 s (-1) t) (by simp only [mix]; grind)
    (fun p h0 hp => by rw [leaves_mix, c1 p h0 hp, c2 p h0 hp]; grind)
  rw [sumTo_same _ _ (fun k => (s.amps k - t.amps k) * (across c s k - across c t k))
    (fun k _ => by rw [across_mix]; simp only [mix]; grind)] at none
  exact sumTo_none _ _ rising none

/-- For the three laws: the volts across ohms and across a given difference are the same in two answers, and so are the
amperes through ohms above nought. -/
theorem same_in_two {x : Nat → Rat} (fair : Fair c x) {s t : State} (hs : Solves c x s) (ht : Solves c x t) :
    ∀ k, k < c.laws → match c.what k with
      | .Ohms => across c s k = across c t k ∧ (s.amps k = t.amps k ∨ x k = 0)
      | .Gap => across c s k = across c t k
      | .Flows => s.amps k = t.amps k := by
  have term := no_law_differs c hs.ground ht.ground hs.cancel ht.cancel (fun k hk => by
    have a := hs.obeys k hk
    have b := ht.obeys k hk
    cases w : c.what k <;> rw [w] at a b <;> simp only [Obeys] at a b
    · have := Rat.mul_nonneg (fair k hk w) (square (s.amps k - t.amps k)); rw [a, b]; grind
    · rw [a, b]; grind
    · rw [a, b]; grind)
  intro k hk
  have z := term k hk
  have a := hs.obeys k hk
  have b := ht.obeys k hk
  cases w : c.what k <;> rw [w] at a b <;> simp only [Obeys] at a b <;> simp only
  · rw [a, b] at z
    have : x k * ((s.amps k - t.amps k) * (s.amps k - t.amps k)) = 0 := by grind
    rcases Rat.mul_eq_zero.1 this with h | h
    · exact ⟨by rw [a, b, h]; grind, Or.inr h⟩
    · have := none_of_square h
      have e : s.amps k = t.amps k := by grind
      exact ⟨by rw [a, b, e], Or.inl e⟩
  · rw [a, b]
  · rw [a, b]

/-- A metal that ohms and given differences lead to from the ground. -/
inductive Reached : Nat → Prop
  | ground : Reached 0
  | on {k} : k < c.laws → c.what k ≠ .Flows → Reached (c.one k) → Reached (c.other k)
  | back {k} : k < c.laws → c.what k ≠ .Flows → Reached (c.other k) → Reached (c.one k)

/-- **What is held has one answer.** Two answers with the same numbers have the same volts at every metal that something
leads to from the ground. -/
theorem one_answer {x : Nat → Rat} (fair : Fair c x) {s t : State} (hs : Solves c x s) (ht : Solves c x t) {p : Nat}
    (held : Reached c p) : s.volts p = t.volts p := by
  have same : ∀ k, k < c.laws → c.what k ≠ .Flows → across c s k = across c t k := by
    intro k hk no
    have := same_in_two c fair hs ht k hk
    cases w : c.what k <;> rw [w] at this no <;> simp only at this
    · exact this.1
    · exact this
    · exact absurd rfl no
  induction held with
  | ground => rw [hs.ground, ht.ground]
  | on hk no _ ih => have := same _ hk no; simp only [across] at this; grind
  | back hk no _ ih => have := same _ hk no; simp only [across] at this; grind

/-- There is one answer and no other, amperes and all. -/
def One (x : Nat → Rat) : Prop :=
  ∀ s t, Solves c x s → Solves c x t → (∀ p, p < c.metals → s.volts p = t.volts p) ∧ ∀ k, k < c.laws → s.amps k = t.amps k

/-- **Where the least ohms leave one answer, more ohms do too.** So it is enough that the solver found one answer at a
corner where every resistance is at its least. -/
theorem one_inside {lo x : Nat → Rat} (fair : Fair c lo) (order : ∀ k, k < c.laws → c.what k = .Ohms → lo k ≤ x k)
    (one : One c lo) {at_lo : State} (there : Solves c lo at_lo) : One c x := by
  intro s t hs ht
  have fair' : Fair c x := fun k hk w => by have := fair k hk w; have := order k hk w; grind
  have same := same_in_two c fair' hs ht
  let d : State := mix 1 at_lo 1 (mix 1 s (-1) t)
  have solved : Solves c lo d := by
    refine ⟨?_, fun k hk => ?_, fun p h0 hp => ?_⟩
    · simp only [d, mix, there.ground, hs.ground, ht.ground]; grind
    · have o := there.obeys k hk
      have e := same k hk
      have u : across c d k = across c at_lo k + (across c s k - across c t k) := by simp only [d, across_mix]; grind
      have i : d.amps k = at_lo.amps k + (s.amps k - t.amps k) := by simp only [d, mix]; grind
      rw [u, i]
      cases w : c.what k <;> rw [w] at o e <;> simp only [Obeys] at o e ⊢
      · rcases e.2 with h | h
        · rw [o, e.1, h]; grind
        · have a := fair k hk w
          have b := order k hk w
          have : lo k = 0 := by grind
          rw [o, e.1, this]; grind
      · rw [o, e]; grind
      · rw [o, e]; grind
    · simp only [d, leaves_mix, there.cancel p h0 hp, hs.cancel p h0 hp, ht.cancel p h0 hp]; grind
  obtain ⟨v, i⟩ := one _ _ solved there
  refine ⟨fun p hp => ?_, fun k hk => ?_⟩
  · have := v p hp; simp only [d, mix] at this; grind
  · have := i k hk; simp only [d, mix] at this; grind

/-! ## Between two values of one number -/

/-- **Between two values of one number the answer lies between the two answers.** It is so much of the one and the rest of the
other. For a resistance the shares are not those of the ohms, and that they are shares at all is because the current
through it cannot turn round. -/
theorem between {k : Nat} (hk : k < c.laws) {x y z : Nat → Rat} (off : ∀ j, j ≠ k → x j = y j ∧ z j = y j) (h1 : x k ≤ y k) (h2 : y k ≤ z k)
    (fair : Fair c x) {s t : State} (hs : Solves c x s) (ht : Solves c z t) :
    ∃ a, 0 ≤ a ∧ a ≤ 1 ∧ Solves c y (mix (1 - a) s a t) := by
  -- With any shares every law but this one is kept.
  have rest : ∀ a, Obeys (c.what k) (y k) ((1 - a) * across c s k + a * across c t k) ((1 - a) * s.amps k + a * t.amps k) →
      Solves c y (mix (1 - a) s a t) := by
    intro a own
    refine ⟨by simp only [mix, hs.ground, ht.ground]; grind, fun j hj => ?_, fun p h0 hp => ?_⟩
    · by_cases h : j = k
      · subst h; rw [across_mix]; exact own
      · have o1 := hs.obeys j hj
        have o2 := ht.obeys j hj
        obtain ⟨e1, e2⟩ := off j h
        rw [e1] at o1; rw [e2] at o2; rw [across_mix]
        simp only [mix]
        cases w : c.what j <;> rw [w] at o1 o2 <;> simp only [Obeys] at o1 o2 ⊢ <;> rw [o1, o2] <;> grind
    · rw [leaves_mix, hs.cancel p h0 hp, ht.cancel p h0 hp]; grind
  have o1 := hs.obeys k hk
  have o2 := ht.obeys k hk
  -- A number that is given: as far between the two as it is.
  have given : ∀ u v w : Rat, u ≤ v → v ≤ w → ∃ a, 0 ≤ a ∧ a ≤ 1 ∧ (1 - a) * u + a * w = v := by
    intro u v w h1 h2
    by_cases h : u = w
    · exact ⟨0, by grind, by grind, by grind⟩
    · have pos : 0 < w - u := by grind
      obtain ⟨h0, h1, e⟩ := share (show 0 ≤ v - u by grind) (show v - u ≤ w - u by grind) pos
      exact ⟨(v - u) / (w - u), h0, h1, by grind⟩
  cases w : c.what k with
  | Gap =>
    rw [w] at o1 o2; simp only [Obeys] at o1 o2
    obtain ⟨a, a0, a1, e⟩ := given _ _ _ h1 h2
    exact ⟨a, a0, a1, rest a (by rw [w]; simp only [Obeys]; rw [o1, o2, e])⟩
  | Flows =>
    rw [w] at o1 o2; simp only [Obeys] at o1 o2
    obtain ⟨a, a0, a1, e⟩ := given _ _ _ h1 h2
    exact ⟨a, a0, a1, rest a (by rw [w]; simp only [Obeys]; rw [o1, o2, e])⟩
  | Ohms =>
    rw [w] at o1 o2; simp only [Obeys] at o1 o2
    have r0 := fair k hk w
    -- The current does not turn round: all other laws take up what the two answers differ by, so this one does not.
    have way : (s.amps k - t.amps k) * (x k * s.amps k - z k * t.amps k) ≤ 0 := by
      have none := nothing_is_left c (mix 1 s (-1) t) (by simp only [mix, hs.ground, ht.ground]; grind)
        (fun p h0 hp => by rw [leaves_mix, hs.cancel p h0 hp, ht.cancel p h0 hp]; grind)
      have this_one := sumTo_rest _ _ k hk (fun j hj no => by
        show 0 ≤ (mix 1 s (-1) t).amps j * across c (mix 1 s (-1) t) j
        rw [across_mix]; simp only [mix]
        have p1 := hs.obeys j hj
        have p2 := ht.obeys j hj
        obtain ⟨e1, e2⟩ := off j no
        rw [e1] at p1; rw [e2] at p2
        cases v : c.what j <;> rw [v] at p1 p2 <;> simp only [Obeys] at p1 p2
        · have f := fair j hj v; rw [e1] at f
          have := Rat.mul_nonneg f (square (s.amps j - t.amps j)); rw [p1, p2]; grind
        · rw [p1, p2]; grind
        · rw [p1, p2]; grind) none
      simp only [across_mix, o1, o2] at this_one
      simp only [mix] at this_one
      grind
    have same : 0 ≤ ((y k - x k) * s.amps k) * ((z k - y k) * t.amps k) := by
      have p := Rat.mul_nonneg (show 0 ≤ y k - x k by grind) (show 0 ≤ z k - y k by grind)
      by_cases none : x k + z k = 0
      · have : y k - x k = 0 := by grind
        rw [this]; grind
      · have big : 0 ≤ (x k + z k) * (s.amps k * t.amps k) := by
          have a := Rat.mul_nonneg r0 (square (s.amps k))
          have b := Rat.mul_nonneg (show 0 ≤ z k by grind) (square (t.amps k))
          grind
        have : 0 ≤ s.amps k * t.amps k := by
          apply Classical.byContradiction
          intro no
          have := Rat.mul_pos (show 0 < x k + z k by grind) (show 0 < -(s.amps k * t.amps k) by grind)
          grind
        have := Rat.mul_nonneg p this
        grind
    obtain ⟨a, a0, a1, e⟩ := shares same
    exact ⟨a, a0, a1, rest a (by rw [w]; simp only [Obeys]; rw [o1, o2]; grind)⟩

/-! ## A box of numbers -/

/-- What is asked of a state: so much of the volts of each metal and of the amperes through each law. A difference of volts, a
current, and a sum of currents are such. -/
def sees (v i : Nat → Rat) (s : State) : Rat := sumTo c.metals (fun p => v p * s.volts p) + sumTo c.laws (fun k => i k * s.amps k)

theorem sees_mix (v i : Nat → Rat) (a b : Rat) (s t : State) : sees c v i (mix a s b t) = a * sees c v i s + b * sees c v i t := by
  have m := sumTo_mix c.metals a b (fun p => v p * s.volts p) (fun p => v p * t.volts p)
  have l := sumTo_mix c.laws a b (fun k => i k * s.amps k) (fun k => i k * t.amps k)
  unfold sees
  rw [sumTo_same _ _ _ (fun p _ => show v p * (mix a s b t).volts p = a * (v p * s.volts p) + b * (v p * t.volts p) by
        simp only [mix]; grind),
    sumTo_same _ _ _ (fun k _ => show i k * (mix a s b t).amps k = a * (i k * s.amps k) + b * (i k * t.amps k) by
        simp only [mix]; grind), m, l]
  grind

/-- The numbers lie in their ranges. -/
def Within (lo hi x : Nat → Rat) : Prop := ∀ k, k < c.laws → lo k ≤ x k ∧ x k ≤ hi k

/-- Each number is at one end of its range. -/
def Corner (lo hi x : Nat → Rat) : Prop := ∀ k, k < c.laws → x k = lo k ∨ x k = hi k

theorem solves_same {x y : Nat → Rat} (h : ∀ k, k < c.laws → x k = y k) {s : State} (hs : Solves c x s) : Solves c y s :=
  ⟨hs.ground, fun k hk => by rw [← h k hk]; exact hs.obeys k hk, hs.cancel⟩

/-- **What holds at the corners holds everywhere between.** When each corner has an answer and what is asked of it lies within
two numbers, then every state within the ranges has one that does too. -/
theorem at_corners {lo hi : Nat → Rat} (order : ∀ k, k < c.laws → lo k ≤ hi k) (fair : Fair c lo) (v i : Nat → Rat) {least most : Rat}
    (corners : ∀ y, Corner c lo hi y → ∃ s, Solves c y s ∧ least ≤ sees c v i s ∧ sees c v i s ≤ most) {x : Nat → Rat}
    (within : Within c lo hi x) : ∃ s, Solves c x s ∧ least ≤ sees c v i s ∧ sees c v i s ≤ most := by
  -- One number after the other is let go from its ends.
  have step : ∀ n, n ≤ c.laws → ∀ y, Within c lo hi y → (∀ k, n ≤ k → k < c.laws → y k = lo k ∨ y k = hi k) →
      ∃ s, Solves c y s ∧ least ≤ sees c v i s ∧ sees c v i s ≤ most := by
    intro n
    induction n with
    | zero => exact fun _ y _ ends => corners y (fun k hk => ends k (by omega) hk)
    | succ n ih =>
      intro hn y inside ends
      let at_ (e : Rat) : Nat → Rat := fun k => if k = n then e else y k
      have away : ∀ e k, k ≠ n → at_ e k = y k := fun e k h => by simp only [at_, h, ite_false]
      have here : ∀ e, at_ e n = e := fun e => by simp only [at_, ite_true]
      have oh := order n (by omega)
      have go : ∀ e, e = lo n ∨ e = hi n → ∃ s, Solves c (at_ e) s ∧ least ≤ sees c v i s ∧ sees c v i s ≤ most := by
        intro e he
        apply ih (by omega)
        · intro k hk
          by_cases h : k = n
          · subst h; rw [here]; rcases he with h | h <;> rw [h] <;> constructor <;> grind
          · rw [away e k h]; exact inside k hk
        · intro k h1 hk
          by_cases h : k = n
          · subst h; rw [here]; exact he
          · rw [away e k h]; exact ends k (by omega) hk
      obtain ⟨s, hs, s1, s2⟩ := go (lo n) (Or.inl rfl)
      obtain ⟨t, ht, t1, t2⟩ := go (hi n) (Or.inr rfl)
      have fair_at : ∀ e, lo n ≤ e → Fair c (at_ e) := by
        intro e he k hk w
        have f := fair k hk w
        by_cases h : k = n
        · subst h; rw [here]; grind
        · rw [away e k h]; have := (inside k hk).1; grind
      have now := inside n (by omega)
      obtain ⟨a, a0, a1, both⟩ := between c (k := n) (by omega) (x := at_ (lo n)) (y := y) (z := at_ (hi n))
        (fun j h => ⟨away _ j h, away _ j h⟩) (by rw [here]; exact now.1) (by rw [here]; exact now.2)
        (fair_at _ (by grind)) hs ht
      refine ⟨_, both, ?_, ?_⟩ <;> rw [sees_mix]
      · have p := Rat.mul_nonneg (show 0 ≤ 1 - a by grind) (show 0 ≤ sees c v i s - least by grind)
        have q := Rat.mul_nonneg a0 (show 0 ≤ sees c v i t - least by grind)
        grind
      · have p := Rat.mul_nonneg (show 0 ≤ 1 - a by grind) (show 0 ≤ most - sees c v i s by grind)
        have q := Rat.mul_nonneg a0 (show 0 ≤ most - sees c v i t by grind)
        grind
  exact step c.laws (by omega) x within (fun k h1 h2 => by omega)

theorem sees_same (v i : Nat → Rat) {s t : State} (volts : ∀ p, p < c.metals → s.volts p = t.volts p) (amps : ∀ k, k < c.laws → s.amps k = t.amps k) :
    sees c v i s = sees c v i t := by
  unfold sees
  rw [sumTo_same c.metals (fun p => v p * s.volts p) (fun p => v p * t.volts p) (fun p hp => by rw [volts p hp]),
    sumTo_same c.laws (fun k => i k * s.amps k) (fun k => i k * t.amps k) (fun k hk => by rw [amps k hk])]

/-- **Every answer within the ranges lies between the corners.** Where the corner with the least of every range has one answer,
whatever volts, amperes or sums of them are asked of any answer to any numbers within the ranges, are between the least
and the most that the corners gave. -/
theorem corners_are_all {lo hi : Nat → Rat} (order : ∀ k, k < c.laws → lo k ≤ hi k) (fair : Fair c lo) (one : One c lo) (v i : Nat → Rat)
    {least most : Rat} (corners : ∀ y, Corner c lo hi y → ∃ s, Solves c y s ∧ least ≤ sees c v i s ∧ sees c v i s ≤ most)
    {x : Nat → Rat} (within : Within c lo hi x) {s : State} (hs : Solves c x s) : least ≤ sees c v i s ∧ sees c v i s ≤ most := by
  obtain ⟨t, ht, h1, h2⟩ := at_corners c order fair v i corners within
  obtain ⟨l, hl, _⟩ := corners lo (fun _ _ => Or.inl rfl)
  obtain ⟨volts, amps⟩ := one_inside c fair (fun k hk _ => (within k hk).1) one hl s t hs ht
  rw [sees_same c v i volts amps]
  exact ⟨h1, h2⟩

/-! ## Two pins -/

/-- **Seen from two pins an island is two numbers:** the volts with nothing taken, and ohms that are never below nought. `s`
is the answer with nothing taken and `t` with one ampere. Whatever is taken, the volts are the first less the ohms times
that. -/
theorem two_numbers {k : Nat} (hk : k < c.laws) (load : c.what k = .Flows) {x y z : Nat → Rat} (off : ∀ j, j ≠ k → y j = x j ∧ z j = x j)
    (none : y k = 0) (one_ampere : z k = 1) (fair : Fair c x) {s t : State} (hs : Solves c y s) (ht : Solves c z t) (one : One c x)
    {now : State} (h : Solves c x now) :
    across c now k = across c s k - (across c s k - across c t k) * x k ∧ 0 ≤ across c s k - across c t k := by
  have made : Solves c x (mix (1 - x k) s (x k) t) := by
    refine ⟨by simp only [mix, hs.ground, ht.ground]; grind, fun j hj => ?_, fun p h0 hp => ?_⟩
    · have o1 := hs.obeys j hj
      have o2 := ht.obeys j hj
      rw [across_mix]; simp only [mix]
      by_cases e : j = k
      · subst e; rw [load] at o1 o2 ⊢; simp only [Obeys] at o1 o2 ⊢; rw [o1, o2, none, one_ampere]; grind
      · obtain ⟨e1, e2⟩ := off j e
        rw [e1] at o1; rw [e2] at o2
        cases w : c.what j <;> rw [w] at o1 o2 <;> simp only [Obeys] at o1 o2 ⊢ <;> rw [o1, o2] <;> grind
    · rw [leaves_mix, hs.cancel p h0 hp, ht.cancel p h0 hp]; grind
  have volts := (one _ _ h made).1
  have w := c.within k hk
  constructor
  · have : across c now k = across c (mix (1 - x k) s (x k) t) k := by simp only [across]; rw [volts _ w.1, volts _ w.2]
    rw [this, across_mix]; grind
  · have nothing := nothing_is_left c (mix 1 s (-1) t) (by simp only [mix, hs.ground, ht.ground]; grind)
      (fun p h0 hp => by rw [leaves_mix, hs.cancel p h0 hp, ht.cancel p h0 hp]; grind)
    have this_one := sumTo_rest _ _ k hk (fun j hj no => by
      show 0 ≤ (mix 1 s (-1) t).amps j * across c (mix 1 s (-1) t) j
      rw [across_mix]; simp only [mix]
      have p1 := hs.obeys j hj
      have p2 := ht.obeys j hj
      obtain ⟨e1, e2⟩ := off j no
      rw [e1] at p1; rw [e2] at p2
      cases v : c.what j <;> rw [v] at p1 p2 <;> simp only [Obeys] at p1 p2
      · have := Rat.mul_nonneg (fair j hj v) (square (s.amps j - t.amps j)); rw [p1, p2]; grind
      · rw [p1, p2]; grind
      · rw [p1, p2]; grind) nothing
    have a := hs.obeys k hk
    have b := ht.obeys k hk
    rw [load] at a b; simp only [Obeys] at a b
    simp only [across_mix] at this_one
    simp only [mix, a, b, none, one_ampere] at this_one
    grind

/-- **No more power goes into two pins than the square of the open volts over four times the ohms behind them,** whatever is
put between them. -/
theorem power_most {most ohms volts amps : Rat} (h : volts = most - ohms * amps) : 4 * ohms * (volts * amps) ≤ most * most := by
  have := square (most - 2 * (ohms * amps))
  rw [h]; grind

/-! ## What the ranges stand for -/

/-- **A diode that would conduct as its curve says does so within its range, or not at all.** `s` is an answer in which every
law lets more through for more volts, and a diode has the volts and amperes of its rising curve. If one answer has the
diode's volts in the range, no other answer has them elsewhere. So only answers in the range need to be looked at. -/
theorem one_diode {s t : State} (g1 : s.volts 0 = 0) (g2 : t.volts 0 = 0) (c1 : ∀ p, 0 < p → p < c.metals → leaves c s.amps p = 0)
    (c2 : ∀ p, 0 < p → p < c.metals → leaves c t.amps p = 0)
    (rising : ∀ k, k < c.laws → 0 ≤ (s.amps k - t.amps k) * (across c s k - across c t k)) {k : Nat} (hk : k < c.laws)
    {curve : Rat → Rat} (up : ∀ u w, u < w → curve u < curve w) (hs : s.amps k = curve (across c s k)) (ht : t.amps k = curve (across c t k)) :
    across c s k = across c t k := by
  have z := no_law_differs c g1 g2 c1 c2 rising k hk
  rw [hs, ht] at z
  apply Classical.byContradiction
  intro no
  rcases Rat.mul_eq_zero.1 z with h | h
  · rcases (show across c s k < across c t k ∨ across c t k < across c s k by grind) with l | l <;> have := up _ _ l <;> grind
  · grind

/-- **What parts take is within their ranges when nothing could pull a supply below its return.** Each takes at least its
`least` while its first end is above its second, and otherwise anything from nought to its `most`. If each first end is above
in every state in which each part takes anything from nought up, no part takes less than its least. -/
theorem draws_in_full {n : Nat} {taken least most gap : Nat → Rat}
    (law : ∀ j, j < n → 0 ≤ taken j ∧ taken j ≤ most j ∧ (0 < gap j → least j ≤ taken j))
    (wide : (∀ j, j < n → 0 ≤ taken j ∧ taken j ≤ most j) → ∀ j, j < n → 0 < gap j) :
    ∀ j, j < n → least j ≤ taken j ∧ taken j ≤ most j := fun j hj =>
  ⟨(law j hj).2.2 (wide (fun i hi => ⟨(law i hi).1, (law i hi).2.1⟩) j hj), (law j hj).2.1⟩

/-! ## That there is such an island

Five volts behind ten ohms, into ten ohms to the ground: a quarter of an ampere, and the middle at two and a half volts. -/

def divider : Island where
  metals := 3
  laws := 3
  one k := if k = 2 then 2 else 1
  other k := if k = 1 then 2 else 0
  what k := if k = 0 then .Gap else .Ohms
  within k hk := by constructor <;> split <;> omega
  ground := by omega

def fives : Nat → Rat := fun k => if k = 0 then 5 else 10

def settled : State where
  volts p := if p = 1 then 5 else if p = 2 then 5 / 2 else 0
  amps k := if k = 0 then -1 / 4 else 1 / 4

theorem divider_holds : Solves divider fives settled ∧ Fair divider fives ∧ Reached divider 2 := by
  refine ⟨⟨rfl, fun k hk => ?_, fun p h0 hp => ?_⟩, fun k _ w => ?_, ?_⟩
  · have : k = 0 ∨ k = 1 ∨ k = 2 := by have : k < 3 := hk; omega
    rcases this with h | h | h <;> subst h <;> simp [divider, fives, settled, Obeys, across] <;> grind
  · have : p = 1 ∨ p = 2 := by have : p < 3 := hp; omega
    rcases this with h | h <;> subst h <;> simp [divider, settled, leaves, sumTo] <;> grind
  · simp only [divider, fives] at w ⊢; split <;> grind
  · exact .on (c := divider) (k := 1) (by simp [divider]) (by simp [divider])
      (.back (c := divider) (k := 0) (by simp [divider]) (by simp [divider]) .ground)

end Islands

#print axioms Islands.nothing_is_left
#print axioms Islands.no_law_differs
#print axioms Islands.same_in_two
#print axioms Islands.one_answer
#print axioms Islands.one_inside
#print axioms Islands.between
#print axioms Islands.at_corners
#print axioms Islands.corners_are_all
#print axioms Islands.two_numbers
#print axioms Islands.power_most
#print axioms Islands.one_diode
#print axioms Islands.draws_in_full
#print axioms Islands.divider_holds
#print axioms Islands.sumTo_same
#print axioms Islands.sumTo_mix
#print axioms Islands.sumTo_zero
#print axioms Islands.sumTo_swap
#print axioms Islands.sumTo_pick
#print axioms Islands.sumTo_none
#print axioms Islands.sumTo_rest
#print axioms Islands.share
#print axioms Islands.shares
#print axioms Islands.leaves_mix
#print axioms Islands.across_mix
#print axioms Islands.square
#print axioms Islands.none_of_square
#print axioms Islands.sees_mix
#print axioms Islands.solves_same
#print axioms Islands.sees_same
