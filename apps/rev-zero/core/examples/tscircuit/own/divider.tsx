// A circuit inside others. What is called R1 here is no other R1.
export const Divider = ({ name, pcbX = -5, pcbY = 12 }: { name: string; pcbX?: number; pcbY?: number }) => (
  <subcircuit name={name} pcbX={pcbX} pcbY={pcbY}>
    <resistor name='R1' resistance='10k' tolerance='1%' footprint='0402' pcbX={-2} />
    <resistor
      name='R2'
      resistance='3.3k'
      tolerance='1%'
      footprint='0402'
      pcbX={2}
      connections={{ pin1: '.R1 > .pin2' }}
    />
    <trace from='R1.pin2' to='net.MID' />
  </subcircuit>
);

export default () => (
  <board>
    <Divider name='A' />
    <Divider name='B' pcbY={-12} />
    <trace from='.A > .R1 > .pin1' to='net.VIN' />
    <trace from='.B > .R1 > .pin1' to='net.VIN' />
    <trace from='.A > .R2 > .pin2' to='net.GND' />
    <trace from='.B > .R2 > .pin2' to='net.GND' />
    <silkscreentext text='two halves' pcbY={20} />
  </board>
);
