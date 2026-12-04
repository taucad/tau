/**
 * Compact list disclosures retain the sidebar row's shape and focus treatment. On a phone the disclosure is a 36 px
 * muted row whose text starts on the content edge, as "Show all" (Rule 11, OP25).
 */
export const sidebarDisclosureButtonClass =
  'ml-5.5 h-auto min-h-6 w-fit max-w-full gap-1.5 px-2 py-1 text-xs text-muted-foreground [&>svg]:size-3 in-data-[slot=sidebar]:max-md:ml-0 in-data-[slot=sidebar]:max-md:h-9 in-data-[slot=sidebar]:max-md:w-full in-data-[slot=sidebar]:max-md:px-2.5 in-data-[slot=sidebar]:max-md:text-sm';
