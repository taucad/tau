// One of each kind of part that Rev0 reads, with its plus the other way round where a footprint says so.
import { Divider } from './divider';

export default () => (
  <board width='90mm' height='50mm'>
    <battery name='BT1' voltage='9V' footprint='pinrow2' pcbX={-38} />
    <voltagesource name='VS1' voltage='5V' pcbX={-38} pcbY={15} />
    <fuse name='F1' currentRating='1A' voltageRating='24V' footprint='1206' pcbX={-30} />
    <switch name='SW1' footprint='pinrow2' pcbX={-24} />
    <pushbutton
      name='BTN1'
      footprint='pushbutton'
      internallyConnectedPins={[
        ['pin1', 'pin2'],
        ['pin3', 'pin4'],
      ]}
      pcbX={-14}
    />
    <potentiometer name='RV1' maxResistance='10k' pinVariant='three_pin' footprint='pinrow3' pcbX={0} />
    <transistor name='Q1' type='npn' footprint='sot23' pcbX={8} />
    <mosfet name='M1' channelType='n' mosfetMode='enhancement' footprint='sot23' pcbX={14} />
    <crystal name='X1' frequency='16MHz' footprint='hc49' pcbX={22} />
    <inductor name='L1' inductance='10uH' maxCurrentRating='2A' footprint='1210' pcbX={30} />
    <diode name='D1' schottky footprint='sod123' pcbX={36} />
    <led name='D2' color='green' footprint='led0603_positivepin2' pcbX={36} pcbY={10} />
    <capacitor
      name='C1'
      capacitance='10uF'
      maxVoltageRating='25V'
      polarized
      footprint='1210_positivepin2'
      pcbX={30}
      pcbY={10}
    />
    <pinheader name='J1' pinCount={4} pinLabels={['GND', 'VCC', 'SDA', 'SCL']} pcbX={0} pcbY={-15} />
    <chip
      name='U1'
      footprint='soic8'
      layer='bottom'
      pcbX={15}
      pcbY={-12}
      pcbRotation={90}
      noConnect={['pin5']}
      pinAttributes={{ pin8: { requiresPower: true }, pin4: { requiresGround: true } }}
    />
    <testpoint name='TP1' pcbX={25} pcbY={-12} />
    <solderjumper name='JP1' footprint='solderjumper2' bridged pcbX={-20} pcbY={-15} />
    <Divider name='Half' />
    <trace from='BT1.pos' to='F1.pin1' />
    <trace from='F1.pin2' to='SW1.pin1' />
    <trace from='SW1.pin2' to='net.VCC' />
    <trace from='BTN1.pin1' to='net.VCC' />
    <trace from='BTN1.pin3' to='RV1.pin1' />
    <trace from='RV1.pin2' to='Q1.base' />
    <trace from='RV1.pin3' to='net.GND' />
    <trace from='Q1.collector' to='net.VCC' />
    <trace from='Q1.emitter' to='M1.gate' />
    <trace from='M1.drain' to='L1.pin1' />
    <trace from='M1.source' to='net.GND' />
    <trace from='L1.pin2' to='D1.cathode' />
    <trace from='D1.anode' to='D2.cathode' />
    <trace from='D2.anode' to='C1.pos' />
    <trace from='C1.neg' to='net.GND' />
    <trace from='X1.pin1' to='U1.pin1' />
    <trace from='X1.pin2' to='U1.pin2' />
    <trace from='U1.pin4' to='JP1.pin1' />
    <trace from='JP1.pin2' to='net.GND' />
    <trace from='U1.pin8' to='J1.VCC' />
    <trace from='J1.GND' to='net.GND' />
    <trace from='TP1.pin1' to='J1.SDA' />
    <trace from='BT1.neg' to='net.GND' />
    <trace from='VS1.pin1' to='.Half > .R1 > .pin1' />
    <trace from='VS1.pin2' to='net.GND' />
    <trace from='.Half > .R2 > .pin2' to='net.GND' />
  </board>
);
