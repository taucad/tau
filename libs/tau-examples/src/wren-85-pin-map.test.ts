// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- Motor net names are the schematic's. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mcuSignals } from '#kernels/replicad/wren-85-micro-drone/electronics/pin-map.js';
import { motors } from '#kernels/replicad/wren-85-micro-drone/lib/params.js';

const firmwareRoot = join(import.meta.dirname, 'kernels/replicad/wren-85-micro-drone/firmware');
const pinsHeader = readFileSync(join(firmwareRoot, 'pins.h'), 'utf8');
const mainSource = readFileSync(join(firmwareRoot, 'main.c'), 'utf8');

/** Rows of the firmware's `WREN85_PINS` table: `X(net, port, pin, alternate function, "role")`. */
const firmwarePins = [...pinsHeader.matchAll(/^\s*X\((\w+),\s*([A-C]),\s*(\d+),\s*(\w+),\s*"([^"]+)"\)/gmu)].map(
  ([, net = '', port = '', pin = '', alternateFunction = '', role = '']) => ({
    net,
    pin: `P${port}${pin}`,
    alternateFunction,
    role,
  }),
);

describe('Wren 85 firmware pin table', () => {
  it('should assign every schematic signal net to the MCU pin the schematic wires it to', () => {
    expect(firmwarePins.map(({ net, pin, role }) => ({ net, pin, role }))).toStrictEqual(
      mcuSignals.map(({ net, pin, role }) => ({ net, pin, role })),
    );
  });

  it('should drive each motor net from the timer channel its role names', () => {
    const channels: Record<string, string> = Object.fromEntries(
      firmwarePins.filter(({ net }) => net.startsWith('MOTOR')).map(({ net, role }) => [net, role.split(',')[0] ?? '']),
    );

    expect(channels).toStrictEqual({ MOTOR1: 'TIM4_CH2', MOTOR2: 'TIM3_CH3', MOTOR3: 'TIM4_CH1', MOTOR4: 'TIM3_CH4' });
    for (const [net, channel] of Object.entries(channels)) {
      const [timer, index] = channel.split('_CH');
      expect(mainSource, net).toMatch(
        new RegExp(String.raw`${timer}->CCR${index} = \(uint32_t\)duty\[\d\]; /\* ${net},`, 'u'),
      );
    }
  });

  it('should mix in the motor order and rotation the airframe is built with', () => {
    const mixerRows = [...mainSource.matchAll(/\/\* (\d) ([a-z]+-[a-z]+), (CW|CCW)\s*\*\/ \{([^}]+)\}/gu)].map(
      ([, id, name, rotation, signs]) => ({
        id: Number(id),
        name,
        rotation,
        signs: signs?.split(',').map(Number),
      }),
    );

    // Roll lifts the left side (+Y), pitch lifts the tail (-X), yaw speeds the clockwise pair.
    expect(mixerRows).toStrictEqual(
      motors.map(({ id, name, sx, sy, rotation }) => ({
        id,
        name,
        rotation,
        signs: [sy, -sx, rotation === 'CW' ? 1 : -1],
      })),
    );
  });
});
