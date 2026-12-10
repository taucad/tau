import { Box, Files, SlidersHorizontal, Info } from 'lucide-react';
import { TabsList, TabsTrigger } from '@taucad/ui/components/tabs';
import { tabBarClass, tabBarItemClass } from '@taucad/ui/components/tab-bar.variants';
import { cn } from '@taucad/ui/utils/cn';

export const previewNavTabs = [
  {
    id: 'model',
    label: 'Model',
    icon: <Box />,
  },
  {
    id: 'files',
    label: 'Files',
    icon: <Files />,
  },
  {
    id: 'parameters',
    label: 'Params',
    icon: <SlidersHorizontal />,
  },
  {
    id: 'details',
    label: 'Details',
    icon: <Info />,
  },
] as const;

type PreviewNavProps = {
  readonly className?: string;
};

/**
 * The shared preview's bottom tab bar, the project workbench's bar drawn as tabs (`tab-bar.variants`): full-height tabs with
 * 44px targets and 11px labels in the 48px floating capsule (OP14, F23), the selected one filled with no border (Rule 4). Its
 * height variables come from the shell (`tabBarHeight`).
 *
 * @param props - Classes for the bar's position.
 * @returns The tab list.
 */
export function PreviewNav({ className }: PreviewNavProps): React.JSX.Element {
  return (
    <TabsList
      enableAnimation={false}
      // Each tab draws its own fill; the shared indicator's tighter corners and shadow would sit over it.
      activeClassName='hidden'
      className={cn(tabBarClass, 'w-auto text-foreground data-[orientation=horizontal]:grid', className)}
    >
      {previewNavTabs.map((tab) => (
        <TabsTrigger key={tab.id} enableAnimation={false} value={tab.id} className={tabBarItemClass}>
          {tab.icon}
          <span className='max-w-full truncate'>{tab.label}</span>
        </TabsTrigger>
      ))}
    </TabsList>
  );
}
