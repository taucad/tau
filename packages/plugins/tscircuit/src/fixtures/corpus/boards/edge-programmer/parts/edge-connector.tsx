/* oxlint-disable eslint/no-restricted-imports, import/extensions, typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (relative extensionless imports, JSON default imports, JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */
import type { ConnectorProps } from '@tscircuit/props';

const pinLabels = {
  pin1: ['VIN'],
  pin2: ['SIG_A'],
  pin3: ['SIG_B'],
  pin4: ['GND'],
} as const;

/**
 * A four-pin right-angle edge connector, Tau-authored geometry. The pads sit on the board and the
 * body reaches 3 mm past the footprint origin, so a part placed at the board edge overhangs it by design.
 *
 * @param props - Connector props other than the footprint and pin labels.
 * @returns The connector element.
 */
export const EdgeConnector = (props: Omit<ConnectorProps, 'footprint' | 'pinLabels'>) => (
  <connector
    pinLabels={pinLabels}
    footprint={
      <footprint>
        <smtpad portHints={['pin1']} pcbX='1mm' pcbY='1.5mm' width='1.2mm' height='0.6mm' shape='rect' />
        <smtpad portHints={['pin2']} pcbX='1mm' pcbY='0.5mm' width='1.2mm' height='0.6mm' shape='rect' />
        <smtpad portHints={['pin3']} pcbX='1mm' pcbY='-0.5mm' width='1.2mm' height='0.6mm' shape='rect' />
        <smtpad portHints={['pin4']} pcbX='1mm' pcbY='-1.5mm' width='1.2mm' height='0.6mm' shape='rect' />
        <silkscreenpath
          route={[
            { x: -3, y: 2.4 },
            { x: 1.8, y: 2.4 },
          ]}
        />
        <silkscreenpath
          route={[
            { x: -3, y: -2.4 },
            { x: 1.8, y: -2.4 },
          ]}
        />
        <courtyardoutline
          outline={[
            { x: -3.2, y: 2.6 },
            { x: 2, y: 2.6 },
            { x: 2, y: -2.6 },
            { x: -3.2, y: -2.6 },
            { x: -3.2, y: 2.6 },
          ]}
        />
      </footprint>
    }
    cadModel={{
      objUrl: 'https://modelcdn.tscircuit.com/easyeda_models/assets/SYNTH1.obj?uuid=00000000000000000000000000000001',
      stepUrl: 'https://modelcdn.tscircuit.com/easyeda_models/assets/SYNTH1.step?uuid=00000000000000000000000000000001',
      pcbRotationOffset: 0,
      modelOriginPosition: { x: -0.6, y: 0, z: 0 },
    }}
    {...props}
  />
);
