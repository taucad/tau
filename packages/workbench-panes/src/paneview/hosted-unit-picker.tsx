import { useMemo } from 'react';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { WorkbenchUnit } from '#host/workbench-host.jsx';
import { PaneHeaderTitle } from '#paneview/pane-header-slots.jsx';

/**
 * The units a hosted pane can show, by entry, as the host header's title capsule: a phone drawer shows one unit at a
 * time (no tabs or splits on a phone), and the title picks which. Parameters and Kinematics share it.
 *
 * @param props - The units, the shown entry, what the units are shown for and how to choose another.
 * @returns The picker.
 */
export function HostedUnitPicker({
  units,
  entryPath,
  description,
  onSelect,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly entryPath: string;
  /** What the picker chooses, such as "Choose the unit whose parameters to show." */
  readonly description: string;
  readonly onSelect: (entryPath: string) => void;
}): React.JSX.Element {
  const groupedItems = useMemo(() => [{ name: 'Compilation units', items: [...units] }], [units]);
  const selected = useMemo(() => units.find((unit) => unit.entryPath === entryPath), [entryPath, units]);
  return (
    <ComboBoxResponsive
      groupedItems={groupedItems}
      renderLabel={(unit) => <span className='min-w-0 truncate'>{unit.entryPath}</span>}
      getValue={(unit) => unit.entryPath}
      value={selected}
      title='Compilation units'
      description={description}
      onSelect={onSelect}
    >
      <PaneHeaderTitle title={entryPath} aria-label={`Compilation unit: ${entryPath}`} />
    </ComboBoxResponsive>
  );
}
