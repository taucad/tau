/**
 * The KiCad pack's catalogue: which footprints it carries. Which parts use them is not listed here: `#kicad-pack.js`
 * resolves a part by the entry's kind and name, both read from the KiCad name, and by fitting its pads.
 *
 * It lives in the lazily loaded engine so the toolkit stays small; `#kicad-pack.js` loads it on the
 * first lookup. Asset URLs are relative to this module, which sits beside `assets/` both in `src/`
 * and in `dist/`. `build-kicad-pack.ts` builds the assets from these entries.
 */
import type { KicadPackEntry } from '#kicad-pack.js';

/**
 * Every footprint in the pack: common passives, LEDs, diodes, transistor and regulator packages,
 * ICs (SOIC, TSSOP, MSOP, QFN, QFP, DIP), headers and connectors, crystals, switches, inductors and
 * modules.
 * @public
 */
export const kicadCatalog: readonly KicadPackEntry[] = [
  {
    name: 'Resistor_SMD/R_0201_0603Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_0201_0603Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_0201_0603Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_0402_1005Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_0402_1005Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_0402_1005Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_0603_1608Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_0603_1608Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_0603_1608Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_0805_2012Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_0805_2012Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_0805_2012Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_1206_3216Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_1206_3216Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_1206_3216Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_1210_3225Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_1210_3225Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_1210_3225Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_2010_5025Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_2010_5025Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_2010_5025Metric.glb', import.meta.url),
  },
  {
    name: 'Resistor_SMD/R_2512_6332Metric',
    footprint: new URL('../assets/kicad/Resistor_SMD_R_2512_6332Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Resistor_SMD_R_2512_6332Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_0201_0603Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_0201_0603Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_0201_0603Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_0402_1005Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_0402_1005Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_0402_1005Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_0603_1608Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_0603_1608Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_0603_1608Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_0805_2012Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_0805_2012Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_0805_2012Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_1206_3216Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_1206_3216Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_1206_3216Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_1210_3225Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_1210_3225Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_1210_3225Metric.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/C_1812_4532Metric',
    footprint: new URL('../assets/kicad/Capacitor_SMD_C_1812_4532Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_C_1812_4532Metric.glb', import.meta.url),
  },
  {
    name: 'Inductor_SMD/L_0402_1005Metric',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_0402_1005Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_0402_1005Metric.glb', import.meta.url),
  },
  {
    name: 'Inductor_SMD/L_0603_1608Metric',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_0603_1608Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_0603_1608Metric.glb', import.meta.url),
  },
  {
    name: 'Inductor_SMD/L_0805_2012Metric',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_0805_2012Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_0805_2012Metric.glb', import.meta.url),
  },
  {
    name: 'Inductor_SMD/L_1206_3216Metric',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_1206_3216Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_1206_3216Metric.glb', import.meta.url),
  },
  {
    name: 'LED_SMD/LED_0402_1005Metric',
    footprint: new URL('../assets/kicad/LED_SMD_LED_0402_1005Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_SMD_LED_0402_1005Metric.glb', import.meta.url),
    appearance: { lens: { color: [0.895, 0.891, 0.813], form: 'cap' } },
  },
  {
    name: 'LED_SMD/LED_0603_1608Metric',
    footprint: new URL('../assets/kicad/LED_SMD_LED_0603_1608Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_SMD_LED_0603_1608Metric.glb', import.meta.url),
    appearance: { lens: { color: [0.895, 0.891, 0.813], form: 'cap' } },
  },
  {
    name: 'LED_SMD/LED_0805_2012Metric',
    footprint: new URL('../assets/kicad/LED_SMD_LED_0805_2012Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_SMD_LED_0805_2012Metric.glb', import.meta.url),
    appearance: { lens: { color: [0.895, 0.891, 0.813], form: 'cap' } },
  },
  {
    name: 'LED_SMD/LED_1206_3216Metric',
    footprint: new URL('../assets/kicad/LED_SMD_LED_1206_3216Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_SMD_LED_1206_3216Metric.glb', import.meta.url),
    appearance: { lens: { color: [0.895, 0.891, 0.813], form: 'cap' } },
  },
  {
    name: 'LED_SMD/LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm',
    footprint: new URL('../assets/kicad/LED_SMD_LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_SMD_LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm.glb', import.meta.url),
    // KiCad marks the cup floor under the window blue; the real part shows its lead frame through clear epoxy.
    appearance: { lens: { color: [0.137, 0.402, 0.727], form: 'window' } },
  },
  {
    name: 'LED_SMD/LED_RGB_5050-6',
    footprint: new URL('../assets/kicad/LED_SMD_LED_RGB_5050-6.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_SMD_LED_RGB_5050-6.glb', import.meta.url),
    appearance: { lens: { color: [0.137, 0.402, 0.727], form: 'window' } },
  },
  {
    name: 'LED_THT/LED_D3.0mm',
    footprint: new URL('../assets/kicad/LED_THT_LED_D3.0mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_THT_LED_D3.0mm.glb', import.meta.url),
    appearance: { lens: { color: [0.7, 0.1, 0.05], form: 'body' } },
  },
  {
    name: 'LED_THT/LED_D5.0mm',
    footprint: new URL('../assets/kicad/LED_THT_LED_D5.0mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/LED_THT_LED_D5.0mm.glb', import.meta.url),
    appearance: { lens: { color: [0.7, 0.1, 0.05], form: 'body' } },
  },
  {
    name: 'Diode_SMD/D_SOD-123',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SOD-123.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SOD-123.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_SOD-123F',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SOD-123F.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SOD-123F.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_SOD-323',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SOD-323.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SOD-323.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_SOD-523',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SOD-523.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SOD-523.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_SMA',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SMA.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SMA.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_SMB',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SMB.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SMB.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_SMC',
    footprint: new URL('../assets/kicad/Diode_SMD_D_SMC.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_SMC.glb', import.meta.url),
  },
  {
    name: 'Diode_SMD/D_MiniMELF',
    footprint: new URL('../assets/kicad/Diode_SMD_D_MiniMELF.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_MiniMELF.glb', import.meta.url),
    // A glass body with a black cathode band; KiCad paints the glass red and the band pure blue.
    appearance: {
      materials: [
        { color: [0.7, 0.1, 0.05], finish: 'glass' },
        { color: [0, 0, 1], finish: 'black body' },
      ],
    },
  },
  {
    name: 'Diode_SMD/D_MELF',
    footprint: new URL('../assets/kicad/Diode_SMD_D_MELF.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_SMD_D_MELF.glb', import.meta.url),
  },
  {
    name: 'Diode_THT/D_DO-41_SOD81_P10.16mm_Horizontal',
    footprint: new URL('../assets/kicad/Diode_THT_D_DO-41_SOD81_P10.16mm_Horizontal.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Diode_THT_D_DO-41_SOD81_P10.16mm_Horizontal.glb', import.meta.url),
  },
  {
    name: 'Fuse/Fuse_1206_3216Metric',
    footprint: new URL('../assets/kicad/Fuse_Fuse_1206_3216Metric.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Fuse_Fuse_1206_3216Metric.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-23',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-23.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-23.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-23-5',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-23-5.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-23-5.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-23-6',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-23-6.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-23-6.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-323_SC-70',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-323_SC-70.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-323_SC-70.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-363_SC-70-6',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-363_SC-70-6.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-363_SC-70-6.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-89-3',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-89-3.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-89-3.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/SOT-223',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-223.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_SOT-223.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/TO-252-2',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_TO-252-2.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_TO-252-2.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_SMD/TO-263-2',
    footprint: new URL('../assets/kicad/Package_TO_SOT_SMD_TO-263-2.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_SMD_TO-263-2.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_THT/TO-92_Inline',
    footprint: new URL('../assets/kicad/Package_TO_SOT_THT_TO-92_Inline.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_THT_TO-92_Inline.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_THT/TO-92',
    footprint: new URL('../assets/kicad/Package_TO_SOT_THT_TO-92.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_THT_TO-92.glb', import.meta.url),
  },
  {
    name: 'Package_TO_SOT_THT/TO-220-3_Vertical',
    footprint: new URL('../assets/kicad/Package_TO_SOT_THT_TO-220-3_Vertical.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_TO_SOT_THT_TO-220-3_Vertical.glb', import.meta.url),
  },
  {
    name: 'Package_SO/SOIC-8_3.9x4.9mm_P1.27mm',
    footprint: new URL('../assets/kicad/Package_SO_SOIC-8_3.9x4.9mm_P1.27mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_SOIC-8_3.9x4.9mm_P1.27mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/SOIC-14_3.9x8.7mm_P1.27mm',
    footprint: new URL('../assets/kicad/Package_SO_SOIC-14_3.9x8.7mm_P1.27mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_SOIC-14_3.9x8.7mm_P1.27mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/SOIC-16_3.9x9.9mm_P1.27mm',
    footprint: new URL('../assets/kicad/Package_SO_SOIC-16_3.9x9.9mm_P1.27mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_SOIC-16_3.9x9.9mm_P1.27mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/TSSOP-8_4.4x3mm_P0.65mm',
    footprint: new URL('../assets/kicad/Package_SO_TSSOP-8_4.4x3mm_P0.65mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_TSSOP-8_4.4x3mm_P0.65mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/TSSOP-14_4.4x5mm_P0.65mm',
    footprint: new URL('../assets/kicad/Package_SO_TSSOP-14_4.4x5mm_P0.65mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_TSSOP-14_4.4x5mm_P0.65mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/TSSOP-16_4.4x5mm_P0.65mm',
    footprint: new URL('../assets/kicad/Package_SO_TSSOP-16_4.4x5mm_P0.65mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_TSSOP-16_4.4x5mm_P0.65mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/TSSOP-20_4.4x6.5mm_P0.65mm',
    footprint: new URL('../assets/kicad/Package_SO_TSSOP-20_4.4x6.5mm_P0.65mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_TSSOP-20_4.4x6.5mm_P0.65mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/MSOP-8_3x3mm_P0.65mm',
    footprint: new URL('../assets/kicad/Package_SO_MSOP-8_3x3mm_P0.65mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_MSOP-8_3x3mm_P0.65mm.glb', import.meta.url),
  },
  {
    name: 'Package_SO/MSOP-10_3x3mm_P0.5mm',
    footprint: new URL('../assets/kicad/Package_SO_MSOP-10_3x3mm_P0.5mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_SO_MSOP-10_3x3mm_P0.5mm.glb', import.meta.url),
  },
  {
    name: 'Package_SON/WSON-8-1EP_6x5mm_P1.27mm_EP3.4x4.3mm',
    footprint: new URL(
      '../assets/kicad/Package_SON_WSON-8-1EP_6x5mm_P1.27mm_EP3.4x4.3mm.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Package_SON_WSON-8-1EP_6x5mm_P1.27mm_EP3.4x4.3mm.glb', import.meta.url),
  },
  {
    name: 'Package_DFN_QFN/QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm',
    footprint: new URL(
      '../assets/kicad/Package_DFN_QFN_QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Package_DFN_QFN_QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm.glb', import.meta.url),
  },
  {
    name: 'Package_DFN_QFN/QFN-20-1EP_4x4mm_P0.5mm_EP2.5x2.5mm',
    footprint: new URL(
      '../assets/kicad/Package_DFN_QFN_QFN-20-1EP_4x4mm_P0.5mm_EP2.5x2.5mm.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Package_DFN_QFN_QFN-20-1EP_4x4mm_P0.5mm_EP2.5x2.5mm.glb', import.meta.url),
  },
  {
    name: 'Package_DFN_QFN/QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm',
    footprint: new URL(
      '../assets/kicad/Package_DFN_QFN_QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Package_DFN_QFN_QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm.glb', import.meta.url),
  },
  {
    name: 'Package_DFN_QFN/QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm',
    footprint: new URL(
      '../assets/kicad/Package_DFN_QFN_QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Package_DFN_QFN_QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm.glb', import.meta.url),
  },
  {
    name: 'Package_DFN_QFN/QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm',
    footprint: new URL(
      '../assets/kicad/Package_DFN_QFN_QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Package_DFN_QFN_QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm.glb', import.meta.url),
  },
  {
    name: 'Package_QFP/TQFP-32_7x7mm_P0.8mm',
    footprint: new URL('../assets/kicad/Package_QFP_TQFP-32_7x7mm_P0.8mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_QFP_TQFP-32_7x7mm_P0.8mm.glb', import.meta.url),
  },
  {
    name: 'Package_QFP/TQFP-44_10x10mm_P0.8mm',
    footprint: new URL('../assets/kicad/Package_QFP_TQFP-44_10x10mm_P0.8mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_QFP_TQFP-44_10x10mm_P0.8mm.glb', import.meta.url),
  },
  {
    name: 'Package_QFP/LQFP-48_7x7mm_P0.5mm',
    footprint: new URL('../assets/kicad/Package_QFP_LQFP-48_7x7mm_P0.5mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_QFP_LQFP-48_7x7mm_P0.5mm.glb', import.meta.url),
  },
  {
    name: 'Package_QFP/LQFP-64_10x10mm_P0.5mm',
    footprint: new URL('../assets/kicad/Package_QFP_LQFP-64_10x10mm_P0.5mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_QFP_LQFP-64_10x10mm_P0.5mm.glb', import.meta.url),
  },
  {
    name: 'Package_DIP/DIP-8_W7.62mm',
    footprint: new URL('../assets/kicad/Package_DIP_DIP-8_W7.62mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_DIP_DIP-8_W7.62mm.glb', import.meta.url),
  },
  {
    name: 'Package_DIP/DIP-14_W7.62mm',
    footprint: new URL('../assets/kicad/Package_DIP_DIP-14_W7.62mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_DIP_DIP-14_W7.62mm.glb', import.meta.url),
  },
  {
    name: 'Package_DIP/DIP-16_W7.62mm',
    footprint: new URL('../assets/kicad/Package_DIP_DIP-16_W7.62mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Package_DIP_DIP-16_W7.62mm.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_1x02_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x02_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x02_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_1x03_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x03_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x03_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_1x04_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x04_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x04_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_1x06_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x06_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x06_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_1x08_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x08_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x08_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_1x10_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x10_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_1x10_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_2x05_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_2x05_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_2x05_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_PinHeader_2.54mm/PinHeader_2x10_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_2x10_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_PinHeader_2.54mm_PinHeader_2x10_P2.54mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_JST/JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_JST_JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_JST_JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_JST/JST_PH_S2B-PH-K_1x02_P2.00mm_Horizontal',
    footprint: new URL(
      '../assets/kicad/Connector_JST_JST_PH_S2B-PH-K_1x02_P2.00mm_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_JST_JST_PH_S2B-PH-K_1x02_P2.00mm_Horizontal.glb', import.meta.url),
  },
  {
    name: 'Connector_JST/JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_JST_JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_JST_JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical.glb', import.meta.url),
  },
  {
    name: 'Connector_JST/JST_SH_SM03B-SRSS-TB_1x03-1MP_P1.00mm_Horizontal',
    footprint: new URL(
      '../assets/kicad/Connector_JST_JST_SH_SM03B-SRSS-TB_1x03-1MP_P1.00mm_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL(
      '../assets/kicad/Connector_JST_JST_SH_SM03B-SRSS-TB_1x03-1MP_P1.00mm_Horizontal.glb',
      import.meta.url,
    ),
  },
  {
    name: 'Connector_JST/JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal',
    footprint: new URL(
      '../assets/kicad/Connector_JST_JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL(
      '../assets/kicad/Connector_JST_JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal.glb',
      import.meta.url,
    ),
  },
  {
    name: 'Connector_USB/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal',
    footprint: new URL(
      '../assets/kicad/Connector_USB_USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL(
      '../assets/kicad/Connector_USB_USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal.glb',
      import.meta.url,
    ),
  },
  {
    name: 'Connector_BarrelJack/BarrelJack_Horizontal',
    footprint: new URL('../assets/kicad/Connector_BarrelJack_BarrelJack_Horizontal.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Connector_BarrelJack_BarrelJack_Horizontal.glb', import.meta.url),
  },
  {
    name: 'Connector_Card/microSD_HC_Hirose_DM3AT-SF-PEJM5',
    footprint: new URL('../assets/kicad/Connector_Card_microSD_HC_Hirose_DM3AT-SF-PEJM5.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Connector_Card_microSD_HC_Hirose_DM3AT-SF-PEJM5.glb', import.meta.url),
  },
  {
    name: 'Connector_Coaxial/U.FL_Hirose_U.FL-R-SMT-1_Vertical',
    footprint: new URL(
      '../assets/kicad/Connector_Coaxial_U.FL_Hirose_U.FL-R-SMT-1_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Connector_Coaxial_U.FL_Hirose_U.FL-R-SMT-1_Vertical.glb', import.meta.url),
  },
  {
    name: 'TerminalBlock_Phoenix/TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal',
    // KiCad has no 5.08 mm pin header: a 5.08 mm pin row is a screw terminal's footprint.
    footprint: new URL(
      '../assets/kicad/TerminalBlock_Phoenix_MKDS-1_5-2-5.08_1x02_P5.08mm_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL(
      '../assets/kicad/TerminalBlock_Phoenix_MKDS-1_5-2-5.08_1x02_P5.08mm_Horizontal.glb',
      import.meta.url,
    ),
  },
  {
    name: 'TerminalBlock_Phoenix/TerminalBlock_Phoenix_MKDS-1,5-3-5.08_1x03_P5.08mm_Horizontal',
    // KiCad has no 5.08 mm pin header: a 5.08 mm pin row is a screw terminal's footprint.
    footprint: new URL(
      '../assets/kicad/TerminalBlock_Phoenix_MKDS-1_5-3-5.08_1x03_P5.08mm_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL(
      '../assets/kicad/TerminalBlock_Phoenix_MKDS-1_5-3-5.08_1x03_P5.08mm_Horizontal.glb',
      import.meta.url,
    ),
  },
  {
    name: 'Crystal/Crystal_SMD_3225-4Pin_3.2x2.5mm',
    footprint: new URL('../assets/kicad/Crystal_Crystal_SMD_3225-4Pin_3.2x2.5mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Crystal_Crystal_SMD_3225-4Pin_3.2x2.5mm.glb', import.meta.url),
  },
  {
    name: 'Crystal/Crystal_SMD_2520-4Pin_2.5x2.0mm',
    footprint: new URL('../assets/kicad/Crystal_Crystal_SMD_2520-4Pin_2.5x2.0mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Crystal_Crystal_SMD_2520-4Pin_2.5x2.0mm.glb', import.meta.url),
  },
  {
    name: 'Crystal/Crystal_HC49-U_Vertical',
    footprint: new URL('../assets/kicad/Crystal_Crystal_HC49-U_Vertical.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Crystal_Crystal_HC49-U_Vertical.glb', import.meta.url),
    // A nickel-plated can on tinned leads; KiCad's grey would match `glass grey`, its lead colour nothing.
    appearance: {
      materials: [
        { color: [0.443, 0.443, 0.443], finish: 'metal silver' },
        { color: [0.401, 0.278, 0], finish: 'metal grey pins' },
      ],
    },
  },
  {
    name: 'Button_Switch_SMD/SW_SPST_PTS810',
    footprint: new URL('../assets/kicad/Button_Switch_SMD_SW_SPST_PTS810.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Button_Switch_SMD_SW_SPST_PTS810.glb', import.meta.url),
  },
  {
    name: 'Button_Switch_SMD/SW_SPST_TL3342',
    footprint: new URL('../assets/kicad/Button_Switch_SMD_SW_SPST_TL3342.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Button_Switch_SMD_SW_SPST_TL3342.glb', import.meta.url),
    // Tinned terminals under a black body, a steel cover and a moulded actuator; KiCad's colours are off-palette.
    appearance: {
      materials: [
        { color: [0.668, 0.668, 0.668], finish: 'metal grey pins' },
        { color: [0, 0, 0], finish: 'black body' },
        { color: [0.838, 0.599, 0.111], finish: 'yellow body' },
      ],
    },
  },
  {
    name: 'Button_Switch_SMD/SW_SPDT_PCM12',
    footprint: new URL('../assets/kicad/Button_Switch_SMD_SW_SPDT_PCM12.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Button_Switch_SMD_SW_SPDT_PCM12.glb', import.meta.url),
  },
  {
    name: 'Button_Switch_THT/SW_PUSH_6mm',
    footprint: new URL('../assets/kicad/Button_Switch_THT_SW_PUSH_6mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Button_Switch_THT_SW_PUSH_6mm.glb', import.meta.url),
  },
  {
    name: 'Capacitor_SMD/CP_Elec_6.3x5.4',
    footprint: new URL('../assets/kicad/Capacitor_SMD_CP_Elec_6.3x5.4.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_SMD_CP_Elec_6.3x5.4.glb', import.meta.url),
  },
  {
    name: 'Capacitor_Tantalum_SMD/CP_EIA-3216-18_Kemet-A',
    footprint: new URL('../assets/kicad/Capacitor_Tantalum_SMD_CP_EIA-3216-18_Kemet-A.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_Tantalum_SMD_CP_EIA-3216-18_Kemet-A.glb', import.meta.url),
  },
  {
    name: 'Capacitor_THT/CP_Radial_D5.0mm_P2.00mm',
    footprint: new URL('../assets/kicad/Capacitor_THT_CP_Radial_D5.0mm_P2.00mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_THT_CP_Radial_D5.0mm_P2.00mm.glb', import.meta.url),
  },
  {
    name: 'Capacitor_THT/CP_Radial_D8.0mm_P3.50mm',
    footprint: new URL('../assets/kicad/Capacitor_THT_CP_Radial_D8.0mm_P3.50mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_THT_CP_Radial_D8.0mm_P3.50mm.glb', import.meta.url),
  },
  {
    name: 'Capacitor_THT/CP_Radial_D10.0mm_P5.00mm',
    footprint: new URL('../assets/kicad/Capacitor_THT_CP_Radial_D10.0mm_P5.00mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_THT_CP_Radial_D10.0mm_P5.00mm.glb', import.meta.url),
  },
  {
    name: 'Capacitor_THT/C_Disc_D5.0mm_W2.5mm_P5.00mm',
    footprint: new URL('../assets/kicad/Capacitor_THT_C_Disc_D5.0mm_W2.5mm_P5.00mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_THT_C_Disc_D5.0mm_W2.5mm_P5.00mm.glb', import.meta.url),
  },
  {
    name: 'Capacitor_THT/C_Disc_D5.0mm_W2.5mm_P2.50mm',
    footprint: new URL('../assets/kicad/Capacitor_THT_C_Disc_D5.0mm_W2.5mm_P2.50mm.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Capacitor_THT_C_Disc_D5.0mm_W2.5mm_P2.50mm.glb', import.meta.url),
  },
  {
    name: 'Resistor_THT/R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal',
    footprint: new URL(
      '../assets/kicad/Resistor_THT_R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal.circuit.json',
      import.meta.url,
    ),
    model: new URL(
      '../assets/kicad/Resistor_THT_R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal.glb',
      import.meta.url,
    ),
    appearance: { colorBands: { body: 'light brown body' } },
  },
  {
    name: 'Resistor_THT/R_Axial_DIN0207_L6.3mm_D2.5mm_P2.54mm_Vertical',
    footprint: new URL(
      '../assets/kicad/Resistor_THT_R_Axial_DIN0207_L6.3mm_D2.5mm_P2.54mm_Vertical.circuit.json',
      import.meta.url,
    ),
    model: new URL('../assets/kicad/Resistor_THT_R_Axial_DIN0207_L6.3mm_D2.5mm_P2.54mm_Vertical.glb', import.meta.url),
    appearance: { colorBands: { body: 'light brown body' } },
  },
  {
    name: 'Inductor_SMD/L_Coilcraft_XAL7070-XXX',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_Coilcraft_XAL7070-XXX.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_Coilcraft_XAL7070-XXX.glb', import.meta.url),
  },
  {
    name: 'Inductor_SMD/L_Bourns_SRN6045TA',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_Bourns_SRN6045TA.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_Bourns_SRN6045TA.glb', import.meta.url),
  },
  {
    name: 'Inductor_SMD/L_Bourns-SRN4018',
    footprint: new URL('../assets/kicad/Inductor_SMD_L_Bourns-SRN4018.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Inductor_SMD_L_Bourns-SRN4018.glb', import.meta.url),
  },
  {
    name: 'Buzzer_Beeper/Buzzer_12x9.5RM7.6',
    footprint: new URL('../assets/kicad/Buzzer_Beeper_Buzzer_12x9.5RM7.6.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/Buzzer_Beeper_Buzzer_12x9.5RM7.6.glb', import.meta.url),
  },
  {
    name: 'RF_Module/ESP32-WROOM-32',
    footprint: new URL('../assets/kicad/RF_Module_ESP32-WROOM-32.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/RF_Module_ESP32-WROOM-32.glb', import.meta.url),
    // The castellated pads are ENIG gold, not bare copper.
    appearance: { materials: [{ color: [0.704, 0.27, 0.083], finish: 'gold pins' }] },
  },
  {
    name: 'RF_Module/ESP32-S3-WROOM-1',
    footprint: new URL('../assets/kicad/RF_Module_ESP32-S3-WROOM-1.circuit.json', import.meta.url),
    model: new URL('../assets/kicad/RF_Module_ESP32-S3-WROOM-1.glb', import.meta.url),
  },
];
