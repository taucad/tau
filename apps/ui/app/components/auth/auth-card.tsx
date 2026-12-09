import { Card } from '@taucad/ui/components/card';
import { ControlSurface } from '@taucad/ui/components/control-surface';

/**
 * A text field's phone size on an auth form (Mobile UI Policy, Rule 2; OP1): drawn at the 36px `control` height with
 * 16px text under `md`. From `md` up the field keeps its desktop size.
 */
export const authFieldClassName = 'max-md:h-(--control-size) max-md:text-base';

/**
 * An auth page's card. Its content is a form, so it names the `chrome` surface once (Rule 4): at phone width its
 * buttons are outlined 36px capsules with a 44px target, and its input groups are 36px. An action inside a field
 * (show password, copy) is part of the field, so it opts out with `surface='none'`. From `md` up under a fine pointer
 * nothing changes.
 *
 * @param props - The card's properties.
 * @returns The card on the form surface.
 */
export function AuthCard(props: React.ComponentProps<typeof Card>): React.JSX.Element {
  return (
    <ControlSurface surface='chrome' controlSize='control'>
      <Card {...props} />
    </ControlSurface>
  );
}
