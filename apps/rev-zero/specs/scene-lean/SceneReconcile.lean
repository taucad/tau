import Scene

/-!
# SceneReconcile: the fewest changes to what is on screen

What is presented (RealityKit entities, slots of the Metal instance buffer) is a finite map from an item key to
what is drawn for it. A key is an item, or one field of an item (its mesh, its placement, its material), so the
same theorems hold at either grain. Moving the screen from one map to another is a list of patches, each of
which touches one key.

* P1 `diff_exact`    applying `diff old new` to `old` gives `new`;
* P2 `diff_length`   it has exactly one patch per key whose value differs;
* P3 `patch_lower_bound` no list of patches that turns `old` into `new` is shorter;
* P4 `diff_minimum`  so `diff` is a least list of patches, and it is empty when nothing differs (`diff_same`);
* P1 also holds over part of the keys (`diff_exact_on`): keys that cannot have changed are not looked at.
-/
namespace Scene

/-- What is on screen: item key to drawn value. The first entry for a key counts. -/
abbrev Shown := List (Key × Val)

def get (s : Shown) (k : Key) : Option Val := s.lookup k

inductive Patch where
  /-- Insert the item or replace its value. -/
  | set (k : Key) (v : Val)
  | remove (k : Key)
  deriving DecidableEq, Repr

def without (s : Shown) (k : Key) : Shown := s.filter (fun p => p.1 != k)

def applyOne : Patch → Shown → Shown
  | .set k v, s => (k, v) :: without s k
  | .remove k, s => without s k

def applyAll (ps : List Patch) (s : Shown) : Shown := ps.foldl (fun s p => applyOne p s) s

def patchKey : Patch → Key
  | .set k _ => k
  | .remove k => k

theorem get_cons (k : Key) (v : Val) (s : Shown) (j : Key) :
    get ((k, v) :: s) j = if j = k then some v else get s j := by
  by_cases h : j = k
  · subst h; simp [get, List.lookup]
  · have : (j == k) = false := by simp [h]
    simp [get, List.lookup, this, h]

theorem get_without (s : Shown) (k j : Key) : get (without s k) j = if j = k then none else get s j := by
  induction s with
  | nil => simp [get, without]
  | cons p s ih =>
    obtain ⟨a, b⟩ := p
    by_cases hak : a = k
    · subst hak
      have : without ((a, b) :: s) a = without s a := by simp [without]
      rw [this, ih, get_cons]
      by_cases hj : j = a <;> simp [hj]
    · have : without ((a, b) :: s) k = (a, b) :: without s k := by simp [without, hak]
      rw [this, get_cons, get_cons, ih]
      by_cases hj : j = k
      · subst hj
        have : j ≠ a := fun e => hak e.symm
        simp [this]
      · simp [hj]

/-- A patch changes the value of its own key and no other. -/
theorem get_applyOne (p : Patch) (s : Shown) (j : Key) (h : j ≠ patchKey p) : get (applyOne p s) j = get s j := by
  cases p with
  | set k v => simp only [applyOne, patchKey] at *; rw [get_cons, get_without]; simp [h]
  | remove k => simp only [applyOne, patchKey] at *; rw [get_without]; simp [h]

theorem get_applyOne_set (k : Key) (v : Val) (s : Shown) : get (applyOne (.set k v) s) k = some v := by
  simp [applyOne, get_cons]

theorem get_applyOne_remove (k : Key) (s : Shown) : get (applyOne (.remove k) s) k = none := by
  simp [applyOne, get_without]

/-- The patch one key needs, if any. -/
def diffKey (old new : Shown) (k : Key) : List Patch :=
  match get new k with
  | some v => if get old k = some v then [] else [.set k v]
  | none => if get old k = none then [] else [.remove k]

/-- The patches that turn `old` into `new`, over the keys `ks`. -/
def diff (old new : Shown) : List Key → List Patch
  | [] => []
  | k :: ks => diffKey old new k ++ diff old new ks

theorem applyAll_append (ps qs : List Patch) (s : Shown) :
    applyAll (ps ++ qs) s = applyAll qs (applyAll ps s) := by
  simp [applyAll, List.foldl_append]

