/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/**
 * Wren 85 flight controller: a 1S brushed all-in-one board for the Wren 85 airframe.
 *
 * STM32F411CEU6 flight MCU, ICM-42688-P gyro on SPI1, SX1280 2.4 GHz ExpressLRS receiver on
 * SPI3, four low-side MOSFET motor drivers, USB-C, solder pads for a BT2.0 cell pigtail, a
 * 3.3 V LDO and a USB/cell power path. The MCU pins are Betaflight's `BETAFPVF4SX1280` target
 * (see `electronics/pin-map.ts`), so the board flies the stock Betaflight radio and motor code.
 * Every placed part carries its LCSC number (`electronics/parts.ts`) for a fab with assembly.
 *
 * Board coordinates are the airframe's: +X is the nose and +Y the left side, in millimetres.
 * The outline, the four mounting holes and the tail connector positions come from
 * `lib/params.ts`, the module the Replicad shell builds its standoffs and tail window from.
 */
import { crystalPaths, type TracePath } from './electronics/trace-path.js';
import { Gyro } from './electronics/gyro.js';
import { FlightMcu } from './electronics/mcu.js';
import { MotorDriver } from './electronics/motor-driver.js';
import { Power } from './electronics/power.js';
import { Receiver } from './electronics/receiver.js';
import savedRoutes from './electronics/routes.json';
import { board as fc, boardOutline, screw } from './lib/params.js';

/** Grounded land around each mounting hole, the diameter of the M2 screw head that clamps it. */
const holeLand = 2 * screw.headRadius;

/**
 * `savedRouting` replays the copper in `electronics/routes.json`, so the board opens in a few
 * seconds and always looks the same. Turn it off to route again with tscircuit's autorouter
 * (about a minute), then save the result with `fab/save-routes.ts`.
 */
export const defaultParameters = { savedRouting: true };

/** Plated, grounded mounting hole `index` of the airframe's standoff pattern. */
function MountingHole({ index }: { index: 0 | 1 | 2 | 3 }) {
  const hole = fc.holes[index];
  return (
    <platedhole
      name={`H${index + 1}`}
      shape='circle'
      holeDiameter={fc.holeDiameter}
      outerDiameter={holeLand}
      connectsTo='net.GND'
      pcbX={hole.x}
      pcbY={hole.y}
    />
  );
}

export default function Wren85FlightController(
  parameters: Partial<typeof defaultParameters>,
) {
  const { savedRouting } = { ...defaultParameters, ...parameters };
  return (
    <board
      title='Wren 85 FC'
      outline={boardOutline()}
      thickness={fc.thickness}
      layers={4}
      routeRemaining
      minTraceToPadEdgeClearance={0.1}
      minBoardEdgeClearance={0.35}
      autorouterEffortLevel='2x'
      solderMaskColor='black'
      silkscreenColor='white'
    >
      <net name='GND' isGroundNet />
      {/* Motor current, up to about 3 A a motor at full throttle, runs on VBAT and the four switched returns. */}
      <net name='VBAT' isPowerNet nominalTraceWidth={0.6} />
      <net name='M1_NEG' nominalTraceWidth={0.5} />
      <net name='M2_NEG' nominalTraceWidth={0.5} />
      <net name='M3_NEG' nominalTraceWidth={0.5} />
      <net name='M4_NEG' nominalTraceWidth={0.5} />
      <net name='VBUS' isPowerNet />
      <net name='VSYS' isPowerNet />
      <net name='V3V3' isPowerNet />
      {savedRouting ? (
        <autoroutingphase
          name='saved-routes'
          phaseIndex={1}
          // A JSON import widens `route_type` and the layer names to `string`.
          pcbTracePaths={savedRoutes as unknown as TracePath[]}
        />
      ) : (
        <autoroutingphase
          name='crystals'
          phaseIndex={1}
          pcbTracePaths={crystalPaths}
        />
      )}
      <schematicsection name='power' displayName='Power path and connectors' />
      <schematicsection name='mcu' displayName='Flight MCU' />
      <schematicsection name='gyro' displayName='Gyro' />
      <schematicsection name='receiver' displayName='ExpressLRS receiver' />
      <schematicsection name='motors' displayName='Motor drivers' />

      <MountingHole index={0} />
      <MountingHole index={1} />
      <MountingHole index={2} />
      <MountingHole index={3} />

      <Power />
      <FlightMcu />
      <Gyro />
      <Receiver />

      {/* Betaflight motor order, props in: 1 rear-right, 2 front-right, 3 rear-left, 4 front-left. */}
      <MotorDriver
        index={1}
        fet={{ x: -12.9, y: -8.7 }}
        diode={{ x: -12.6, y: -6.4 }}
        gateResistor={{ x: -9.3, y: -9.6 }}
        pulldown={{ x: -9.3, y: -8.5 }}
        pads={fc.motorPads[0]}
      />
      <MotorDriver
        index={2}
        fet={{ x: 23.5, y: -3.6 }}
        diode={{ x: 24.3, y: -6.5 }}
        gateResistor={{ x: 21.1, y: -3.4, rotation: 90 }}
        pulldown={{ x: 20.3, y: -4.9, rotation: 90 }}
        pads={fc.motorPads[1]}
      />
      <MotorDriver
        index={3}
        fet={{ x: -12.9, y: 8.7 }}
        diode={{ x: -12.6, y: 6.4 }}
        gateResistor={{ x: -9.3, y: 9.6 }}
        pulldown={{ x: -9.3, y: 8.5 }}
        pads={fc.motorPads[2]}
      />
      <MotorDriver
        index={4}
        fet={{ x: 23.5, y: 3.6 }}
        diode={{ x: 24.3, y: 6.5 }}
        gateResistor={{ x: 21.1, y: 3.4, rotation: 90 }}
        pulldown={{ x: 20.3, y: 4.9, rotation: 90 }}
        pads={fc.motorPads[3]}
      />

      <silkscreentext
        text='WREN 85'
        pcbX={30.2}
        pcbY={0}
        pcbRotation={90}
        fontSize={1.1}
      />
      {/* Ground fills every copper layer the routes leave free; the radio's feed is a few millimetres of top copper over it. */}
      <copperpour
        name='GND_INNER1'
        layer='inner1'
        connectsTo='net.GND'
        boardEdgeMargin={0.35}
      />
      <copperpour
        name='GND_INNER2'
        layer='inner2'
        connectsTo='net.GND'
        boardEdgeMargin={0.35}
      />
      <copperpour
        name='GND_BOTTOM'
        layer='bottom'
        connectsTo='net.GND'
        boardEdgeMargin={0.35}
      />
    </board>
  );
}
