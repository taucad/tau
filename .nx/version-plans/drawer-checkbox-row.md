---
taucad-ui: minor
viewer: patch
workbench-panes: patch
---

`DrawerCheckboxRow` (`@taucad/ui/components/drawer`) is the shared checkbox row of a phone drawer card (Mobile UI Policy, Rules 1 and 5): the checkbox leads in the row's icon slot, the title and an optional description follow at the drawer row's text size, the card's divider starts where the title starts, and the whole row is the checkbox's label, so a tap anywhere on it toggles. It lights while pressed or while its checkbox has keyboard focus, as every drawer row does.

On a phone, the Export pane's Destination rows and the Share pane's password and option checkboxes are now these rows, in drawer cards; the Export action stands under the Destination card. Desktop panes are unchanged.
