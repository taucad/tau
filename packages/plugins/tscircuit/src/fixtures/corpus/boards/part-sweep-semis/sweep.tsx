/* oxlint-disable typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */

/**
 * A part render sweep board (2026-12-13): Diodes, LEDs, transistors and IC packages. The corpus baseline records each part's model source.
 *
 * @returns The board.
 */
export function Semis() {
  const diodes = ['sod123', 'sod323', 'sod523', 'sma', 'smb', 'smc', 'minimelf', 'melf'];
  const leds = [
    ['red', '0603'],
    ['green', '0603'],
    ['blue', '0603'],
    ['yellow', '0603'],
    ['white', '0603'],
    ['orange', '1206'],
  ];
  const ics = ['soic8', 'tssop16', 'msop8', 'qfn32', 'lqfp48', 'dip8', 'sot363'];
  return (
    <board width='84mm' height='62mm'>
      {diodes.map((fp, i) => (
        <diode key={fp} name={`D_${fp}`} footprint={fp} pcbX={-34 + i * 9.5} pcbY={24} />
      ))}
      <diode name='D_DO41' footprint='kicad:Diode_THT/D_DO-41_SOD81_P10.16mm_Horizontal' pcbX={-30} pcbY={14} />
      {leds.map(([color, fp], i) => (
        <led key={color} name={`LED_${color}`} color={color} footprint={fp} pcbX={-14 + i * 6} pcbY={14} />
      ))}
      <led name='LED3MM' color='green' footprint='kicad:LED_THT/LED_D3.0mm' pcbX={24} pcbY={14} />
      <led name='LED5MM' color='blue' footprint='kicad:LED_THT/LED_D5.0mm' pcbX={33} pcbY={14} />
      <led
        name='WS2812B'
        color='white'
        footprint='kicad:LED_SMD/LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm'
        pcbX={-32}
        pcbY={3}
      />
      <led name='LED5050' color='white' footprint='led5050' pcbX={-23} pcbY={3} />
      <transistor name='Q_SOT23' type='npn' footprint='sot23' pcbX={-14} pcbY={3} />
      <transistor name='Q_TO92' type='npn' footprint='to92' pcbX={-6} pcbY={3} />
      <transistor name='Q_SOT89' type='npn' footprint='sot89' pcbX={2} pcbY={3} />
      <chip name='U_SOT223' footprint='sot223' pcbX={11} pcbY={3} />
      <chip name='U_TO220' footprint='to220' pcbX={22} pcbY={3} />
      <chip name='U_DPAK' footprint='dpak' pcbX={33} pcbY={3} />
      {ics.map((fp, i) => (
        <chip key={fp} name={`U_${fp}`} footprint={fp} pcbX={-33 + i * 11} pcbY={-14} />
      ))}
    </board>
  );
}
