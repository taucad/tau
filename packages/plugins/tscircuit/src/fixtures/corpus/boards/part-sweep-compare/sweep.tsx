/* oxlint-disable typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */

/**
 * A part render sweep board (2026-12-13): Footprinter parts beside the `kicad:` footprint of the same part. The corpus baseline records each part's model source.
 *
 * @returns The board.
 */
export function Compare() {
  return (
    <board width='70mm' height='40mm'>
      <capacitor name='C_builtin' capacitance='100nF' footprint='0603' pcbX={-28} pcbY={12} />
      <capacitor
        name='C_pack'
        capacitance='100nF'
        footprint='kicad:Capacitor_SMD/C_0603_1608Metric'
        pcbX={-20}
        pcbY={12}
      />
      <chip name='TSSOP_builtin' footprint='tssop16' pcbX={-8} pcbY={12} />
      <chip name='TSSOP_pack' footprint='kicad:Package_SO/TSSOP-16_4.4x5mm_P0.65mm' pcbX={4} pcbY={12} />
      <chip name='MSOP_builtin' footprint='msop8' pcbX={16} pcbY={12} />
      <chip name='MSOP_pack' footprint='kicad:Package_SO/MSOP-8_3x3mm_P0.65mm' pcbX={26} pcbY={12} />
      <transistor name='SOT89_builtin' type='npn' footprint='sot89' pcbX={-28} pcbY={0} />
      <chip name='SOT89_pack' footprint='kicad:Package_TO_SOT_SMD/SOT-89-3' pcbX={-18} pcbY={0} />
      <transistor name='TO92_builtin' type='npn' footprint='to92' pcbX={-6} pcbY={0} />
      <chip name='TO92_pack' footprint='kicad:Package_TO_SOT_THT/TO-92_Inline' pcbX={4} pcbY={0} />
      <chip name='DPAK_builtin' footprint='dpak' pcbX={16} pcbY={0} />
      <chip name='DPAK_pack' footprint='kicad:Package_TO_SOT_SMD/TO-252-2' pcbX={28} pcbY={0} />
      <diode name='MELF_builtin' footprint='melf' pcbX={-28} pcbY={-12} />
      <chip name='SMA_chip' footprint='sma' pcbX={-18} pcbY={-12} />
      <led name='LED5050_builtin' color='white' footprint='led5050' pcbX={-6} pcbY={-12} />
      <capacitor
        name='CTANT_pack'
        capacitance='10uF'
        polarized
        footprint='kicad:Capacitor_Tantalum_SMD/CP_EIA-3528-21_Kemet-B'
        pcbX={6}
        pcbY={-12}
      />
      <capacitor
        name='CDISC_pack'
        capacitance='100nF'
        footprint='kicad:Capacitor_THT/C_Disc_D5.0mm_W2.5mm_P5.00mm'
        pcbX={18}
        pcbY={-12}
      />
      <chip name='USBMICRO_pack' footprint='kicad:Connector_USB/USB_Micro-B_Molex-105017-0001' pcbX={30} pcbY={-12} />
    </board>
  );
}
