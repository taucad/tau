import { drawRoundedRectangle } from 'replicad';
import type { ShapeConfig } from 'replicad';
import { nut, screw } from './workshop/hardware';
import { powderCoated, rubber, steel, zincPlated } from './workshop/materials';
import { sheetMetal, slot } from './workshop/sheet-metal';

export const defaultParams = {
  // How wide it is
  width: 160, // [120:5:240]
  // How deep it is
  depth: 110, // [90:5:160]
  // How high it is
  height: 50, // [40:1:80]
  // Thickness of the sheet
  thickness: 1.5, // [1:0.5:2]
  // How far the cover is lifted off
  lift: 0, // [0:1:80]
};

export default function main(p = defaultParams) {
  const t = p.thickness;
  // The cover goes over the tray with some room on each side for its coat of powder.
  const room = 0.5;
  const inside = [p.width - 2 * (t + room), p.depth] as const;

  // The tray: a floor, a front, a back, and two low sides that the cover is screwed to.
  const tray = sheetMetal({ thickness: t });
  const floor = tray.base(inside[0], inside[1]);
  const panel = p.height - t - room;
  const front = floor.flange('-y', { height: panel });
  const back = floor.flange('+y', { height: panel });
  const sides = (['-x', '+x'] as const).map((edge) => floor.flange(edge, { height: 22, corner: 3 }));
  const screwAt = 14;
  const screwY = p.depth / 2 - 22;
  for (const side of sides) {
    for (const along of [-screwY, screwY]) {
      side.hole({ along, height: screwAt, diameter: 4.2 });
    }
  }
  // The front has a display and three buttons; the back has a socket and two cable glands.
  front.cut(drawRoundedRectangle(52, 20, 1), { along: -inside[0] / 2 + 42, height: panel / 2 });
  for (const i of [0, 1, 2]) {
    front.hole({ along: inside[0] / 2 - 18 - 15 * i, height: panel / 2, diameter: 8 });
  }
  back.cut(drawRoundedRectangle(27.5, 20, 2), { along: -inside[0] / 2 + 32, height: panel / 2 });
  for (const i of [0, 1]) {
    back.hole({ along: inside[0] / 2 - 20 - 24 * i, height: panel / 2, diameter: 12.5 });
  }
  const feet = [-1, 1].flatMap((x) => [-1, 1].map((y) => [x * (inside[0] / 2 - 20), y * (p.depth / 2 - 20)] as const));
  for (const [x, y] of feet) {
    floor.hole({ x, y, diameter: 4.5 });
  }

  // The cover: a roof and two long sides, folded down.
  const cover = sheetMetal({ thickness: t });
  const roof = cover.base(p.width, p.depth + 4);
  const walls = (['-x', '+x'] as const).map((edge) => roof.flange(edge, { height: p.height, corner: 2 }));
  for (const wall of walls) {
    for (const along of [-screwY, screwY]) {
      wall.hole({ along, height: p.height - screwAt, diameter: 3.4 });
    }
    for (let along = -24; along <= 24; along += 8) {
      wall.cut(slot(14, 3, 'up'), { along, height: p.height * 0.42 });
    }
  }
  const foot = 6;
  const parts: ShapeConfig[] = [
    {
      shape: tray.shape().translate(0, 0, foot),
      name: 'Tray',
      flat: tray,
      ...powderCoated('#2b2f33', steel),
    } as ShapeConfig,
    {
      shape: cover
        .shape()
        .rotate(180, [0, 0, 0], [0, 1, 0])
        .translate(0, 0, foot + p.height + p.lift),
      name: 'Cover',
      flat: cover,
      ...powderCoated('#d9dcdc', steel),
    } as ShapeConfig,
  ];
  const bolt = screw('M3', 8, 'button');
  const press = nut('M3');
  for (const side of [-1, 1]) {
    for (const y of [-screwY, screwY]) {
      const z = foot + screwAt;
      parts.push(
        {
          shape: bolt
            .clone()
            .rotate(side * 90, [0, 0, 0], [0, 1, 0])
            .translate((side * p.width) / 2, y, z + p.lift),
          name: 'Cover screw',
          ...zincPlated,
        },
        {
          shape: press
            .clone()
            .rotate(-side * 90, [0, 0, 0], [0, 1, 0])
            .translate(side * (inside[0] / 2 - t), y, z),
          name: 'Press nut',
          ...zincPlated,
        },
      );
    }
  }
  const pad = drawRoundedRectangle(14, 14, 6.9)
    .sketchOnPlane('XY')
    .extrude(foot)
    .fillet(1, (e) => e.inPlane('XY', 0));
  for (const [x, y] of feet) {
    parts.push({ shape: pad.clone().translate(x, y, 0), name: 'Foot', ...rubber });
  }
  return parts;
}
