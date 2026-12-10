/* oxlint-disable eslint/no-restricted-imports, import/extensions, typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (relative extensionless imports, JSON default imports, JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */
import config from './corpus.config.json';
import { EdgeConnector } from './parts/edge-connector';
import { PadArray } from './parts/pad-array';
import { RoutedTrace } from './routing/routed-trace';
import { SavedRoutingPhases } from './routing/saved-routing-phases';

/**
 * Tau corpus board: a 4-layer, 30 mm x 24 mm board that exercises what tscircuit's published
 * projects rely on. Saved copper (`<autoroutingphase pcbTracePaths>`) routes the power net and the
 * pad array's trapped centre pad; an edge connector overhangs the left edge by design; three parts
 * carry remote OBJ/STEP models; components sit on three schematic sheets; a ground pour fills the
 * bottom layer; and the routes and silkscreen come from JSON imports.
 *
 * An engine that drops `pcbTracePaths` hands the trapped pad to its autorouter, which cannot leave
 * the array and routes nothing; an engine that gates routing on placement checks skips routing for
 * the overhang unless the host disables that gate. All geometry and model URLs are synthetic.
 *
 * @returns The board element.
 */
export function EdgeProgrammer() {
  return (
    <board width={30} height={24} layers={4} autorouter={{ preset: 'auto-local', allowViaInPad: true }}>
      <silkscreentext text={config.projectName.toUpperCase()} layer='bottom' pcbX={0} pcbY={10.5} fontSize={0.8} />
      <silkscreentext text={`V${config.version}`} layer='bottom' pcbX={0} pcbY={9.3} fontSize={0.8} />
      <SavedRoutingPhases />
      <net name='VIN' routingPhaseIndex={1} />
      <net name='GND' />
      <schematicsheet name='power' displayName='01 - Input and supply' />
      <schematicsheet name='core' displayName='02 - Pad array' />
      <schematicsheet name='io' displayName='03 - Interface' />

      <EdgeConnector name='J1' pcbX={-14} pcbY={0} schX={-4} schY={0} schSheetName='power' />
      <capacitor
        name='C1'
        capacitance='1uF'
        footprint='0402'
        pcbX={-8}
        pcbY={1.5}
        schX={2}
        schY={0}
        schSheetName='power'
      />
      <RoutedTrace from='.J1 > .VIN' to='net.VIN' />
      <RoutedTrace from='.C1 > .pin1' to='net.VIN' />
      <RoutedTrace from='.C1 > .pin2' to='net.GND' />
      <RoutedTrace from='.J1 > .GND' to='net.GND' />

      <PadArray name='U1' pcbX={4} pcbY={3} schX={0} schY={0} schSheetName='core' />
      <resistor name='R1' resistance='10k' footprint='0402' pcbX={4} pcbY={-5} schX={4} schY={0} schSheetName='core' />
      <resistor name='R2' resistance='4.7k' footprint='0402' pcbX={9} pcbY={5} schX={4} schY={-2} schSheetName='core' />
      <RoutedTrace from='.U1 > .CORE' to='.R1 > .pin1' />
      <RoutedTrace from='.R1 > .pin2' to='net.GND' />
      <RoutedTrace from='.U1 > .A3' to='.R2 > .pin1' />
      <RoutedTrace from='.R2 > .pin2' to='net.GND' />
      <RoutedTrace from='.U1 > .C2' to='net.GND' />

      <chip
        name='U2'
        footprint='soic8'
        pinLabels={{
          pin1: ['IN_A'],
          pin2: ['IN_B'],
          pin4: ['GND'],
          pin5: ['OUT_C'],
          pin8: ['OUT_A'],
        }}
        cadModel={{
          objUrl:
            'https://modelcdn.tscircuit.com/easyeda_models/assets/SYNTH3.obj?uuid=00000000000000000000000000000003',
          stepUrl:
            'https://modelcdn.tscircuit.com/easyeda_models/assets/SYNTH3.step?uuid=00000000000000000000000000000003',
          pcbRotationOffset: 0,
          modelOriginPosition: { x: 0, y: 0, z: 0 },
        }}
        pcbX={-4}
        pcbY={-5}
        schX={0}
        schY={0}
        schSheetName='io'
      />
      <RoutedTrace from='.J1 > .SIG_A' to='.U2 > .IN_A' />
      <RoutedTrace from='.J1 > .SIG_B' to='.U2 > .IN_B' />
      <RoutedTrace from='.U2 > .GND' to='net.GND' />
      <RoutedTrace from='.U2 > .OUT_A' to='.U1 > .A1' />
      <RoutedTrace from='.U2 > .OUT_C' to='.U1 > .C1' />

      <copperpour name='GND_BOTTOM' connectsTo='net.GND' layer='bottom' />
    </board>
  );
}
