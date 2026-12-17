/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */
import { mcuSignals } from './pin-map.js';

const section = 'mcu';

/** STM32F411CEU6 in UFQFPN-48: pad number to pin name, from the datasheet pinout. Pad 49 is the exposed pad. */
const pinLabels = {
  pin1: 'VBAT',
  pin2: 'PC13',
  pin3: 'PC14',
  pin4: 'PC15',
  pin5: 'PH0',
  pin6: 'PH1',
  pin7: 'NRST',
  pin8: 'VSSA',
  pin9: 'VDDA',
  pin10: 'PA0',
  pin11: 'PA1',
  pin12: 'PA2',
  pin13: 'PA3',
  pin14: 'PA4',
  pin15: 'PA5',
  pin16: 'PA6',
  pin17: 'PA7',
  pin18: 'PB0',
  pin19: 'PB1',
  pin20: 'PB2',
  pin21: 'PB10',
  pin22: 'VCAP1',
  pin23: 'VSS1',
  pin24: 'VDD1',
  pin25: 'PB12',
  pin26: 'PB13',
  pin27: 'PB14',
  pin28: 'PB15',
  pin29: 'PA8',
  pin30: 'PA9',
  pin31: 'PA10',
  pin32: 'PA11',
  pin33: 'PA12',
  pin34: 'PA13',
  pin35: 'VSS2',
  pin36: 'VDD2',
  pin37: 'PA14',
  pin38: 'PA15',
  pin39: 'PB3',
  pin40: 'PB4',
  pin41: 'PB5',
  pin42: 'PB6',
  pin43: 'PB7',
  pin44: 'BOOT0',
  pin45: 'PB8',
  pin46: 'PB9',
  pin47: 'VSS3',
  pin48: 'VDD3',
  pin49: 'EP',
} as const;

const unused = [
  'PC14',
  'PC15',
  'PA1',
  'PA15',
  'PB3',
  'PB4',
  'PB5',
  'PB8',
  'PB9',
] as const;

/**
 * Flight MCU with its decoupling, 8 MHz HSE, boot button, status LED and debug pads.
 * The package is rotated 90° so SPI1 faces the gyro, SPI2 the receiver and TIM4 the tail.
 */
