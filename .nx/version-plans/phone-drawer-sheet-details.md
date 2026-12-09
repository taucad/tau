---
taucad-ui: patch
---

Phone drawers now draw the approved sheet details. A responsive menu's drawer lays its items out as grouped cards on the drawer's ground (a separator parts two cards, a label sits above its card, a group draws its own), with Close at the header's start and the title centred, and 20px leading icons. A drawer list is the sheet tier: its rows take the 17/24 row text and its badges the 22px capsule. A drawer header's actions cast the sheet control shadow, the open search's Cancel and a drawer footer's actions are capsules, and a pushed view cross-fades under reduced motion instead of swapping in one frame. A drawer whose content outgrows 50% while open keeps its place instead of showing at the top for a frame. Desktop menus and popovers are unchanged.

New exports: `drawerGroupCardClass` from `@taucad/ui/components/drawer`.
