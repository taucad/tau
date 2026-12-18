// @vitest-environment node

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mcuSignals } from '#kernels/replicad/wren-85-micro-drone/electronics/pin-map.js';
import { motors } from '#kernels/replicad/wren-85-micro-drone/lib/params.js';

const configHeader = readFileSync(
  join(import.meta.dirname, 'kernels/replicad/wren-85-micro-drone/firmware/betaflight/config.h'),
  'utf8',
);

/** Every `#define NAME P<port><pin>` in the Betaflight config. */
const configPins = Object.fromEntries(
  [...configHeader.matchAll(/^#define\s+(\w+_PIN)\s+(P[A-C]\d+)\s*$/gmu)].map(([, name = '', pin = '']) => [name, pin]),
);

/** Pins the config's `TIMER_PIN_MAPPING` hands a timer. */
const timerPins = [...configHeader.matchAll(/TIMER_PIN_MAP\(\s*\d+,\s*(P[A-C]\d+)\s*,/gu)].map(([, pin]) => pin);

describe('Wren 85 Betaflight config', () => {
  it('should define every schematic signal on the MCU pin the schematic wires it to', () => {
    const fromSchematic = Object.fromEntries(
      mcuSignals.flatMap((signal) => ('betaflight' in signal ? [[signal.betaflight, signal.pin]] : [])),
    );

    expect(configPins).toStrictEqual(fromSchematic);
  });

  it('should give each motor pin a timer and default to brushed motors', () => {
    expect(timerPins).toStrictEqual(
      ['MOTOR1_PIN', 'MOTOR2_PIN', 'MOTOR3_PIN', 'MOTOR4_PIN'].map((name) => configPins[name]),
    );
    expect(configHeader).toMatch(/^#define DEFAULT_MOTOR_PROTOCOL MOTOR_PROTOCOL_BRUSHED$/mu);
  });

  it("should number the motors in Betaflight's quad-X order with props in", () => {
    // Betaflight's QUADX mixer: 1 rear-right, 2 front-right, 3 rear-left, 4 front-left;
    // props in turns 1 and 4 clockwise seen from above.
    expect(motors.map(({ id, sx, sy, rotation }) => ({ id, sx, sy, rotation }))).toStrictEqual([
      { id: 1, sx: -1, sy: -1, rotation: 'CW' },
      { id: 2, sx: 1, sy: -1, rotation: 'CCW' },
      { id: 3, sx: -1, sy: 1, rotation: 'CCW' },
      { id: 4, sx: 1, sy: 1, rotation: 'CW' },
    ]);
  });
});
