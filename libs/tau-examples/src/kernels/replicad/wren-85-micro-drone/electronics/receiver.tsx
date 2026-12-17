/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/* eslint-disable @typescript-eslint/naming-convention -- Pin labels and connection keys are the parts' datasheet pin names. */

const section = 'receiver';

/**
 * ExpressLRS 2.4 GHz receiver: SX1281 on SPI2 with its 52 MHz crystal, the DC-DC inductor,
 * and a pi match into a U.FL socket. The package is turned so RFIO faces the nose.
 */
export function Receiver() {
  return (
    <>
      <chip
        name='U4'
        manufacturerPartNumber='SX1281IMLTRT'
        footprint='qfn24_w4.3mm_h4.3mm_p0.5mm_pl0.6mm_pw0.25mm_thermalpad2.5mmx2.5mm'
        pcbX={11.5}
        pcbY={0}
        pcbRotation={-90}
        schSectionName={section}
        schWidth={2.2}
        pinLabels={{
          pin1: 'VR_PA',
          pin2: 'VDD_IN',
          pin3: 'NRESET',
          pin4: 'XTA',
          pin5: 'GND1',
          pin6: 'XTB',
          pin7: 'BUSY',
          pin8: 'DIO1',
          pin9: 'DIO2',
          pin10: 'DIO3',
          pin11: 'VBAT_IO',
          pin12: 'DCC_FB',
          pin13: 'GND2',
          pin14: 'DCC_SW',
          pin15: 'VBAT',
          pin16: 'MISO',
          pin17: 'MOSI',
          pin18: 'SCK',
          pin19: 'NSS',
          pin20: 'GND3',
          pin21: 'GND4',
          pin22: 'RFIO',
          pin23: 'GND5',
          pin24: 'GND6',
          pin25: 'EP',
        }}
        schPinArrangement={{
          leftSide: {
            direction: 'top-to-bottom',
            pins: [
              'NSS',
              'SCK',
              'MOSI',
              'MISO',
              'NRESET',
              'BUSY',
              'DIO1',
              'DIO2',
              'DIO3',
              'XTA',
              'XTB',
            ],
          },
          rightSide: {
            direction: 'top-to-bottom',
            pins: [
              'RFIO',
              'VR_PA',
              'VBAT',
              'VBAT_IO',
              'DCC_SW',
              'DCC_FB',
              'VDD_IN',
              'GND1',
              'GND2',
              'GND3',
              'GND4',
              'GND5',
              'GND6',
              'EP',
            ],
          },
        }}
        schPinStyle={{
          NRESET: { marginTop: 0.3 },
          XTA: { marginTop: 0.3 },
          VR_PA: { marginTop: 0.3 },
          VBAT: { marginTop: 0.3 },
          DCC_SW: { marginTop: 0.3 },
          GND1: { marginTop: 0.3 },
        }}
        noConnect={['DIO2', 'DIO3']}
        connections={{
          VR_PA: 'net.RX_VR_PA',
          VDD_IN: 'net.RX_VDD',
          DCC_FB: 'net.RX_VDD',
          DCC_SW: 'net.RX_DCC_SW',
          VBAT: 'net.V3V3',
          VBAT_IO: 'net.V3V3',
          NRESET: 'net.RX_NRESET',
          XTA: 'net.RX_XTA',
          XTB: 'net.RX_XTB',
          BUSY: 'net.RX_BUSY',
          DIO1: 'net.RX_DIO1',
          MISO: 'net.RX_MISO',
          MOSI: 'net.RX_MOSI',
          SCK: 'net.RX_SCK',
          NSS: 'net.RX_NSS',
          RFIO: 'net.RF_IO',
          GND1: 'net.GND',
          GND2: 'net.GND',
          GND3: 'net.GND',
          GND4: 'net.GND',
          GND5: 'net.GND',
          GND6: 'net.GND',
          EP: 'net.GND',
        }}
      />
      <crystal
        name='Y2'
        frequency='52MHz'
        loadCapacitance='10pF'
        pinVariant='four_pin'
        manufacturerPartNumber='X1E000021016700'
        footprint='kicad:Crystal/Crystal_SMD_2520-4Pin_2.5x2.0mm'
        pcbX={10.4}
        pcbY={4.6}
        schSectionName={section}
        connections={{
          pin1: 'net.RX_XTB',
          pin2: 'net.GND',
          pin3: 'net.RX_XTA',
          pin4: 'net.GND',
        }}
      />
      <capacitor
        name='C15'
        capacitance='470pF'
        footprint='0402'
        pcbX={14.1}
        pcbY={3.4}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.RX_VR_PA', pin2: 'net.GND' }}
      />
      <capacitor
        name='C16'
        capacitance='470nF'
        footprint='0402'
        pcbX={13.3}
        pcbY={5.4}
        schSectionName={section}
        connections={{ pin1: 'net.RX_VDD', pin2: 'net.GND' }}
      />
      <inductor
        name='L1'
        inductance='15uH'
        manufacturerPartNumber='MLZ1608M150WT000'
        footprint='0603'
        pcbX={10.2}
        pcbY={-4}
        schSectionName={section}
        connections={{ pin1: 'net.RX_VDD', pin2: 'net.RX_DCC_SW' }}
      />
      <capacitor
        name='C17'
        capacitance='100nF'
        footprint='0402'
        pcbX={14.4}
        pcbY={-3}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />
      <capacitor
        name='C18'
        capacitance='100nF'
        footprint='0402'
        pcbX={8.2}
        pcbY={-2}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.V3V3', pin2: 'net.GND' }}
      />
      <capacitor
        name='C19'
        capacitance='0.8pF'
        footprint='0402'
        pcbX={14.8}
        pcbY={1.5}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.RF_IO', pin2: 'net.GND' }}
      />
      <inductor
        name='L2'
        inductance='2.4nH'
        manufacturerPartNumber='LQP15MN2N4B02D'
        footprint='0402'
        pcbX={15.2}
        pcbY={0.25}
        schSectionName={section}
        connections={{ pin1: 'net.RF_IO', pin2: 'net.RF_ANT' }}
      />
      <capacitor
        name='C20'
        capacitance='0.8pF'
        footprint='0402'
        pcbX={16.3}
        pcbY={-1}
        pcbRotation={90}
        schSectionName={section}
        connections={{ pin1: 'net.RF_ANT', pin2: 'net.GND' }}
      />
      <connector
        name='J3'
        manufacturerPartNumber='U.FL-R-SMT-1'
        footprint='kicad:Connector_Coaxial/U.FL_Hirose_U.FL-R-SMT-1_Vertical'
        pcbX={18.9}
        pcbY={0.25}
        schSectionName={section}
        pinLabels={{ pin1: 'RF', pin2: 'GND' }}
        connections={{ RF: 'net.RF_ANT', GND: 'net.GND' }}
      />
    </>
  );
}
