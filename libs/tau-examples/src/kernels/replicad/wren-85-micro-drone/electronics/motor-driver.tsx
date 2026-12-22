/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */
import { jlc, parts, passive } from './parts.js';

const section = 'motors';

type Placement = { x: number; y: number; rotation?: number };

/**
 * One brushed-motor driver, the Crazyflie 2.1's low-side switch sized up for an 8520 motor:
 * the MCU's PWM reaches the gate of an AO3400A (5.7 A, 48 mΩ at 2.5 V gate drive) through a
 * series resistor, a 10 k pull-down keeps the motor off while the MCU boots or sits in the
 * bootloader, and a 2 A Schottky across the motor carries the winding's current while the
 * switch is off. The motor leads solder to two pads on the underside beside the deck's slot.
 */
export function MotorDriver({
  index,
  fet,
  diode,
  gateResistor,
  pulldown,
  pads,
}: {
  index: number;
  fet: Placement;
  diode: Placement;
  gateResistor: Placement;
  pulldown: Placement;
  pads: Placement;
}) {
  const pwm = `net.MOTOR${index}`;
  const gate = `net.M${index}_GATE`;
  const negative = `net.M${index}_NEG`;
  return (
    <>
      <mosfet
        name={`Q${index}`}
        channelType='n'
        mosfetMode='enhancement'
        manufacturerPartNumber={parts.motorFet.mpn}
        supplierPartNumbers={jlc(parts.motorFet)}
        footprint='sot23'
        pcbX={fet.x}
        pcbY={fet.y}
        pcbRotation={fet.rotation ?? 0}
        schSectionName={section}
        pinLabels={{ pin1: 'gate', pin2: 'source', pin3: 'drain' }}
        connections={{ gate, source: 'net.GND', drain: negative }}
      />
      <resistor
        name={`R${index + 20}`}
        resistance='100'
        footprint='0402'
        supplierPartNumbers={passive('100 0402')}
        pcbX={gateResistor.x}
        pcbY={gateResistor.y}
        pcbRotation={gateResistor.rotation ?? 0}
        schSectionName={section}
        connections={{ pin1: pwm, pin2: gate }}
      />
      <resistor
        name={`R${index + 10}`}
        resistance='10k'
        footprint='0402'
        supplierPartNumbers={passive('10k 0402')}
        pcbX={pulldown.x}
        pcbY={pulldown.y}
        pcbRotation={pulldown.rotation ?? 0}
        schSectionName={section}
        connections={{ pin1: gate, pin2: 'net.GND' }}
      />
      <diode
        name={`D${index}`}
        schottky
        manufacturerPartNumber={parts.motorDiode.mpn}
        supplierPartNumbers={jlc(parts.motorDiode)}
        footprint='kicad:Diode_SMD/D_SOD-123F'
        pcbX={diode.x}
        pcbY={diode.y}
        pcbRotation={diode.rotation ?? 0}
        schSectionName={section}
        // KiCad's SOD-123F puts the cathode (the band) on pad 1.
        connections={{ pin1: 'net.VBAT', pin2: negative }}
      />
      <connector
        name={`M${index}`}
        layer='bottom'
        pcbX={pads.x}
        pcbY={pads.y}
        cadModel={null}
        doNotPlace
        schSectionName={section}
        pinLabels={{ pin1: 'POS', pin2: 'NEG' }}
        connections={{ POS: 'net.VBAT', NEG: negative }}
        footprint={
          <footprint insertionDirection='from_above'>
            <smtpad
              portHints={['pin1']}
              shape='rect'
              width={1.1}
              height={1.9}
              pcbX={-0.95}
              pcbY={0}
            />
            <smtpad
              portHints={['pin2']}
              shape='rect'
              width={1.1}
              height={1.9}
              pcbX={0.95}
              pcbY={0}
            />
          </footprint>
        }
      />
    </>
  );
}
