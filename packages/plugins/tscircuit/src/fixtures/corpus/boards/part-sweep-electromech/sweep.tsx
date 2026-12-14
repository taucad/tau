/* oxlint-disable typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */

/**
 * A part render sweep board (2026-12-13): Connectors and switches. The corpus baseline records each part's model source.
 *
 * @returns The board.
 */
export function Electromech() {
  return (
    <board width='92mm' height='64mm'>
      <pinheader name='J_PIN4' pinCount={4} footprint='pinrow4' pcbX={-36} pcbY={24} />
      <pinheader name='J_FEM4' pinCount={4} gender='female' footprint='pinrow4_female' pcbX={-24} pcbY={24} />
      <chip
        name='J_2X5'
        footprint='kicad:Connector_PinHeader_2.54mm/PinHeader_2x05_P2.54mm_Vertical'
        pcbX={-10}
        pcbY={24}
      />
      <chip name='J_PH' footprint='kicad:Connector_JST/JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical' pcbX={4} pcbY={24} />
      <chip name='J_XH' footprint='kicad:Connector_JST/JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical' pcbX={16} pcbY={24} />
      <chip
        name='J_SH'
        footprint='kicad:Connector_JST/JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal'
        pcbX={30}
        pcbY={24}
      />
      <chip
        name='J_USBC'
        footprint='kicad:Connector_USB/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal'
        pcbX={-34}
        pcbY={8}
      />
      <chip name='J_USBMICRO' footprint='usbmicro' pcbX={-20} pcbY={8} />
      <chip name='J_BARREL' footprint='kicad:Connector_BarrelJack/BarrelJack_Horizontal' pcbX={-2} pcbY={8} />
      <chip name='J_SD' footprint='kicad:Connector_Card/microSD_HC_Hirose_DM3AT-SF-PEJM5' pcbX={22} pcbY={8} />
      <chip name='J_UFL' footprint='kicad:Connector_Coaxial/U.FL_Hirose_U.FL-R-SMT-1_Vertical' pcbX={38} pcbY={10} />
      <chip name='J_TERM' footprint='pinrow2_p5.08mm' pcbX={-34} pcbY={-10} />
      <pushbutton name='SW_PUSH' footprint='pushbutton' pcbX={-20} pcbY={-10} />
      <chip name='SW_TL3342' footprint='kicad:Button_Switch_SMD/SW_SPST_TL3342' pcbX={-8} pcbY={-10} />
      <chip name='SW_PCM12' footprint='kicad:Button_Switch_SMD/SW_SPDT_PCM12' pcbX={2} pcbY={-10} />
      <chip name='SW_SLIDE' footprint='smdslideswitch' pcbX={12} pcbY={-10} />
      <chip name='U_ESP32' footprint='kicad:RF_Module/ESP32-WROOM-32' pcbX={30} pcbY={-14} />
    </board>
  );
}
