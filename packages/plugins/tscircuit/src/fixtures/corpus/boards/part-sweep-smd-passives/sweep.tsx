/* oxlint-disable typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */

/**
 * A part render sweep board (2026-12-13): SMD resistors, capacitors, inductors and a fuse across their size codes, beside `kicad:` parts. The corpus baseline records each part's model source.
 *
 * @returns The board.
 */
export function SmdPassives() {
  const sizes = ['0201', '0402', '0603', '0805', '1206', '1210', '2010', '2512'];
  const caps = ['0201', '0402', '0603', '0805', '1206', '1210', '1812'];
  const inductors = ['0402', '0603', '0805', '1206'];
  return (
    <board width='72mm' height='44mm'>
      {sizes.map((size, i) => (
        <resistor key={size} name={`R${size}`} resistance='10k' footprint={size} pcbX={-30 + i * 8.5} pcbY={15} />
      ))}
      {caps.map((size, i) => (
        <capacitor key={size} name={`C${size}`} capacitance='100nF' footprint={size} pcbX={-30 + i * 8.5} pcbY={6} />
      ))}
      {inductors.map((size, i) => (
        <inductor key={size} name={`L${size}`} inductance='10uH' footprint={size} pcbX={-30 + i * 8.5} pcbY={-3} />
      ))}
      <fuse name='F1206' currentRating='1A' footprint='1206' pcbX={4} pcbY={-3} />
      <capacitor
        name='CELEC'
        capacitance='47uF'
        polarized
        footprint='kicad:Capacitor_SMD/CP_Elec_6.3x5.4'
        pcbX={-24}
        pcbY={-14}
      />
      <inductor
        name='LXAL7070'
        inductance='4.7uH'
        footprint='kicad:Inductor_SMD/L_Coilcraft_XAL7070-XXX'
        pcbX={-10}
        pcbY={-14}
      />
      <inductor
        name='LSRN6045'
        inductance='10uH'
        footprint='kicad:Inductor_SMD/L_Bourns_SRN6045TA'
        pcbX={4}
        pcbY={-14}
      />
      <inductor
        name='LSRN4018'
        inductance='10uH'
        footprint='kicad:Inductor_SMD/L_Bourns-SRN4018'
        pcbX={16}
        pcbY={-14}
      />
      <capacitor name='CTANT' capacitance='10uF' polarized footprint='smb' pcbX={27} pcbY={-14} />
    </board>
  );
}
