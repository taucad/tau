---
name: frontend-design
description: Apply Tau's canonical design guidance when building or reshaping user-facing UI, choosing layout and hierarchy, or reviewing visual and interaction quality.
license: Complete terms in LICENSE.txt
---

# Frontend Design

Before building any control or repeated piece, look it up in the
[component catalogue](../../../docs/architecture/ui-components.md) and use the
shared component. If nothing fits, extend `@taucad/ui` or `@taucad/ui-kit`
with a variant instead of styling a raw element
([UI Policy §5](../../../docs/policy/ui-policy.md#one-component-per-repeated-piece)).

Read [docs/policy/design-policy.md](../../../docs/policy/design-policy.md) before designing. It owns Tau's visual
language, personas, progressive disclosure, visible affordances, copy and
design/critique workflow. Follow its policy routes and use current product
components and tokens.

For every PR with UI changes, embed screenshots in the PR description covering
all visual changes. Capture the actual updated UI, include relevant interaction
states, themes and widths, and label what each screenshot shows. Upload the
images to a reviewer-accessible location and verify that they render in the PR;
local file paths or screenshots shown only in chat do not satisfy this step.

For a research canvas, compose [Create Canvas](../create-canvas/SKILL.md) for
authoring, preview and evidence. Keep design requirements in docs/policy/design-policy.md rather
than adding a second set here.
