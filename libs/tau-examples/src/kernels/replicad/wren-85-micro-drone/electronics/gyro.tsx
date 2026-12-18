/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */

import { jlc, parts, passive } from './parts.js';

const section = 'gyro';

/**
 * Land pattern for the 14-lead 2.5 × 3.0 mm LGA, from TDK DS-000347 § 10.2: 0.25 × 0.475 mm
 * leads on a 0.5 mm pitch, side rows at ±1.1625 mm and end rows at ±0.9125 mm from the body
 * centre. Each land is the lead grown 0.05 mm a side, plus 0.1 mm outward.
 * Pins run counter-clockwise from pin 1 at top left, as the datasheet's top view draws them, so
 * the sensor's +X axis points at the nose and +Y to the left: Betaflight's `CW0_DEG` alignment.
 */
function Lga14() {
  const side = (pin: number, x: number, y: number) => (
    <smtpad
      key={pin}
      portHints={[`pin${pin}`]}
      shape='rect'
      width={0.625}
      height={0.35}
      pcbX={x}
      pcbY={y}
    />
  );
  const end = (pin: number, x: number, y: number) => (
    <smtpad
      key={pin}
      portHints={[`pin${pin}`]}
      shape='rect'
      width={0.35}
      height={0.625}
      pcbX={x}
      pcbY={y}
    />
  );
  const sx = 1.1625 + 0.05;
  const ey = 0.9125 + 0.05;
  return (
    <footprint>
      {side(1, -sx, 0.75)}
      {side(2, -sx, 0.25)}
      {side(3, -sx, -0.25)}
      {side(4, -sx, -0.75)}
      {end(5, -0.5, -ey)}
      {end(6, 0, -ey)}
      {end(7, 0.5, -ey)}
      {side(8, sx, -0.75)}
      {side(9, sx, -0.25)}
      {side(10, sx, 0.25)}
      {side(11, sx, 0.75)}
      {end(12, 0.5, ey)}
      {end(13, 0, ey)}
      {end(14, -0.5, ey)}
    </footprint>
  );
}

/** ICM-42688-P six-axis IMU on SPI1, under the MCU's SPI1 pins, its pin-1 row facing the MCU. */
export function Gyro() {
  return (
    <>
      <chip
        name='U2'
        manufacturerPartNumber={parts.gyro.mpn}
        supplierPartNumbers={jlc(parts.gyro)}
        footprint={<Lga14 />}
        pcbX={-4}
        pcbY={-6.4}
        schSectionName={section}
        pinLabels={{
          pin1: 'SDO',
          pin2: 'RESV2',
          pin3: 'RESV3',
          pin4: 'INT1',
          pin5: 'VDDIO',
          pin6: 'GND',
          pin7: 'RESV7',
          pin8: 'VDD',
          pin9: 'INT2',
          pin10: 'RESV10',
          pin11: 'RESV11',
          pin12: 'CS',
          pin13: 'SCLK',
          pin14: 'SDI',
        }}
        schPinArrangement={{
          leftSide: {
            direction: 'top-to-bottom',
            pins: ['VDD', 'VDDIO', 'GND', 'RESV7'],
          },
          rightSide: {
            direction: 'top-to-bottom',
            pins: [
              'CS',
              'SCLK',
              'SDI',
              'SDO',
              'INT1',
              'INT2',
              'RESV2',
              'RESV3',
              'RESV10',
              'RESV11',
            ],
          },
        }}
        // INT2 doubles as FSYNC, which the datasheet ties to ground when unused.
        noConnect={['RESV2', 'RESV3', 'RESV10', 'RESV11']}
        connections={{
          SDO: 'net.GYRO_SDO',
          INT1: 'net.GYRO_INT',
          VDDIO: 'net.V3V3',
          GND: 'net.GND',
          RESV7: 'net.GND',
          INT2: 'net.GND',
          VDD: 'net.V3V3',
          CS: 'net.GYRO_CS',
          SCLK: 'net.GYRO_SCK',
          SDI: 'net.GYRO_SDI',
        }}
      />
      <capacitor
        name='C13'
        capacitance='100nF'
        footprint='0402'
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={-6.6}
        pcbY={-6.4}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />
      <capacitor
        name='C14'
        capacitance='100nF'
        footprint='0402'
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={-1.4}
        pcbY={-6.4}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
    </>
  );
}
