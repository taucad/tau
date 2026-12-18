/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */
import { jlc, parts, passive } from './parts.js';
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

/** Pins the BETAFPVF4SX1280 target gives to parts this board leaves off: OSD, flash, beeper, LED strip, current sense, UART1. */
const unused = [
  'PA8',
  'PA9',
  'PA10',
  'PA14',
  'PB0',
  'PB1',
  'PB12',
  'PB13',
  'PB14',
  'PB15',
] as const;

/**
 * Flight MCU with its decoupling, 8 MHz HSE, boot button, the two LEDs and the UART2 pads.
 * PA13 and PA14 are the radio's BUSY line and a spare, so there is no SWD: the board is
 * flashed over USB in the STM32 ROM bootloader, entered by holding SW1 while plugging in.
 * PB2 is BOOT1 as well as the reference target's bind button; it is held low so the ROM
 * bootloader starts from system memory, and the Betaflight build leaves the bind pin out.
 */
export function FlightMcu() {
  const signals = Object.fromEntries(
    mcuSignals.map(({ pin, net }) => [pin, `net.${net}`]),
  );
  return (
    <>
      <chip
        name='U1'
        manufacturerPartNumber={parts.mcu.mpn}
        supplierPartNumbers={jlc(parts.mcu)}
        footprint='qfn48_w7.4mm_h7.4mm_p0.5mm_pl0.6mm_pw0.25mm_thermalpad5.2mmx5.2mm'
        pcbX={-3}
        pcbY={0}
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
              'PC14',
              'PC15',
              'PA1',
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
          PC14: { marginTop: 0.3 },
          VSSA: { marginTop: 0.3 },
          PA15: { marginTop: 0.3 },
          PA11: { marginTop: 0.3 },
          PB8: { marginTop: 0.3 },
          PA2: { marginTop: 0.3 },
          PA8: { marginTop: 0.3 },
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
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={1.6}
        pcbY={3.6}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />
      <capacitor
        name='C6'
        capacitance='100nF'
        footprint='0402'
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={-5.8}
        pcbY={4.6}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
      <capacitor
        name='C7'
        capacitance='100nF'
        footprint='0402'
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={1.6}
        pcbY={-3.6}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
      <capacitor
        name='C8'
        capacitance='1uF'
        footprint='0402'
        supplierPartNumbers={passive('1uF 0402')}
        pcbX={-7.6}
        pcbY={-2.4}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.V3V3' }}
      />
      <capacitor
        name='C9'
        capacitance='4.7uF'
        footprint='0603'
        supplierPartNumbers={passive('4.7uF 0603')}
        pcbX={1.9}
        pcbY={-5.4}
        schSectionName={section}
        connections={{ pin1: 'net.VCAP', pin2: 'net.GND' }}
      />
      <capacitor
        name='C10'
        capacitance='100nF'
        footprint='0402'
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={-7.6}
        pcbY={-3.5}
        schSectionName={section}
        connections={{ pin1: 'net.NRST', pin2: 'net.GND' }}
      />
      <resistor
        name='R6'
        resistance='10k'
        footprint='0402'
        supplierPartNumbers={passive('10k 0402')}
        pcbX={-1.8}
        pcbY={-4.4}
        schSectionName={section}
        connections={{ pin1: 'net.BOOT1', pin2: 'net.GND' }}
      />

      {/* On its side, so PH0 runs through the gap between the pad rows: see `hsePaths` in trace-path.ts. */}
      <crystal
        name='Y1'
        frequency='8MHz'
        loadCapacitance='10pF'
        pinVariant='four_pin'
        manufacturerPartNumber={parts.hse.mpn}
        supplierPartNumbers={jlc(parts.hse)}
        footprint='kicad:Crystal/Crystal_SMD_3225-4Pin_3.2x2.5mm'
        pcbX={-9.5}
        pcbY={0.75}
        pcbRotation={-90}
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
        capacitance='15pF'
        footprint='0402'
        supplierPartNumbers={passive('15pF 0402')}
        pcbX={-11.6}
        pcbY={2.0}
        pcbRotation={-90}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.OSC_IN' }}
      />
      <capacitor
        name='C12'
        capacitance='15pF'
        footprint='0402'
        supplierPartNumbers={passive('15pF 0402')}
        pcbX={-9.9}
        pcbY={-1.9}
        pcbRotation={180}
        schSectionName={section}
        connections={{ pin1: 'net.OSC_OUT', pin2: 'net.GND' }}
      />

      <pushbutton
        name='SW1'
        manufacturerPartNumber={parts.bootButton.mpn}
        supplierPartNumbers={jlc(parts.bootButton)}
        footprint='kicad:Button_Switch_SMD/SW_SPST_PTS810'
        pcbX={4.6}
        pcbY={7.4}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.BOOT0' }}
      />
      <resistor
        name='R7'
        resistance='10k'
        footprint='0402'
        supplierPartNumbers={passive('10k 0402')}
        pcbX={-3.8}
        pcbY={4.8}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.GND', pin2: 'net.BOOT0' }}
      />
      <resistor
        name='R8'
        resistance='1k'
        footprint='0402'
        supplierPartNumbers={passive('1k 0402')}
        pcbX={-6.4}
        pcbY={5.6}
        schSectionName={section}
        connections={{ pin1: 'net.LED0_K', pin2: 'net.LED0' }}
      />
      <led
        name='LED1'
        color='blue'
        manufacturerPartNumber={parts.statusLed.mpn}
        supplierPartNumbers={jlc(parts.statusLed)}
        footprint='0603'
        pcbX={-8.6}
        pcbY={5.6}
        schSectionName={section}
        connections={{ anode: 'net.V3V3', cathode: 'net.LED0_K' }}
      />
      <resistor
        name='R9'
        resistance='1k'
        footprint='0402'
        supplierPartNumbers={passive('1k 0402')}
        pcbX={-6.4}
        pcbY={7.2}
        schSectionName={section}
        connections={{ pin1: 'net.RX_LED_K', pin2: 'net.RX_LED' }}
      />
      <led
        name='LED2'
        color='red'
        manufacturerPartNumber={parts.linkLed.mpn}
        supplierPartNumbers={jlc(parts.linkLed)}
        footprint='0603'
        pcbX={-8.6}
        pcbY={7.2}
        schSectionName={section}
        connections={{ anode: 'net.V3V3', cathode: 'net.RX_LED_K' }}
      />
      {/* Four pads for an external UART receiver, if the on-board SPI radio is ever retired. */}
      <testpoint
        name='TP1'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-4.6}
        pcbY={-9.0}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3' }}
      />
      <testpoint
        name='TP2'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-6.6}
        pcbY={-9.0}
        schSectionName={section}
        connections={{ pin1: 'net.GND' }}
      />
      <testpoint
        name='TP3'
        footprintVariant='pad'
        padShape='circle'
        padDiameter={1}
        doNotPlace
        pcbX={-2.6}
        pcbY={-9.0}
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
        pcbY={-9.0}
        schSectionName={section}
        connections={{ pin1: 'net.UART2_RX' }}
      />
    </>
  );
}
