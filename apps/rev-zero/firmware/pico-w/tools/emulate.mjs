#!/usr/bin/env node
// An emulated board: the image on rp2040js 1.4.4, an RP2040 without a radio. tools/talk.py runs it.
//   node emulate.mjs <rp2040js's folder> <boot ROM, 16 KB> <flash> [--install <uf2>] [--port <n>] [--cut <n>] [--erase <ms>]
// <flash> is a file of 2 MB that stays, as the flash of a board does. --install writes a file into it as the boot ROM does.
// --port is where the Bluetooth controller of the `wire` image listens. --cut takes the power in the middle of the n-th write or
// erasure. On its output: `pin <number> <ms> <0, 1 or z>` for every change, `flash <what> <address>`, `dog <ms>`. On its input:
// `freeze` stops the processor and not the clocks, `ms` asks for `ms <ms>`, `power` takes the power.
// At the end it says how much of the memory was never written, `unused <bytes>`: what the stack never came to.
/* eslint-disable no-bitwise -- registers of a chip are read and written by their bits */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import process from 'node:process';
import { parseArgs } from 'node:util';

/**
 * What this file uses of rp2040js, which is not a package here.
 *
 * @typedef {{ nanos: number, nanosToNextAlarm: number, tick: (nanos: number) => void }} Clock
 * @typedef {{
 *   irq: number,
 *   interruptStatus: number,
 *   interruptMask: number,
 *   rxFIFO: { itemCount: number },
 *   onByte: (byte: number) => void,
 *   checkInterrupts: () => void,
 *   feedByte: (byte: number) => void,
 *   readUint32: (at: number) => number,
 * }} Uart
 * @typedef {{
 *   logger: unknown,
 *   sram: Uint8Array,
 *   flash: Uint8Array,
 *   gpio: Array<{ addListener: (listener: (state: number) => void) => void }>,
 *   uart: Uart[],
 *   core: { PC: number, registers: Uint32Array, waiting: boolean, executeInstruction: () => number },
 *   peripherals: Record<number, { onWatchdogTrigger: () => void, alarm: { enable: boolean } }>,
 *   loadBootrom: (rom: Uint32Array) => void,
 *   setInterrupt: (irq: number, isOn: boolean) => void,
 *   readUint8: (at: number) => number,
 *   readUint32: (at: number) => number,
 * }} Chip
 * @typedef {{
 *   Simulator: new () => { rp2040: Chip, clock: Clock },
 *   LogLevel: { Error: number },
 *   ConsoleLogger: new (level: number, isThrowing: boolean) => unknown,
 * }} Library
 */

const { values: asked, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    install: { type: 'string' },
    port: { type: 'string' },
    cut: { type: 'string' },
    erase: { type: 'string' },
  },
});
const [library, romFile, flashFile] = positionals;
const load = /** @type {(name: string) => Library} */ (createRequire(`${library}/`));
const { Simulator, LogLevel, ConsoleLogger } = load('rp2040js');

