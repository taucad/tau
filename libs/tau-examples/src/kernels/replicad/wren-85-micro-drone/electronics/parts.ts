/**
 * Orderable parts: the LCSC number of every part on the flight controller, so a fab with
 * assembly (JLCPCB) can build the board from `fab/` with no part chosen by hand.
 *
 * Each number was checked against JLCPCB's parts library on 2026-12-18 for package and value.
 * "basic" parts carry no loading fee. Stock moves daily: check every row again at order time.
 * Only the RF filter had no JLCPCB stock that day; see `BUILD.md`, "Ordering the board".
 */
export type Part = {
  /** LCSC number, the key JLCPCB's assembly BOM matches on. */
  readonly lcsc: string;
  /** Manufacturer part number, as LCSC lists it. */
  readonly mpn: string;
  readonly basic?: true;
};

/** Passives by value and package. */
export const passives = {
  '100nF 0402': { lcsc: 'C1525', mpn: 'CL05B104KO5NNNC', basic: true },
  '10nF 0402': { lcsc: 'C15195', mpn: 'CL05B103KB5NNNC', basic: true },
  '470nF 0402': { lcsc: 'C47339', mpn: 'CL05A474KP5NNNC' },
  '1uF 0402': { lcsc: 'C52923', mpn: 'CL05A105KA5NQNC', basic: true },
  '15pF 0402': { lcsc: 'C1548', mpn: '0402CG150J500NT', basic: true },
  '4.7uF 0603': { lcsc: 'C19666', mpn: 'CL10A475KO8NNNC', basic: true },
  '10uF 0603': { lcsc: 'C19702', mpn: 'CL10A106KP8NNNC', basic: true },
  '22uF 0805': { lcsc: 'C45783', mpn: 'CL21A226MAQNNNE', basic: true },
  '100uF 1206': { lcsc: 'C15008', mpn: 'CL31A107MQHNNNE', basic: true },
  '100 0402': { lcsc: 'C25076', mpn: '0402WGF1000TCE', basic: true },
  '1k 0402': { lcsc: 'C11702', mpn: '0402WGF1001TCE', basic: true },
  '5.1k 0402': { lcsc: 'C25905', mpn: '0402WGF5101TCE', basic: true },
  '10k 0402': { lcsc: 'C25744', mpn: '0402WGF1002TCE', basic: true },
  '100k 0402': { lcsc: 'C25741', mpn: '0402WGF1003TCE', basic: true },
} as const satisfies Record<string, Part>;

/** Everything else, by role. */
export const parts = {
  mcu: { lcsc: 'C60420', mpn: 'STM32F411CEU6' },
  gyro: { lcsc: 'C1850418', mpn: 'ICM-42688-P' },
  radio: { lcsc: 'C125969', mpn: 'SX1280IMLTRT' },
  rfFilter: { lcsc: 'C2651081', mpn: '2450FM07D0034T' },
  antennaSocket: { lcsc: 'C88373', mpn: 'U.FL-R-SMT-1(10)' },
  hse: { lcsc: 'C3031779', mpn: '3TJ480000JWLAC' },
  radioCrystal: { lcsc: 'C2932996', mpn: 'CM4052M00010T8188150' },
  radioInductor: { lcsc: 'C486329', mpn: 'MGFL1608F150MT-LF' },
  ldo: { lcsc: 'C82942', mpn: 'ME6211C33M5G-N' },
  usb: { lcsc: 'C3025063', mpn: 'USB4105-GF-A-060' },
  usbEsd: { lcsc: 'C2827654', mpn: 'USBLC6-2SC6' },
  usbDiode: { lcsc: 'C64886', mpn: 'B5819WS' },
  powerPathFet: { lcsc: 'C2940629', mpn: 'DMG2305UX' },
  motorFet: { lcsc: 'C20917', mpn: 'AO3400A', basic: true },
  motorDiode: { lcsc: 'C64890', mpn: 'DSK24' },
  bootButton: { lcsc: 'C778166', mpn: 'GT-TC048A-H025-L1' },
  statusLed: { lcsc: 'C84266', mpn: 'NCD0603B1' },
  linkLed: { lcsc: 'C2286', mpn: 'KT-0603R', basic: true },
} as const satisfies Record<string, Part>;

/** The `supplierPartNumbers` prop tscircuit carries into circuit JSON for a part. */
export const jlc = (part: Part) => ({ jlcpcb: [part.lcsc] });

/** `supplierPartNumbers` for a passive of this value and package. */
export const passive = (key: keyof typeof passives) => jlc(passives[key]);
