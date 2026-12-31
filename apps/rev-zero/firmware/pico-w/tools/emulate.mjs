#!/usr/bin/env node
// An emulated board: the image on rp2040js 1.4.4, an RP2040 without a radio. tools/talk.py runs it.
//   node emulate.mjs <rp2040js's folder> <boot ROM, 16 KB> <flash> [--install <uf2>] [--port <n>] [--cut <n>] [--erase <ms>]
// <flash> is a file of 2 MB that stays, as the flash of a board does. --install writes a file into it as the boot ROM does.
// --port is where the Bluetooth controller of the `wire` image listens. --cut takes the power in the middle of the n-th write or
// erasure. On its output: `pin <number> <ms> <0, 1 or z>` for every change, `flash <what> <address>`, `dog <ms>`. On its input:
// `freeze` stops the processor and not the clocks, `ms` asks for `ms <ms>`, `power` takes the power.
// At the end it says how much of the memory was never written, `unused <bytes>`: what the stack never came to.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { parseArgs } from 'node:util';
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
const { Simulator, LogLevel, ConsoleLogger } = createRequire(library + '/')('rp2040js');

const SECTOR = 4096;
const UNTOUCHED = 0xa5;
const flash = existsSync(flashFile) ? readFileSync(flashFile) : Buffer.alloc(2 << 20, 0xff);
if (asked.install) {
  const file = readFileSync(asked.install);
  const erased = new Set();
  for (let at = 0; at < file.length; at += 512) {
    const to = file.readUInt32LE(at + 12) - 0x10000000;
    const sector = Math.floor(to / SECTOR);
    if (!erased.has(sector)) flash.fill(0xff, sector * SECTOR, (sector + 1) * SECTOR);
    erased.add(sector);
    file.copy(flash, to, at + 32, at + 288);
  }
}
const say = (...words) => process.stdout.write(words.join(' ') + '\n');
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

const FREE = [...Array(23).keys(), 26, 27, 28].filter((pin) => !asked.port || pin > 1);
let sim,
  chip,
  clock,
  hooks,
  started = 0,
  writes = 0,
  frozen = false,
  nextByte = 0;
const ms = () => started + clock.nanos / 1e6;
const incoming = [];
const radio = asked.port && connect(Number(asked.port), '127.0.0.1');
radio?.on('data', (bytes) => incoming.push(...bytes));
radio?.on('error', powerOff);
radio?.setNoDelay(true);

/** A word in flash that was cut keeps ones where noughts belong. Which bits is chance. */
const half = (byte) => byte | Math.floor(Math.random() * 256);

function start() {
  started = sim ? ms() : 0;
  sim = new Simulator();
  ({ rp2040: chip, clock } = sim);
  chip.logger = new ConsoleLogger(LogLevel.Error, false);
  chip.loadBootrom(new Uint32Array(rom.buffer.slice(rom.byteOffset, rom.byteOffset + 16384)));
  chip.flash.set(flash);
  chip.sram.fill(UNTOUCHED);
  chip.core.PC = 0x10000000; // boot2, as the ROM leaves it
  for (const pin of FREE) {
    let before = 'z';
    chip.gpio[pin].addListener((state) => {
      const now = state > 1 ? 'z' : state;
      if (now !== before) say('pin', pin, ms().toFixed(3), now);
      before = now;
    });
  }
  if (radio) {
    // The emulator raises "there is room to send" without end. The chip raises it once, when what was sent has gone.
    const uart = chip.uart[0];
    const read = uart.readUint32.bind(uart);
    uart.readUint32 = (at) => (at === 0x48 ? 0 : read(at)); // it does not know that no DMA is asked for
    uart.checkInterrupts = () => chip.setInterrupt(uart.irq, !!(uart.interruptStatus & uart.interruptMask));
    uart.onByte = (byte) => {
      radio.write(Uint8Array.of(byte));
      uart.interruptStatus |= 1 << 5;
      uart.checkInterrupts();
    };
  }
  const dog = chip.peripherals[0x40058];
  dog.onWatchdogTrigger = () => {
    say('dog', ms().toFixed(3));
    dog.alarm.enable = false;
    frozen = false;
    hooks = null; // starts anew at the next turn of the loop
  };

  // The emulator's flash cannot be written, so the ROM's own routines for it are done here.
  const r = chip.core.registers;
  const change = (what, micros, from, bytes) => {
    const isCut = String(++writes) === asked.cut;
    for (let i = 0; i < bytes.length; i++)
      flash[from + i] = isCut ? half(bytes[i]) & (what === 'write' ? 0xff : ~0) : bytes[i];
    chip.flash.set(flash.subarray(from, from + bytes.length), from);
    say('flash', isCut ? `${what}-cut` : what, '0x' + from.toString(16), ms().toFixed(3));
    if (isCut) powerOff();
    clock.tick(micros * 1000);
  };
  const readWord = chip.readUint32.bind(chip);
  chip.readUint32 = (at) => (at === 0x14000018 ? 0 : readWord(at)); // nothing is being read from the flash in the background
  const own = {
    RE: () => change('erase', Number(asked.erase ?? 45) * 1000, r[0], Buffer.alloc(r[1], 0xff)),
    RP: () => change('write', 700, r[0], Buffer.from(Array.from({ length: r[2] }, (_, i) => chip.readUint8(r[1] + i)))),
    IF() {},
    EX() {},
    FC() {},
    CX() {},
  };
  hooks = new Map();
  for (let at = rom.readUInt16LE(0x14); rom.readUInt16LE(at); at += 4) {
    const name = rom.toString('latin1', at, at + 2);
    if (own[name]) hooks.set(rom.readUInt16LE(at + 2) & ~1, own[name]);
  }
}

process.stdin.on('end', powerOff);
process.stdin.on('data', (words) => {
  for (const word of String(words).trim().split('\n')) {
    if (word === 'power') powerOff();
    if (word === 'ms') say('ms', ms().toFixed(3));
    if (word === 'freeze') {
      frozen = true;
      say('frozen', ms().toFixed(3));
    }
  }
});

function run(until) {
  while (ms() < until) {
    if (!hooks) start();
    if (incoming.length && ms() >= nextByte && chip.uart[0].rxFIFO.itemCount < 16) {
      chip.uart[0].feedByte(incoming.shift());
      nextByte = ms() + 0.011;
    }
    if (frozen) clock.tick(100_000);
    else if (chip.core.waiting) clock.tick(Math.min(clock.nanosToNextAlarm, incoming.length ? 11_000 : 200_000));
    else {
      const hook = hooks.get(chip.core.PC);
      if (hook) {
        hook();
        chip.core.PC = chip.core.registers[14] & ~1;
      } else clock.tick(chip.core.executeInstruction() * 8);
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
