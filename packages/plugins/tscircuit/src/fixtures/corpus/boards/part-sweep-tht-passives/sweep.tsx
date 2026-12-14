/* oxlint-disable typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */

/**
 * A part render sweep board (2026-12-13): Through-hole passives, crystals, a buzzer and a battery with no footprint. The corpus baseline records each part's model source.
 *
 * @returns The board.
 */
export function ThtPassives() {
  return (
    <board width='70mm' height='46mm'>
      <resistor name='RAXIAL' resistance='4.7k' footprint='axial' pcbX={-22} pcbY={15} />
      <resistor
        name='RDIN0207'
        resistance='4.7k'
        footprint='kicad:Resistor_THT/R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal'
        pcbX={2}
        pcbY={15}
      />
      <capacitor name='CRADIAL' capacitance='100nF' footprint='radial' pcbX={24} pcbY={15} />
      <capacitor
        name='CEL5'
        capacitance='10uF'
        polarized
        footprint='kicad:Capacitor_THT/CP_Radial_D5.0mm_P2.00mm'
        pcbX={-26}
        pcbY={2}
      />
      <capacitor
        name='CEL8'
        capacitance='100uF'
        polarized
        footprint='kicad:Capacitor_THT/CP_Radial_D8.0mm_P3.50mm'
        pcbX={-14}
        pcbY={2}
      />
      <capacitor name='CELECFP' capacitance='100uF' polarized footprint='electrolytic' pcbX={-1} pcbY={2} />
      <potentiometer name='RV1' maxResistance='10k' footprint='potentiometer' pcbX={14} pcbY={2} />
      <crystal name='XHC49' frequency='16MHz' loadCapacitance='18pF' footprint='hc49' pcbX={-24} pcbY={-12} />
      <crystal
        name='X3225'
        frequency='16MHz'
        loadCapacitance='18pF'
        pinVariant='four_pin'
        footprint='kicad:Crystal/Crystal_SMD_3225-4Pin_3.2x2.5mm'
        pcbX={-12}
        pcbY={-12}
      />
      <chip name='BZ1' footprint='kicad:Buzzer_Beeper/Buzzer_12x9.5RM7.6' pcbX={4} pcbY={-12} />
      <battery name='BAT1' standard='CR2032' pcbX={24} pcbY={-10} />
    </board>
  );
}