const SECTOR = 4096;
const UNTOUCHED = 0xa5;
const flash = existsSync(flashFile) ? readFileSync(flashFile) : Buffer.alloc(2 << 20, 0xff);
if (asked.install) {
  const file = readFileSync(asked.install);
  /** @type {Set<number>} */
  const erased = new Set();
  for (let at = 0; at < file.length; at += 512) {
    const to = file.readUInt32LE(at + 12) - 0x10_00_00_00;
    const sector = Math.floor(to / SECTOR);
    if (!erased.has(sector)) {
      flash.fill(0xff, sector * SECTOR, (sector + 1) * SECTOR);
    }

    erased.add(sector);
    file.copy(flash, to, at + 32, at + 288);
  }
}
/** @param words */
const say = (...words) => process.stdout.write(`${words.join(' ')}\n`);
const rom = readFileSync(romFile);
function powerOff() {
  let longest = 0;
  for (let at = 0, run = 0; at < chip.sram.length; at++) {
    run = chip.sram[at] === UNTOUCHED ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  say('unused', longest);
  writeFileSync(flashFile, flash);
  process.exit(0);
}

const FREE = [...Array.from({ length: 23 }).keys(), 26, 27, 28].filter((pin) => !asked.port || pin > 1);
/** @type {Chip} */
let chip;
/** @type {Clock} */
let clock;
/** @type {Map<number, () => void> | undefined} */
let hooks;
let hasStarted = false;
let started = 0;
let writes = 0;
let frozen = false;
let nextByte = 0;
const ms = () => started + clock.nanos / 1e6;
/** @type {number[]} */
const incoming = [];
const radio = asked.port === undefined ? undefined : connect(Number(asked.port), '127.0.0.1');
radio?.on('data', (bytes) => incoming.push(...bytes));
radio?.on('error', powerOff);
radio?.setNoDelay(true);

/**
 * A word in flash that was cut keeps ones where noughts belong. Which bits is chance.
 *
 * @param byte
 */
const half = (byte) => byte | Math.floor(Math.random() * 256);

function start() {
  started = hasStarted ? ms() : 0;
  hasStarted = true;
  ({ rp2040: chip, clock } = new Simulator());
  chip.logger = new ConsoleLogger(LogLevel.Error, false);
  chip.loadBootrom(new Uint32Array(rom.buffer.slice(rom.byteOffset, rom.byteOffset + 16_384)));
  chip.flash.set(flash);
  chip.sram.fill(UNTOUCHED);
  // The second stage, as the ROM leaves it.
  chip.core.PC = 0x10_00_00_00;
  for (const pin of FREE) {
    let before = 'z';
    chip.gpio[pin].addListener((state) => {
      const now = state > 1 ? 'z' : String(state);
      if (now !== before) {
        say('pin', pin, ms().toFixed(3), now);
      }

      before = now;
    });
  }
  if (radio) {
    // The emulator raises "there is room to send" without end. The chip raises it once, when what was sent has gone.
    const uart = chip.uart[0];
    const read = uart.readUint32.bind(uart);
    // It does not know that no DMA is asked for.
    uart.readUint32 = (at) => (at === 0x48 ? 0 : read(at));
    uart.checkInterrupts = () => {
      chip.setInterrupt(uart.irq, (uart.interruptStatus & uart.interruptMask) !== 0);
    };
    uart.onByte = (byte) => {
      radio.write(Uint8Array.of(byte));
      uart.interruptStatus |= 1 << 5;
      uart.checkInterrupts();
    };
  }
  const dog = chip.peripherals[0x4_00_58];
  dog.onWatchdogTrigger = () => {
    say('dog', ms().toFixed(3));
    dog.alarm.enable = false;
    frozen = false;
    // It starts anew at the next turn of the loop.
    hooks = undefined;
  };

  // The emulator's flash cannot be written, so the ROM's own routines for it are done here.
  const { registers } = chip.core;
  /** @type {(step: { what: string, micros: number, from: number, bytes: Uint8Array }) => void} */
  const change = ({ what, micros, from, bytes }) => {
    writes += 1;
    const isCut = String(writes) === asked.cut;
    for (const [place, byte] of bytes.entries()) {
      flash[from + place] = isCut ? half(byte) : byte;
    }
    chip.flash.set(flash.subarray(from, from + bytes.length), from);
    say('flash', isCut ? `${what}-cut` : what, `0x${from.toString(16)}`, ms().toFixed(3));
    if (isCut) {
      powerOff();
    }

    clock.tick(micros * 1000);
  };
  const readWord = chip.readUint32.bind(chip);
  // Nothing is being read from the flash in the background.
  chip.readUint32 = (at) => (at === 0x14_00_00_18 ? 0 : readWord(at));
  const nothing = () => {
    // The emulator needs none of it.
  };
  const own = new Map([
    [
      'RE',
      () => {
        change({
          what: 'erase',
          micros: Number(asked.erase ?? 45) * 1000,
          from: registers[0],
          bytes: new Uint8Array(registers[1]).fill(0xff),
        });
      },
    ],
    [
      'RP',
      () => {
        const bytes = Uint8Array.from({ length: registers[2] }, (_, place) => chip.readUint8(registers[1] + place));
        change({ what: 'write', micros: 700, from: registers[0], bytes });
      },
    ],
    ['IF', nothing],
    ['EX', nothing],
    ['FC', nothing],
    ['CX', nothing],
  ]);
  hooks = new Map();
  for (let at = rom.readUInt16LE(0x14); rom.readUInt16LE(at) !== 0; at += 4) {
    const routine = own.get(rom.toString('latin1', at, at + 2));
    if (routine) {
      hooks.set(rom.readUInt16LE(at + 2) & ~1, routine);
    }
  }
}

process.stdin.on('end', powerOff);
process.stdin.on('data', (words) => {
  for (const word of String(words).trim().split('\n')) {
    if (word === 'power') {
      powerOff();
    }

    if (word === 'ms') {
      say('ms', ms().toFixed(3));
    }

    if (word === 'freeze') {
      frozen = true;
      say('frozen', ms().toFixed(3));
    }
  }
});

/** @param until */
function run(until) {
  while (ms() < until) {
    if (!hooks) {
      start();
    }

    if (incoming.length > 0 && ms() >= nextByte && chip.uart[0].rxFIFO.itemCount < 16) {
      chip.uart[0].feedByte(incoming.shift());
      nextByte = ms() + 0.011;
    }
    const hook = hooks?.get(chip.core.PC);
    if (frozen) {
      clock.tick(100_000);
    } else if (chip.core.waiting) {
      clock.tick(Math.min(clock.nanosToNextAlarm, incoming.length > 0 ? 11_000 : 200_000));
    } else if (hook) {
      hook();
      chip.core.PC = chip.core.registers[14] & ~1;
    } else {
      clock.tick(chip.core.executeInstruction() * 8);
    }
  }
}

// The board's time goes with ours, in short turns so that the radio is heard between them.
start();
const began = performance.now();
let behind = 0;
const turn = () => {
  const now = performance.now() - began - behind;
  run(Math.min(now, ms() + 5));
  // A slow machine makes the board slow, and it does not hurry afterwards.
  behind += Math.max(0, now - ms() - 50);
  setTimeout(turn, now - ms() > 1 ? 0 : 1);
};
turn();