theorem get_diffKey (old new s : Shown) (k j : Key) (hs : get s k = get old k) :
    get (applyAll (diffKey old new k) s) j = if j = k then get new k else get s j := by
  unfold diffKey
  cases hn : get new k with
  | some v =>
    by_cases ho : get old k = some v
    · simp only [ho, ↓reduceIte, applyAll, List.foldl_nil]
      by_cases hj : j = k
      · subst hj; simp [hs, ho]
      · simp [hj]
    · simp only [ho, ↓reduceIte, applyAll, List.foldl_cons, List.foldl_nil]
      by_cases hj : j = k
      · subst hj; simp [get_applyOne_set]
      · rw [get_applyOne _ _ _ (by simpa [patchKey] using hj)]; simp [hj]
  | none =>
    by_cases ho : get old k = none
    · simp only [ho, ↓reduceIte, applyAll, List.foldl_nil]
      by_cases hj : j = k
      · subst hj; simp [hs, ho]
      · simp [hj]
    · simp only [ho, ↓reduceIte, applyAll, List.foldl_cons, List.foldl_nil]
      by_cases hj : j = k
      · subst hj; simp [get_applyOne_remove]
      · rw [get_applyOne _ _ _ (by simpa [patchKey] using hj)]; simp [hj]

theorem get_diff (old new : Shown) : ∀ (ks : List Key), ks.Nodup → ∀ (s : Shown),
    (∀ j ∈ ks, get s j = get old j) → ∀ j, get (applyAll (diff old new ks) s) j =
      if j ∈ ks then get new j else get s j := by
  intro ks
  induction ks with
  | nil => intro _ s _ j; simp [diff, applyAll]
  | cons k ks ih =>
    intro hnd s hs j
    have hnd' := List.nodup_cons.mp hnd
    simp only [diff]
    rw [applyAll_append]
    have h1 := get_diffKey old new s k
    have hs1 : ∀ i ∈ ks, get (applyAll (diffKey old new k) s) i = get old i := by
      intro i hi
      have hik : i ≠ k := fun e => hnd'.1 (e ▸ hi)
      rw [h1 i (hs k (by simp))]
      simp [hik, hs i (List.mem_cons_of_mem _ hi)]
    rw [ih hnd'.2 _ hs1 j]
    by_cases hjks : j ∈ ks
    · simp [hjks]
    · rw [h1 j (hs k (by simp))]
      by_cases hjk : j = k
      · subst hjk; simp
      · simp [hjks, hjk]

/-- **P1 The patches are exact.** Over a list of distinct keys that covers both maps, applying `diff old new`
to `old` gives `new` at every key. -/
theorem diff_exact (old new : Shown) (ks : List Key) (hnd : ks.Nodup)
    (hcover : ∀ j, j ∉ ks → get old j = none ∧ get new j = none) (j : Key) :
    get (applyAll (diff old new ks) old) j = get new j := by
  rw [get_diff old new ks hnd old (fun _ _ => rfl) j]
  by_cases hj : j ∈ ks
  · simp [hj]
  · simp [hj, (hcover j hj).1, (hcover j hj).2]

/-- **P1 on part of the keys.** When every key outside `ks` already has the same value in both maps, patching
only the keys of `ks` gives `new` at every key. So the keys that cannot have changed need not be looked at. -/
theorem diff_exact_on (old new : Shown) (ks : List Key) (hnd : ks.Nodup)
    (hsame : ∀ j, j ∉ ks → get old j = get new j) (j : Key) :
    get (applyAll (diff old new ks) old) j = get new j := by
  rw [get_diff old new ks hnd old (fun _ _ => rfl) j]
  by_cases hj : j ∈ ks
  · simp [hj]
  · simp [hj, hsame j hj]

/-- Does key `k` differ between two maps? -/
def differs (a b : Shown) (k : Key) : Bool := get a k != get b k

theorem diffKey_length (old new : Shown) (k : Key) :
    (diffKey old new k).length = if differs old new k then 1 else 0 := by
  unfold diffKey differs
  cases hn : get new k with
  | some v => by_cases ho : get old k = some v <;> simp [ho]
  | none => by_cases ho : get old k = none <;> simp [ho]

/-- **P2 One patch per key that differs**, and none for a key that does not. -/
theorem diff_length (old new : Shown) (ks : List Key) :
    (diff old new ks).length = ks.countP (differs old new) := by
  induction ks with
  | nil => simp [diff]
  | cons k ks ih =>
    simp only [diff, List.length_append, diffKey_length, ih, List.countP_cons]
    omega

/-- Nothing differs, nothing is patched. -/
theorem diff_same (s : Shown) (ks : List Key) : diff s s ks = [] := by
  have h : (diff s s ks).length = 0 := by
    rw [diff_length]
    apply List.countP_eq_zero.mpr
    intro k _
    simp [differs]
  exact List.length_eq_zero_iff.mp h

theorem countP_le_one {ks : List Key} (hnd : ks.Nodup) {P : Key → Bool} {k0 : Key}
    (h : ∀ k ∈ ks, P k = true → k = k0) : ks.countP P ≤ 1 := by
  induction ks with
  | nil => simp
  | cons k ks ih =>
    have hnd' := List.nodup_cons.mp hnd
    rw [List.countP_cons]
    by_cases hp : P k = true
    · have hk := h k (by simp) hp
      have : ks.countP P = 0 := by
        apply List.countP_eq_zero.mpr
        intro k' hk' hp'
        have := h k' (List.mem_cons_of_mem _ hk') hp'
        exact hnd'.1 (by rw [hk, ← this]; exact hk')
      simp [hp, this]
    · have := ih hnd'.2 (fun k' hk' => h k' (List.mem_cons_of_mem _ hk'))
      simp [hp, this]

theorem countP_triangle (a b c : Shown) (ks : List Key) :
    ks.countP (differs a c) ≤ ks.countP (differs a b) + ks.countP (differs b c) := by
  induction ks with
  | nil => simp
  | cons k ks ih =>
    simp only [List.countP_cons]
    have : (if differs a c k = true then 1 else 0) ≤
        (if differs a b k = true then 1 else 0) + (if differs b c k = true then 1 else 0) := by
      unfold differs
      by_cases h1 : get a k = get b k
      · by_cases h2 : get b k = get c k
        · simp [h1, h2]
        · simp [h1, h2]
      · by_cases h3 : get a k = get c k <;> simp [h1, h3]
    omega

theorem applyAll_changes (ks : List Key) (hnd : ks.Nodup) :
    ∀ (ps : List Patch) (s : Shown), ks.countP (differs (applyAll ps s) s) ≤ ps.length := by
  intro ps
  induction ps with
  | nil =>
    intro s
    have : ks.countP (differs (applyAll [] s) s) = 0 := by
      apply List.countP_eq_zero.mpr
      intro k _
      simp [differs, applyAll]
    omega
  | cons p ps ih =>
    intro s
    have h1 : applyAll (p :: ps) s = applyAll ps (applyOne p s) := by simp [applyAll]
    rw [h1]
    have htri := countP_triangle (applyAll ps (applyOne p s)) (applyOne p s) s ks
    have hone : ks.countP (differs (applyOne p s) s) ≤ 1 := by
      apply countP_le_one hnd (k0 := patchKey p)
      intro k _ hd
      apply Classical.byContradiction
      intro hne
      have := get_applyOne p s k hne
      simp [differs, this] at hd
    have := ih (applyOne p s)
    simp only [List.length_cons]
    omega

/-- **P3 No shorter list of patches exists.** Any patches that turn `old` into `new` number at least the keys
that differ. -/
theorem patch_lower_bound (old new : Shown) (ks : List Key) (hnd : ks.Nodup) (ps : List Patch)
    (h : ∀ j, get (applyAll ps old) j = get new j) : ks.countP (differs old new) ≤ ps.length := by
  have h1 := applyAll_changes ks hnd ps old
  have h2 : ks.countP (differs old new) = ks.countP (differs (applyAll ps old) old) := by
    apply List.countP_congr
    intro k _
    simp only [differs, h k]
    constructor
    · intro hd; simpa [bne_iff_ne, ne_comm] using hd
    · intro hd; simpa [bne_iff_ne, ne_comm] using hd
  omega

/-- **P4 The diff is a least list of patches.** -/
theorem diff_minimum (old new : Shown) (ks : List Key) (hnd : ks.Nodup) (ps : List Patch)
    (h : ∀ j, get (applyAll ps old) j = get new j) : (diff old new ks).length ≤ ps.length := by
  rw [diff_length]
  exact patch_lower_bound old new ks hnd ps h

end Scene

/-! ## Axiom audit (generated by audit.py) -/
#print axioms Scene.get_cons
#print axioms Scene.get_without
#print axioms Scene.get_applyOne
#print axioms Scene.get_applyOne_set
#print axioms Scene.get_applyOne_remove
#print axioms Scene.applyAll_append
#print axioms Scene.get_diffKey
#print axioms Scene.get_diff
#print axioms Scene.diff_exact
#print axioms Scene.diff_exact_on
#print axioms Scene.diffKey_length
#print axioms Scene.diff_length
#print axioms Scene.diff_same
#print axioms Scene.countP_le_one
#print axioms Scene.countP_triangle
#print axioms Scene.applyAll_changes
#print axioms Scene.patch_lower_bound
#print axioms Scene.diff_minimum
