import type { KernelId } from '@taucad/types/constants';
import { KernelTierBadge } from '@taucad/billing-ui/components/tier-badge';

export function KernelCommercialBadge({ kernelId }: { readonly kernelId: KernelId }): React.JSX.Element | undefined {
  return <KernelTierBadge kernelId={kernelId} />;
}
