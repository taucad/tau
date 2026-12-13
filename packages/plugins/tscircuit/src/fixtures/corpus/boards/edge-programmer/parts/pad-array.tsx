/* oxlint-disable eslint/no-restricted-imports, import/extensions, typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (relative extensionless imports, JSON default imports, JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */
import type { ChipProps } from '@tscircuit/props';

const pinLabels = {
  pin1: ['A1'],
  pin2: ['A2'],
  pin3: ['A3'],
  pin4: ['B1'],
  pin5: ['CORE'],
  pin6: ['B3'],
  pin7: ['C1'],
  pin8: ['C2'],
  pin9: ['C3'],
} as const;

const pitch = 0.8;
const padSize = 0.6;

/**
 * A 3 x 3 land array, Tau-authored geometry. The 0.2 mm gaps admit no trace, so the centre pad
 * (`CORE`) can only leave through a via in its pad: a saved route provides it (the board's
 * autorouter config sets `allowViaInPad`), and the autorouter alone fails on it.
 *
 * @param props - Chip props other than the footprint and pin labels.
 * @returns The chip element.
 */
export const PadArray = (props: Omit<ChipProps<typeof pinLabels>, 'footprint' | 'pinLabels'>) => (
  <chip
    pinLabels={pinLabels}
    footprint={
      <footprint>
        {[0, 1, 2].flatMap((row) =>
          [0, 1, 2].map((column) => (
            <smtpad
              key={`${row}-${column}`}
              portHints={[`pin${row * 3 + column + 1}`]}
              pcbX={(column - 1) * pitch}
              pcbY={(1 - row) * pitch}
              width={padSize}
              height={padSize}
              shape='rect'
            />
          )),
        )}
        <silkscreenpath
          route={[
            { x: -1.5, y: 1.5 },
            { x: 1.5, y: 1.5 },
          ]}
        />
        <courtyardoutline
          outline={[
            { x: -1.6, y: 1.6 },
            { x: 1.6, y: 1.6 },
            { x: 1.6, y: -1.6 },
            { x: -1.6, y: -1.6 },
            { x: -1.6, y: 1.6 },
          ]}
        />
      </footprint>
    }
    cadModel={{
      objUrl: 'https://modelcdn.tscircuit.com/easyeda_models/assets/SYNTH2.obj?uuid=00000000000000000000000000000002',
      stepUrl: 'https://modelcdn.tscircuit.com/easyeda_models/assets/SYNTH2.step?uuid=00000000000000000000000000000002',
      pcbRotationOffset: 0,
      modelOriginPosition: { x: 0, y: 0, z: 0 },
    }}
    {...props}
  />
);
