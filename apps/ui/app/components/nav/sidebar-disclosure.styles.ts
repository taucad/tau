/**
 * Compact list disclosures retain the sidebar row's shape and focus treatment, with their text on the nav labels'
 * edge, as every name in the project list: 38 px into the sidebar, 44 under a coarse pointer from `md` up. On a phone
 * the disclosure is a 36 px muted row whose text starts on the same edge, 50 px in (Rule 11, OP25).
 */
export const sidebarDisclosureButtonClass =
  'ml-5.5 h-auto min-h-6 w-fit max-w-full gap-1.5 px-2 py-1 text-xs text-muted-foreground md:pointer-coarse:ml-7 md:pointer-coarse:pl-2 [&>svg]:size-3 in-data-[slot=sidebar]:max-md:ml-0 in-data-[slot=sidebar]:max-md:h-9 in-data-[slot=sidebar]:max-md:w-full in-data-[slot=sidebar]:max-md:px-2.5 in-data-[slot=sidebar]:max-md:pl-9.5 in-data-[slot=sidebar]:max-md:text-sm';
