/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */
import { board as fc } from '../lib/params.js';
import { jlc, parts, passive } from './parts.js';

const section = 'power';

/**
 * Tail connectors and the power path.
 *
 * USB feeds VSYS through D5. The cell feeds it through Q5, a P-channel MOSFET whose gate
 * follows VBUS: with USB absent R3 holds the gate low and the cell powers the board, and
 * with USB present the gate rises and the cell is disconnected from the logic rail. The
 * motors always run from VBAT. U3 drops VSYS to 3.3 V. R4 and R5 divide VBAT by 11, the
 * divider Betaflight's default voltage scale of 110 expects. U5 clamps ESD on the USB lines.
 * The cell's BT2.0 pigtail is soldered to two pads: no BT2.0 socket is sold for assembly.
 */
export function Power() {
  return (
    <>
      <connector
        name='J1'
        manufacturerPartNumber={parts.usb.mpn}
        supplierPartNumbers={jlc(parts.usb)}
        footprint='kicad:Connector_USB/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal'
        pcbX={fc.usb.x}
        pcbY={fc.usb.y}
        pcbRotation={-90}
        schSectionName={section}
        pinLabels={{
          pin1: ['GND_A1', 'A1'],
          pin2: ['VBUS_A4', 'A4'],
          pin3: ['CC1', 'A5'],
          pin4: ['DP_A6', 'A6'],
          pin5: ['DM_A7', 'A7'],
          pin6: ['SBU1', 'A8'],
          pin7: ['VBUS_A9', 'A9'],
          pin8: ['GND_A12', 'A12'],
          pin9: ['GND_B1', 'B1'],
          pin10: ['VBUS_B4', 'B4'],
          pin11: ['CC2', 'B5'],
          pin12: ['DP_B6', 'B6'],
          pin13: ['DM_B7', 'B7'],
          pin14: ['SBU2', 'B8'],
          pin15: ['VBUS_B9', 'B9'],
          pin16: ['GND_B12', 'B12'],
          pin17: ['SHIELD1', 'SH'],
          pin18: ['SHIELD2', 'SH'],
          pin19: ['SHIELD3', 'SH'],
          pin20: ['SHIELD4', 'SH'],
        }}
        schPinArrangement={{
          rightSide: {
            direction: 'top-to-bottom',
            pins: [
              'VBUS_A4',
              'VBUS_A9',
              'VBUS_B4',
              'VBUS_B9',
              'CC1',
              'CC2',
              'DP_A6',
              'DP_B6',
              'DM_A7',
              'DM_B7',
              'SBU1',
              'SBU2',
            ],
          },
          leftSide: {
            direction: 'top-to-bottom',
            pins: [
              'SHIELD1',
              'SHIELD2',
              'SHIELD3',
              'SHIELD4',
              'GND_A1',
              'GND_A12',
              'GND_B1',
              'GND_B12',
            ],
          },
        }}
        noConnect={['SBU1', 'SBU2']}
        connections={{
          GND_A1: 'net.GND',
          GND_A12: 'net.GND',
          GND_B1: 'net.GND',
          GND_B12: 'net.GND',
          VBUS_A4: 'net.VBUS',
          VBUS_A9: 'net.VBUS',
          VBUS_B4: 'net.VBUS',
          VBUS_B9: 'net.VBUS',
          CC1: 'net.CC1',
          CC2: 'net.CC2',
          DP_A6: 'net.USB_DP',
          DP_B6: 'net.USB_DP',
          DM_A7: 'net.USB_DM',
          DM_B7: 'net.USB_DM',
          SHIELD1: 'net.GND',
          SHIELD2: 'net.GND',
          SHIELD3: 'net.GND',
          SHIELD4: 'net.GND',
        }}
      />
      <resistor
        name='R1'
        resistance='5.1k'
        footprint='0402'
        supplierPartNumbers={passive('5.1k 0402')}
        pcbX={-24.8}
        pcbY={6.9}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.CC1', pin2: 'net.GND' }}
      />
      <resistor
        name='R2'
        resistance='5.1k'
        footprint='0402'
        supplierPartNumbers={passive('5.1k 0402')}
        pcbX={-23.6}
        pcbY={6.9}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.CC2', pin2: 'net.GND' }}
      />

      <chip
        name='U5'
        manufacturerPartNumber={parts.usbEsd.mpn}
        supplierPartNumbers={jlc(parts.usbEsd)}
        footprint='kicad:Package_TO_SOT_SMD/SOT-23-6'
        pcbX={-23.4}
        pcbY={2.6}
        schSectionName={section}
        pinLabels={{
          pin1: 'IO1_A',
          pin2: 'GND',
          pin3: 'IO2_A',
          pin4: 'IO2_B',
          pin5: 'VBUS',
          pin6: 'IO1_B',
        }}
        schPinArrangement={{
          leftSide: { direction: 'top-to-bottom', pins: ['IO1_A', 'IO2_A'] },
          rightSide: { direction: 'top-to-bottom', pins: ['IO1_B', 'IO2_B'] },
          topSide: { direction: 'left-to-right', pins: ['VBUS'] },
          bottomSide: { direction: 'left-to-right', pins: ['GND'] },
        }}
        connections={{
          IO1_A: 'net.USB_DP',
          IO1_B: 'net.USB_DP',
          IO2_A: 'net.USB_DM',
          IO2_B: 'net.USB_DM',
          VBUS: 'net.VBUS',
          GND: 'net.GND',
        }}
      />

      {/* The cell reaches the board through a BT2.0 pigtail soldered to these two pads. */}
      <connector
        name='J2'
        manufacturerPartNumber='BT2.0 pigtail'
        pcbX={0}
        pcbY={0}
        cadModel={null}
        doNotPlace
        schSectionName={section}
        pinLabels={{ pin1: 'POS', pin2: 'NEG' }}
        connections={{ POS: 'net.VBAT', NEG: 'net.GND' }}
        footprint={
          <footprint>
            <smtpad
              portHints={['pin1']}
              shape='rect'
              width={1.8}
              height={2.8}
              pcbX={fc.batteryPads[0].x}
              pcbY={fc.batteryPads[0].y}
            />
            <smtpad
              portHints={['pin2']}
              shape='rect'
              width={1.8}
              height={2.8}
              pcbX={fc.batteryPads[1].x}
              pcbY={fc.batteryPads[1].y}
            />
          </footprint>
        }
      />
      <capacitor
        name='C1'
        capacitance='22uF'
        footprint='0805'
        supplierPartNumbers={passive('22uF 0805')}
        pcbX={-21.8}
        pcbY={-8.0}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.VBAT', pin2: 'net.GND' }}
      />

      <capacitor
        name='C21'
        capacitance='100uF'
        footprint='1206'
        supplierPartNumbers={passive('100uF 1206')}
        pcbX={-21.6}
        pcbY={-4.3}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.VBAT', pin2: 'net.GND' }}
      />
      <diode
        name='D5'
        schottky
        manufacturerPartNumber={parts.usbDiode.mpn}
        supplierPartNumbers={jlc(parts.usbDiode)}
        footprint='sod323'
        pcbX={-22.2}
        pcbY={4.8}
        pcbRotation={0}
        schSectionName={section}
        connections={{ anode: 'net.VBUS', cathode: 'net.VSYS' }}
      />
      <resistor
        name='R3'
        resistance='100k'
        footprint='0402'
        supplierPartNumbers={passive('100k 0402')}
        pcbX={-21.8}
        pcbY={6.6}
        schSectionName={section}
        connections={{ pin1: 'net.VBUS', pin2: 'net.GND' }}
      />
      <mosfet
        name='Q5'
        channelType='p'
        mosfetMode='enhancement'
        manufacturerPartNumber={parts.powerPathFet.mpn}
        supplierPartNumbers={jlc(parts.powerPathFet)}
        footprint='sot23'
        pcbX={-23.4}
        pcbY={-0.6}
        schSectionName={section}
        pinLabels={{ pin1: 'gate', pin2: 'source', pin3: 'drain' }}
        connections={{
          gate: 'net.VBUS',
          source: 'net.VSYS',
          drain: 'net.VBAT',
        }}
      />
      <capacitor
        name='C2'
        capacitance='4.7uF'
        footprint='0603'
        supplierPartNumbers={passive('4.7uF 0603')}
        pcbX={-19.8}
        pcbY={3.3}
        schSectionName={section}
        connections={{ pin1: 'net.VSYS', pin2: 'net.GND' }}
      />
      <chip
        name='U3'
        manufacturerPartNumber={parts.ldo.mpn}
        supplierPartNumbers={jlc(parts.ldo)}
        footprint='sot23_5'
        pcbX={-19.6}
        pcbY={0.5}
        schSectionName={section}
        pinLabels={{
          pin1: 'IN',
          pin2: 'GND',
          pin3: 'EN',
          pin4: 'NC',
          pin5: 'OUT',
        }}
        schPinArrangement={{
          leftSide: { direction: 'top-to-bottom', pins: ['IN', 'EN'] },
          rightSide: { direction: 'top-to-bottom', pins: ['OUT', 'NC'] },
          bottomSide: { direction: 'left-to-right', pins: ['GND'] },
        }}
        noConnect={['NC']}
        connections={{
          IN: 'net.VSYS',
          EN: 'net.VSYS',
          GND: 'net.GND',
          OUT: 'net.V3V3',
        }}
      />
      <capacitor
        name='C3'
        capacitance='4.7uF'
        footprint='0603'
        supplierPartNumbers={passive('4.7uF 0603')}
        pcbX={-16.6}
        pcbY={1.3}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />

      <resistor
        name='R4'
        resistance='10k'
        footprint='0402'
        supplierPartNumbers={passive('10k 0402')}
        pcbX={-18.4}
        pcbY={-2.9}
        schSectionName={section}
        connections={{ pin1: 'net.VBAT', pin2: 'net.VBAT_ADC' }}
      />
      <resistor
        name='R5'
        resistance='1k'
        footprint='0402'
        supplierPartNumbers={passive('1k 0402')}
        pcbX={-18.4}
        pcbY={-3.9}
        schSectionName={section}
        connections={{ pin1: 'net.VBAT_ADC', pin2: 'net.GND' }}
      />
      <capacitor
        name='C4'
        capacitance='100nF'
        footprint='0402'
        supplierPartNumbers={passive('100nF 0402')}
        pcbX={-19.6}
        pcbY={-3.4}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.VBAT_ADC', pin2: 'net.GND' }}
      />
    </>
  );
}
