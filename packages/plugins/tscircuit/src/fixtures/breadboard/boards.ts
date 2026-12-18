/**
 * The tscircuit sources of the breadboard fixtures: each `<name>.json` beside this file is the circuit JSON
 * `@tscircuit/core` settles from one of them, trimmed to the parts, ports, traces, nets and schematic symbol names the
 * breadboard layout reads.
 */

/** `led.json`. */
export const led = `export default () => (
  <board width="20mm" height="15mm">
    <battery name="BAT1" voltage="9V" />
    <resistor name="R1" resistance="470" footprint="axial_p0.4in" />
    <led name="LED1" color="red" footprint="0603" />
    <trace from=".BAT1 > .pos" to=".R1 > .pin1" />
    <trace from=".R1 > .pin2" to=".LED1 > .anode" />
    <trace from=".LED1 > .cathode" to=".BAT1 > .neg" />
  </board>
)
`;

/** `blinker555.json`. */
export const blinker555 = `export default () => (
  <board width="40mm" height="30mm">
    <battery name="BAT1" voltage="9V" />
    <chip name="U1" footprint="dip8" manufacturerPartNumber="NE555P"
      pinLabels={{ pin1: "GND", pin2: "TRIG", pin3: "OUT", pin4: "RESET", pin5: "CTRL", pin6: "THRES", pin7: "DISCH", pin8: "VCC" }} />
    <resistor name="R1" resistance="1k" footprint="0805" />
    <resistor name="R2" resistance="47k" footprint="0805" />
    <resistor name="R3" resistance="330" footprint="0805" />
    <capacitor name="C1" capacitance="10uF" polarized footprint="0805" />
    <capacitor name="C2" capacitance="10nF" footprint="0603" />
    <led name="LED1" color="green" footprint="0603" />
    <net name="VCC" />
    <net name="GND" />
    <trace from=".BAT1 > .pos" to="net.VCC" />
    <trace from=".BAT1 > .neg" to="net.GND" />
    <trace from=".U1 > .VCC" to="net.VCC" />
    <trace from=".U1 > .RESET" to="net.VCC" />
    <trace from=".U1 > .GND" to="net.GND" />
    <trace from=".R1 > .pin1" to="net.VCC" />
    <trace from=".R1 > .pin2" to=".U1 > .DISCH" />
    <trace from=".R2 > .pin1" to=".U1 > .DISCH" />
    <trace from=".R2 > .pin2" to=".U1 > .THRES" />
    <trace from=".U1 > .THRES" to=".U1 > .TRIG" />
    <trace from=".C1 > .pin1" to=".U1 > .TRIG" />
    <trace from=".C1 > .pin2" to="net.GND" />
    <trace from=".C2 > .pin1" to=".U1 > .CTRL" />
    <trace from=".C2 > .pin2" to="net.GND" />
    <trace from=".U1 > .OUT" to=".R3 > .pin1" />
    <trace from=".R3 > .pin2" to=".LED1 > .anode" />
    <trace from=".LED1 > .cathode" to="net.GND" />
  </board>
)
`;

/** `transistor.json`. */
export const transistorSwitch = `export default () => (
  <board width="40mm" height="30mm">
    <battery name="BAT1" voltage="5V" />
    <pushbutton name="SW1" footprint="pushbutton" />
    <resistor name="R1" resistance="10k" footprint="0402" />
    <resistor name="R2" resistance="4.7k" footprint="0402" />
    <resistor name="R3" resistance="220" footprint="0402" />
    <transistor name="Q1" type="npn" footprint="to92" manufacturerPartNumber="2N3904" />
    <led name="LED1" color="blue" footprint="0603" />
    <diode name="D1" footprint="0603" />
    <net name="V5" />
    <net name="GND" />
    <trace from=".BAT1 > .pos" to="net.V5" />
    <trace from=".BAT1 > .neg" to="net.GND" />
    <trace from=".SW1 > .pin1" to="net.V5" />
    <trace from=".SW1 > .pin3" to=".R1 > .pin1" />
    <trace from=".R1 > .pin2" to=".Q1 > .base" />
    <trace from=".R2 > .pin1" to=".Q1 > .base" />
    <trace from=".R2 > .pin2" to="net.GND" />
    <trace from=".Q1 > .emitter" to="net.GND" />
    <trace from=".Q1 > .collector" to=".LED1 > .cathode" />
    <trace from=".LED1 > .anode" to=".R3 > .pin2" />
    <trace from=".R3 > .pin1" to="net.V5" />
    <trace from=".D1 > .anode" to=".Q1 > .collector" />
    <trace from=".D1 > .cathode" to="net.V5" />
  </board>
)
`;

/** `mcu.json`. */
export const mcuBreakout = `export default () => (
  <board width="50mm" height="40mm">
    <chip name="U1" footprint="tqfp44" manufacturerPartNumber="ATMEGA32U4" />
    <crystal name="Y1" frequency="16MHz" loadCapacitance="18pF" footprint="hc49" />
    <capacitor name="C1" capacitance="22pF" footprint="0402" />
    <capacitor name="C2" capacitance="22pF" footprint="0402" />
    <capacitor name="C3" capacitance="100nF" footprint="0402" />
    <potentiometer name="RV1" maxResistance="10k" />
    <pinheader name="J1" pinCount={4} footprint="pinrow4" />
    <resistor name="R1" resistance="10k" footprint="0402" />
    <led name="LED1" color="yellow" footprint="0603" />
    <resistor name="R2" resistance="1k" footprint="0402" />
    <net name="VCC" />
    <net name="GND" />
    <trace from=".J1 > .pin1" to="net.VCC" />
    <trace from=".J1 > .pin2" to="net.GND" />
    <trace from=".J1 > .pin3" to=".U1 > .pin8" />
    <trace from=".J1 > .pin4" to=".U1 > .pin9" />
    <trace from=".U1 > .pin14" to="net.VCC" />
    <trace from=".U1 > .pin15" to="net.GND" />
    <trace from=".U1 > .pin34" to="net.VCC" />
    <trace from=".U1 > .pin35" to="net.GND" />
    <trace from=".C3 > .pin1" to="net.VCC" />
    <trace from=".C3 > .pin2" to="net.GND" />
    <trace from=".Y1 > .pin1" to=".U1 > .pin16" />
    <trace from=".Y1 > .pin2" to=".U1 > .pin17" />
    <trace from=".C1 > .pin1" to=".U1 > .pin16" />
    <trace from=".C1 > .pin2" to="net.GND" />
    <trace from=".C2 > .pin1" to=".U1 > .pin17" />
    <trace from=".C2 > .pin2" to="net.GND" />
    <trace from=".R1 > .pin1" to="net.VCC" />
    <trace from=".R1 > .pin2" to=".U1 > .pin13" />
    <trace from=".RV1 > .pin1" to="net.VCC" />
    <trace from=".RV1 > .pin2" to=".U1 > .pin36" />
    <trace from=".RV1 > .pin3" to="net.GND" />
    <trace from=".U1 > .pin30" to=".R2 > .pin1" />
    <trace from=".R2 > .pin2" to=".LED1 > .anode" />
    <trace from=".LED1 > .cathode" to="net.GND" />
  </board>
)
`;
