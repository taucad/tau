// The lamp of lamp.usda, in the other language.
export default () => (
  <group>
    <battery name='BT1' voltage='9V' />
    <resistor name='R1' resistance='470' />
    <led name='D1' color='red' />
    <trace from='BT1.pos' to='R1.pin1' />
    <trace from='R1.pin2' to='D1.anode' />
    <net name='GND' isGroundNet />
    <net name='V9' isPowerNet />
    <trace from='BT1.pos' to='net.V9' />
    <trace from='BT1.neg' to='net.GND' />
    <trace from='D1.cathode' to='net.GND' />
  </group>
);
