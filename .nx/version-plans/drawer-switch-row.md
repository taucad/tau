---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

`SwitchRow` (`@taucad/ui/components/switch`) inside a phone drawer is a drawer row (Mobile UI Policy, Rule 5): the same anatomy as `DrawerCheckboxRow` and every other row of a `DrawerGroup` card, with the row's 17px text, 16px insets and 44px touch height, its icon in the row's icon column, the card's divider from where its title starts, and the drawer's pressed band in place of the menu's hover. Outside a drawer it is unchanged.
