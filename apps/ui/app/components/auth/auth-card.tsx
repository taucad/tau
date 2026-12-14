import { Card } from '@taucad/ui/components/card';
import { ControlSurface } from '@taucad/ui/components/control-surface';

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
