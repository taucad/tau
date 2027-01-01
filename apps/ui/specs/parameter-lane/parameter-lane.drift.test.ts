// @vitest-environment node
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkActionCorrespondence,
  driftManifestProblems,
  hashFiles,
  machineActions,
  specOperators,
} from '@taucad/formal/drift';
import { cadMachine } from '#machines/cad.machine.js';

const specs = import.meta.dirname;
const workspace = path.resolve(specs, '../../../..');
const configs = readdirSync(specs)
  .filter((file) => file.endsWith('.cfg'))
  .sort();
const actions = machineActions([cadMachine]);
/** Only the lane is modelled, so its events are the alphabet: the ones a transition names an action for. */
const alphabet = [...new Set(Object.keys(actions).map((key) => key.slice(key.lastIndexOf('.') + 1)))].sort();

/*
 * The manifest ties the model to the machine's transitions of the lane (their events, `meta.tla` actions and version),
 * and reviews tie it to the lane's own files and to the pump that sends the drag. The conformance replay is
 * `parameter-lane.conformance.test.ts`.
 */
describe('ParameterLane.tla implementation correspondence', () => {
  it('should name an action of the model in each transition of the lane', () => {
    expect(
      checkActionCorrespondence(actions, {
        operators: specOperators(readFileSync(path.join(specs, 'ParameterLane.tla'), 'utf8')),
        next: [
          'Start',
          'Move',
          'Scrub',
          'EstimateAhead',
          'Commit',
          'Cancel',
          'ReleaseUnchanged',
          'KernelAnswers',
          'KernelFails',
          'ProgramAnswers',
          'PaneShows',
          'Compared',
          'Refuse',
          'PaneLeaves',
        ],
        // The person's own steps, and those whose effect on the machine is `Restored` or `Answered`.
        environment: ['Start', 'Move', 'Cancel', 'ReleaseUnchanged', 'KernelAnswers', 'KernelFails'],
      }),
    ).toEqual([]);
  });

  it('should require review of the model when the lane or the pump changes', () => {
    expect(
      driftManifestProblems(path.join(specs, 'ParameterLane/drift.json'), {
        alphabet,
        versions: { [cadMachine.id]: String(cadMachine.version) },
        actions,
        tables: hashFiles(specs, ['expected.json', ...configs]),
        // Acknowledged by a new file in reviews/ per change, so independent changes merge (FM-R13).
        reviewed: hashFiles(workspace, [
          'apps/ui/app/machines/cad.machine.ts',
          'apps/ui/app/machines/parameter-anchors.ts',
          'apps/ui/app/machines/parameter-lane.ts',
          'apps/ui/app/routes/w.$workspace.$project/chat-parameters.tsx',
          'apps/ui/app/routes/w.$workspace.$project/use-table-lane.ts',
          'apps/ui/app/utils/estimate-rules.ts',
        ]),
        specs: hashFiles(specs, [
          'ParameterLane.tla',
          'ParameterLaneProgramGraph.tla',
          'ParameterLaneWaitsGraph.tla',
          'ParameterLaneGuardGraph.tla',
        ]),
      }),
    ).toEqual([]);
  });
});