export function FlightMcu() {
  const signals = Object.fromEntries(
    mcuSignals.map(({ pin, net }) => [pin, `net.${net}`]),
  );
  return (
    <>
      <chip
        name='U1'
        manufacturerPartNumber='STM32F411CEU6'
        footprint='qfn48_w7.4mm_h7.4mm_p0.5mm_pl0.6mm_pw0.25mm_thermalpad5.2mmx5.2mm'
        pcbX={-6}
        pcbY={0}
        pcbRotation={90}
        schSectionName={section}
        schWidth={2.6}
        pinLabels={pinLabels}
        schPinArrangement={{
          leftSide: {
            direction: 'top-to-bottom',
            pins: [
              'VBAT',
              'VDD1',
              'VDD2',
              'VDD3',
              'VDDA',
              'VCAP1',
              'NRST',
              'BOOT0',
              'PB2',
              'PH0',
              'PH1',
              'PC13',
              'PA0',
              'VSSA',
              'VSS1',
              'VSS2',
              'VSS3',
              'EP',
            ],
          },
          rightSide: {
            direction: 'top-to-bottom',
            pins: [
              ...mcuSignals
                .filter(({ side }) => side === 'right')
                .map(({ pin }) => pin),
              ...unused,
            ],
          },
        }}
        schPinStyle={{
          VCAP1: { marginTop: 0.3 },
          NRST: { marginTop: 0.3 },
          PH0: { marginTop: 0.3 },
          PC13: { marginTop: 0.3 },
          VSSA: { marginTop: 0.3 },
          PB12: { marginTop: 0.3 },
          PA11: { marginTop: 0.3 },
          PB7: { marginTop: 0.3 },
          PA13: { marginTop: 0.3 },
          PC14: { marginTop: 0.3 },
        }}
        noConnect={[...unused]}
        connections={{
          VBAT: 'net.V3V3',
          VDD1: 'net.V3V3',
          VDD2: 'net.V3V3',
          VDD3: 'net.V3V3',
          VDDA: 'net.V3V3',
          VSS1: 'net.GND',
          VSS2: 'net.GND',
          VSS3: 'net.GND',
          VSSA: 'net.GND',
          EP: 'net.GND',
          VCAP1: 'net.VCAP',
          NRST: 'net.NRST',
          BOOT0: 'net.BOOT0',
          PB2: 'net.BOOT1',
          PH0: 'net.OSC_IN',
          PH1: 'net.OSC_OUT',
          ...signals,
        }}
      />
      <capacitor
        name='C5'
        capacitance='100nF'
        footprint='0402'
        pcbX={-0.9}
        pcbY={4}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />
      <capacitor
        name='C6'
        capacitance='100nF'
        footprint='0402'
        pcbX={-9.6}
        pcbY={4.6}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
      <capacitor
        name='C7'
        capacitance='100nF'
        footprint='0402'
        pcbX={-11}
        pcbY={-2.5}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
      <capacitor
        name='C8'
        capacitance='1uF'
        footprint='0402'
        pcbX={-3.4}
        pcbY={-4.3}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
      <capacitor
        name='C9'
        capacitance='4.7uF'
        footprint='0603'
        pcbX={-0.4}
        pcbY={2.2}
        schSectionName={section}
        connections={{ pin1: 'net.VCAP', pin2: 'net.GND' }}
      />
      <capacitor
        name='C10'
        capacitance='100nF'
        footprint='0402'
        pcbX={-3.4}
        pcbY={-6.9}
        schSectionName={section}
        connections={{ pin1: 'net.NRST', pin2: 'net.GND' }}
      />
      <resistor
        name='R6'
        resistance='10k'
        footprint='0402'
        pcbX={1.3}
        pcbY={4}
        schSectionName={section}
        connections={{ pin1: 'net.BOOT1', pin2: 'net.GND' }}
      />

      {/* Placed so PH1 drops onto pad 3 and PH0 runs down the channel between the pad columns to pad 1: see crystal-routes.ts. */}
      <crystal
        name='Y1'
        frequency='8MHz'
        loadCapacitance='10pF'
        pinVariant='four_pin'
        manufacturerPartNumber='X322508MSB4SI'
        footprint='kicad:Crystal/Crystal_SMD_3225-4Pin_3.2x2.5mm'
        pcbX={-6.75}
        pcbY={-6.3}
        schSectionName={section}
        connections={{
          pin1: 'net.OSC_IN',
          pin2: 'net.GND',
          pin3: 'net.OSC_OUT',
          pin4: 'net.GND',
        }}
      />
      <capacitor
        name='C11'
        capacitance='12pF'
        footprint='0402'
        pcbX={-9.75}
        pcbY={-7.15}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.OSC_IN' }}
      />
      <capacitor
        name='C12'
        capacitance='12pF'
        footprint='0402'
        pcbX={-3.75}
        pcbY={-5.45}
        schSectionName={section}
        connections={{ pin1: 'net.OSC_OUT', pin2: 'net.GND' }}
      />

      <pushbutton
        name='SW1'
        manufacturerPartNumber='PTS810SJM250SMTRLFS'
        footprint='kicad:Button_Switch_SMD/SW_SPST_PTS810'
        pcbX={-14.5}
        pcbY={0.3}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.BOOT0' }}
      />
      <resistor
        name='R7'
        resistance='10k'
        footprint='0402'
        pcbX={-11}
        pcbY={-0.75}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.BOOT0' }}
      />
      <resistor
        name='R8'
        resistance='1k'
        footprint='0402'
        pcbX={-10.9}
        pcbY={-4.6}
        schSectionName={section}
        connections={{ pin1: 'net.LED0_K', pin2: 'net.LED0' }}
      />
      <led
        name='LED1'
        color='blue'
        manufacturerPartNumber='19-217/BHC-ZL1M2RY/3T'
        footprint='0603'
        pcbX={-11.2}
        pcbY={-5.9}
        schSectionName={section}
        connections={{ anode: 'net.V3V3', cathode: 'net.LED0_K' }}
      />
      <testpoint
        name='TP1'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-8.8}
        pcbY={8.2}
        schSectionName={section}
        connections={{ pin1: 'net.SWDIO' }}
      />
      <testpoint
        name='TP2'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-10.6}
        pcbY={8.2}
        schSectionName={section}
        connections={{ pin1: 'net.SWCLK' }}
      />
      <testpoint
        name='TP3'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-2.6}
        pcbY={-8}
        schSectionName={section}
        connections={{ pin1: 'net.UART2_TX' }}
      />
      <testpoint
        name='TP4'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-0.6}
        pcbY={-8.2}
        schSectionName={section}
        connections={{ pin1: 'net.UART2_RX' }}
      />
    </>
  );
}
