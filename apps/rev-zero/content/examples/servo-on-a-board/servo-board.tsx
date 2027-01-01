// The circuit of the servo on a Pico, on a board of its own. The Pico, the servo and the USB port are parts of the library:
// each has the name that a shop calls it by, and with it come its pins and its numbers.

export default () => (
  <board width='110mm' height='70mm'>
    <chip
      name='Host'
      manufacturerPartNumber='USB port, 5 V'
      pcbX={-45}
      pcbY={20}
      connections={{ VBUS: 'net.V5', GND: 'net.GND' }}
    />
    <chip
      name='Pico'
      manufacturerPartNumber='Raspberry Pi Pico WH'
      pcbX={-10}
      pinLabels={{ pin20: 'GP15', pin38: 'GND38', pin40: 'VBUS' }}
      connections={{ GP15: 'net.SERVO_SIG', VBUS: 'net.V5', GND38: 'net.GND' }}
    />
    <connector
      name='Servo'
      manufacturerPartNumber='SG90'
      pcbX={40}
      pcbY={-30}
      connections={{ SIG: 'net.SERVO_SIG', VCC: 'net.V5', GND: 'net.GND' }}
    />
    {/* It gives what the servo takes at once when it starts, so that the port's volts stay up. */}
    <capacitor
      name='C1'
      capacitance='470uF'
      maxVoltageRating='16V'
      polarized
      footprint='radial_p5.08mm'
      pcbX={20}
      pcbY={20}
      connections={{ pos: 'net.V5', neg: 'net.GND' }}
    />
    <net name='GND' isGroundNet />
    <net name='V5' isPowerNet />
  </board>
);
