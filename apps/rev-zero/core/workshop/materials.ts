// What things are made of, as light sees it. Every project has this file.
//
// return { shape, name: 'Bracket', ...aluminium };
//
// A coating changes the look of a metal: `...painted('#1f5fa8')`, `...anodized('#22252a')`.

export type Look = { color: string; metalness: number; roughness: number; alpha?: number };

const metal = (color: string, roughness: number): Look => ({ color, metalness: 1, roughness });
const plain = (color: string, roughness: number): Look => ({ color, metalness: 0, roughness });

// Bare metals.
export const aluminium: Look = metal('#e7e9eb', 0.35);
export const castAluminium: Look = metal('#c9cccf', 0.6);
export const steel: Look = metal('#c4c5c7', 0.35);
export const stainless: Look = metal('#d3d2cf', 0.25);
export const zincPlated: Look = metal('#cfd3d8', 0.3);
export const blackOxide: Look = { color: '#2b2c2f', metalness: 0.6, roughness: 0.5 };
export const castIron: Look = { color: '#4a4b4d', metalness: 0.6, roughness: 0.75 };
export const brass: Look = metal('#e7c476', 0.3);
export const bronze: Look = metal('#c99a66', 0.4);
export const copper: Look = metal('#eeae88', 0.3);
export const chrome: Look = metal('#e4e6e8', 0.08);
export const gold: Look = metal('#f4cf7a', 0.2);

// Coated metals.
export const anodized = (color: string): Look => ({ color, metalness: 0.75, roughness: 0.45 });
export const painted = (color: string): Look => plain(color, 0.3);
export const powderCoated = (color: string): Look => plain(color, 0.6);

// Plastics and rubber. Moulded and printed parts are satin; polished ones are glossy.
export const plastic = (color: string): Look => plain(color, 0.5);
export const glossy = (color: string): Look => plain(color, 0.15);
export const rubber: Look = plain('#1d1e20', 0.9);
export const silicone = (color: string): Look => plain(color, 0.75);
export const foam = (color: string): Look => plain(color, 0.95);

// What light goes through.
export const glass: Look = { color: '#dfeaec', metalness: 0, roughness: 0.05, alpha: 0.25 };
export const clearPlastic = (color = '#e6eef0'): Look => ({ color, metalness: 0, roughness: 0.1, alpha: 0.35 });

// Wood, leather and stone in one tone. A picture of the grain comes from surfaces/materials.usda, in an assembly.
export const oak: Look = plain('#b98d5b', 0.6);
export const walnut: Look = plain('#6b4a33', 0.55);
export const leather = (color: string): Look => plain(color, 0.7);
export const ceramic = (color: string): Look => plain(color, 0.2);
