/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */

const section = 'motors';

type Placement = { x: number; y: number; rotation?: number };

/**
 * One brushed-motor driver: a low-side N-MOSFET switched by the MCU's PWM, a gate pull-down
 * that keeps the motor off while the MCU boots, a flyback Schottky across the motor, and two
 * solder pads on the underside beside the shell's lead hole for that motor.
 */
export function MotorDriver({
  index,
  fet,
  diode,
  pulldown,
  pads,
}: {
  index: number;
  fet: Placement;
  diode: Placement;
  pulldown: Placement;
  pads: Placement;
}) {
  const gate = `net.MOTOR${index}`;
  const negative = `net.M${index}_NEG`;
  return (
    <>
      <mosfet
        name={`Q${index}`}
        channelType='n'
        mosfetMode='enhancement'
        manufacturerPartNumber='SI2302CDS'
        footprint='sot23'
        pcbX={fet.x}
        pcbY={fet.y}
        pcbRotation={fet.rotation ?? 0}
        schSectionName={section}
        pinLabels={{ pin1: 'gate', pin2: 'source', pin3: 'drain' }}
        connections={{ gate, source: 'net.GND', drain: negative }}
      />
      <resistor
        name={`R${index + 10}`}
        resistance='10k'
        footprint='0402'
        pcbX={pulldown.x}
        pcbY={pulldown.y}
        pcbRotation={pulldown.rotation ?? 0}
        schSectionName={section}
        connections={{ pin1: gate, pin2: 'net.GND' }}
      />
      <diode
        name={`D${index}`}
        schottky
        manufacturerPartNumber='B5819WS'
        footprint='sod323'
        pcbX={diode.x}
        pcbY={diode.y}
        pcbRotation={diode.rotation ?? 0}
        schSectionName={section}
        connections={{ anode: negative, cathode: 'net.VBAT' }}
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
          <footprint>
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
