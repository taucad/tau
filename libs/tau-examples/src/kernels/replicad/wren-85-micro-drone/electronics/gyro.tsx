/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */

const section = 'gyro';

/** ICM-42688-P six-axis IMU on SPI1, on the centreline just ahead of the MCU. */
export function Gyro() {
  return (
    <>
      <chip
        name='U2'
        manufacturerPartNumber='ICM-42688-P'
        footprint='lga14_w2.5mm_h3mm_p0.5mm'
        pcbX={4}
        pcbY={-1.5}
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
        noConnect={['RESV2', 'RESV3', 'INT2', 'RESV10', 'RESV11']}
        connections={{
          SDO: 'net.GYRO_SDO',
          INT1: 'net.GYRO_INT',
          VDDIO: 'net.V3V3',
          GND: 'net.GND',
          RESV7: 'net.GND',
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
        pcbX={4}
        pcbY={-4.4}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />
      <capacitor
        name='C14'
        capacitance='100nF'
        footprint='0402'
        pcbX={6.4}
        pcbY={-1.2}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
    </>
  );
}
