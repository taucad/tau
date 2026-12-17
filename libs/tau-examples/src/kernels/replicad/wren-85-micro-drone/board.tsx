/* oxlint-disable typescript/explicit-module-boundary-types -- Element types come from the kernel's injected React runtime, not this workspace. */
/**
 * Wren 85 flight controller: a 1S brushed all-in-one board for the Wren 85 airframe.
 *
 * STM32F411CEU6 flight MCU, ICM-42688-P gyro on SPI1, SX1281 2.4 GHz ExpressLRS receiver on
 * SPI2, four low-side MOSFET motor drivers, USB-C, a JST-PH cell connector, a 3.3 V LDO and a
 * USB/cell power path. Signal nets carry the names `firmware/pins.h` maps to MCU pins.
 *
 * Board coordinates are the airframe's: +X is the nose and +Y the left side, in millimetres.
 * The outline, the four mounting holes and the tail connector positions come from
 * `lib/params.ts`, the module the Replicad shell builds its standoffs and tail window from.
 */
import {
  hsePaths,
  receiverCrystalPaths,
  type TracePath,
} from './electronics/crystal-routes.js';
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
 * seconds and always looks the same. Turn it off to route again: the crystal nets keep their
 * hand-laid paths and tscircuit's autorouter does the rest (about half a minute).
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

/** Copper keepout beside the clip notch on one edge: `side` is +1 for the left edge and -1 for the right. */
function ClipKeepout({ side }: { side: 1 | -1 }) {
  return (
    <keepout
      shape='rect'
      width={fc.clipNotch.length + 0.8}
      height={1.8}
      layers={['top', 'bottom']}
      pcbX={fc.clipNotch.x}
      pcbY={side * 9.8}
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
      layers={2}
      routeRemaining
      solderMaskColor='black'
      silkscreenColor='white'
    >
      <net name='GND' isGroundNet />
      <net name='VBAT' isPowerNet nominalTraceWidth={0.4} />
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
        <>
          <autoroutingphase
            name='hse'
            phaseIndex={1}
            pcbTracePaths={hsePaths}
          />
          <autoroutingphase
            name='receiver-crystal'
            phaseIndex={2}
            pcbTracePaths={receiverCrystalPaths}
          />
        </>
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

      {/* No copper beside the clip notches or in the slivers between the mounting lands and the board edge. */}
      <ClipKeepout side={1} />
      <ClipKeepout side={-1} />
      <Power />
      <FlightMcu />
      <Gyro />
      <Receiver />

      {/* Betaflight motor order, props in: 1 rear-right, 2 front-right, 3 rear-left, 4 front-left. */}
      <MotorDriver
        index={1}
        fet={{ x: -14.2, y: -6.6 }}
        diode={{ x: -13.9, y: -9 }}
        pulldown={{ x: -17, y: -6.1, rotation: 90 }}
        pads={fc.motorPads[0]}
      />
      <MotorDriver
        index={2}
        fet={{ x: 23.5, y: -3.6 }}
        diode={{ x: 27.4, y: -4.6, rotation: 90 }}
        pulldown={{ x: 21.6, y: -5.6 }}
        pads={fc.motorPads[1]}
      />
      <MotorDriver
        index={3}
        fet={{ x: -14.2, y: 6.6 }}
        diode={{ x: -13.9, y: 9 }}
        pulldown={{ x: -17, y: 6.1, rotation: 90 }}
        pads={fc.motorPads[2]}
      />
      <MotorDriver
        index={4}
        fet={{ x: 23.5, y: 3.6 }}
        diode={{ x: 27.4, y: 4.6, rotation: 90 }}
        pulldown={{ x: 21.6, y: 5.6 }}
        pads={fc.motorPads[3]}
      />

      <silkscreentext
        text='WREN 85'
        pcbX={30.2}
        pcbY={0}
        pcbRotation={90}
        fontSize={1.1}
      />
      <copperpour name='GND_BOTTOM' layer='bottom' connectsTo='net.GND' />
    </board>
  );
}
