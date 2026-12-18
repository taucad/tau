---
title: 'Parameter Presentation Policy'
description: 'How a surface shows and edits model parameters: which model it shows, what a row may claim, and how the viewer answers an edit.'
status: active
created: '2026-12-18'
updated: '2026-12-18'
related:
  - docs/research/parameters-pane-rethink.md
  - docs/policy/parameter-record-policy.md
  - docs/policy/design-policy.md
---

# Parameter Presentation Policy

Internal reference for every surface that shows or edits a model's parameters: the Parameters pane, its phone drawer, the agent plugin host and any later inline editor.

## Rationale

The compiled parameter manifest knows each field's title, description, unit, quantity kind, bounds, step and default, and where each of those came from. The pane used to show some of that by habit and invent the rest: a half-filled slider for a value with no range, a required mark on a value that can never be missing, a second line repeating the first, and one collapsible section per model whatever was on screen. This policy binds each visible claim to a manifest fact, and binds the pane to the model the person is looking at. The stored record is owned by `docs/policy/parameter-record-policy.md`; this policy governs presentation only.

## Rules

### 1. Show one model, and follow the stage

A parameter surface shows the parameters of one model: the one in the active viewer (`useStageEntryPath`). It follows that model when the viewer changes. Picking another model in the surface opens that model in the viewer, so the two never disagree. A surface never stacks several models' parameters in sections.

**Why**: A parameter edit is judged by looking at the model. A row for a model that is not on screen has no visible result, and a stack of sections hides the group selector and reset of all but the open one.

CORRECT:

```tsx
const { unit, choose } = useHostedUnit(units, undefined);
const pick = (entryPath: string) => {
  choose(entryPath);
  source.openInViewer?.(entryPath);
};
<ParametersContextRow units={units} entryPath={unit.entryPath} onSelectUnit={pick} />
<EntryParameters entryPath={unit.entryPath} />
```

INCORRECT:

```tsx
{
  units.map((unit) => (
    <PaneviewSection key={unit.entryPath} title={unit.entryPath}>
      <EntryParameters entryPath={unit.entryPath} />
    </PaneviewSection>
  ));
}
```

### 2. Keep the model's actions visible in one context row

The surface opens with one context row. From the start edge it holds the model's name (a picker when the project has more than one model), then the modified mark, which is also the reset control. At the end edge it holds the value-set selector and a named More menu. All of these are visible at rest. Nothing in the row appears only on hover, and no action exists only in a context menu.

**Why**: The Design Policy requires visible affordances at rest. The value set and reset change every row below them, so they belong above the rows and always in view.

### 3. Draw a range only when the manifest admits one

A numeric field draws its fill only when the manifest admits both a minimum and a maximum. The fill then runs from the minimum to the value, and a tick marks the default when the default lies inside the range. A field with one bound or none is still a scrub field; it draws no fill and no tick.

**Why**: A fill is a claim about where the value sits between two limits. Without both limits the position is invented, and people read an invented 50% as "half way".

CORRECT:

```tsx
// Both limits admitted: fill at 58%, tick at the default.
<SliderInput value={35} min={0} max={60} marker={25} step={1} />
// No limits: `min` and `max` are only the scrub window, and say so.
<SliderInput value={120} min={0} max={240} hasMinimum={false} hasMaximum={false} step={1} />
```

INCORRECT:

```tsx
// A window computed from the value, passed as if the model had declared it.
<SliderInput value={120} min={0} max={240} step={1} />
```

### 4. A second line must add information

A row shows its description only when the description says something its name does not. Compare with `descriptionRestatesName` against the row's label and its ancestor group labels: "Blade thickness." under Blades, Thickness is a restatement and is hidden. The filter still searches the authored text.

**Why**: A repeated line doubles the height of the list and teaches people to skip descriptions, including the ones that matter.

### 5. Never mark a parameter as required

Rows carry no required mark. Every parameter has a default, so a value is always present, and the mark has nothing to say.

**Why**: The Design Policy allows a mark only where it carries meaning. The modified mark is the one state a row reports at rest.

### 6. Put manifest facts on a Details layer

Default, range, step, quantity kind, the origin of the unit and the parameter's key are available on every row through one surface-wide switch ("Show details"), off by default. Build the line with `parameterFacts` so every surface prints the same facts in the same order and in the display unit. A fact the manifest does not hold is omitted, not replaced with a placeholder.

**Why**: These facts answer "what may I enter" and "what is this called in code", which are occasional questions. A layer keeps the resting list calm (Design Policy, progressive disclosure) and keeps the answers one step away.

### 7. Let the viewer answer the edit

While a person drags a numeric value, the surface reports the parameter's name and display value (`ParameterCommit.announce`), and the viewer showing that model prints them in its status area (`ViewerValuePill`). When the kernel cannot follow the drag live, the pill says the model updates on release. The report clears on release and on cancel. The pill is not a live region; the field itself already announces its value.

**Why**: During a drag the eye is on the model, not the row. The pill keeps the number in view where the result appears, and says so when the result is still to come.

### 8. Degrade to what is known

A model that declares only default values gets the same surface: labels from keys, scrub fields without fills, no description lines, and a Details line holding the default and the key. Never synthesize bounds, units, steps or descriptions to make a bare model look annotated.

**Why**: The surface is trusted only if every mark on it traces to the manifest.

## Anti-Patterns

- A section per model, or a parameter list for a model that is not in the active viewer.
- Bounds, a step or a fill position computed from the current value.
- An action for a model or a row that exists only in a context menu or only on hover.
- A second copy of the Details facts in a tooltip or a popover with different wording or order.
- Colour on a row for anything other than the modified mark, a validation error or focus.

## Summary Checklist

- [ ] The surface shows the model from `useStageEntryPath`, and its picker opens the picked model in the viewer.
- [ ] Model name, modified mark with reset, value-set selector and More menu are visible at rest.
- [ ] A fill is drawn only with both bounds admitted; the default tick only inside them.
- [ ] Restated descriptions are hidden and still searchable.
- [ ] No required mark.
- [ ] Details come from `parameterFacts`, in display units, with absent facts omitted.
- [ ] A drag reports to the viewer and clears on release and cancel.

## References

- Related: `docs/policy/design-policy.md`, `docs/policy/parameter-record-policy.md`, `docs/policy/mobile-ui-policy.md` (Rule 14)
- Research: `docs/research/parameters-pane-rethink.md`
