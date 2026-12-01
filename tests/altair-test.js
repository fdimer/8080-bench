// Altair 8800 machine module: memory boards and protect, sense switches, the front panel's jammed JMP and NOP,
// and the 88-2SIO (status bits, master reset, character timing, echo, the receive interrupt).
// Usage: node tests/altair-test.js
const fs = require('fs'), path = require('path');
const { I8080 } = require(path.join(__dirname, '..', 'src', 'i8080core.js'));
const { Altair, ALT, acrEncode, acrDecode, acrTapeFromBytes } = require(path.join(__dirname, '..', 'src', 'altair.js'));
const load = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8').replace(/if \(typeof module[^\n]*/, '');
const { assemble } = new Function(load('i8080core.js') + load('i8080asm.js') + ';return { assemble };')();
let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('FAIL', m); } };
const machine = src => {
  const alt = new Altair(), cpu = new I8080(alt); cpu.log = false; alt.now = () => cpu.cycles;
  if (src) { const r = assemble(src); if (r.errors.length) throw new Error(JSON.stringify(r.errors)); for (const c of r.chunks) c.bytes.forEach((v, i) => { alt.mem.ram[c.addr + i] = v; }); }
  return { alt, cpu };
};
// memory: 8 x 1K boards by default; nothing above
{ const { alt } = machine(); ok(alt.mem.top === 0x2000, 'eight 1K boards'); alt.write(0x1FFF, 0x12); ok(alt.read(0x1FFF) === 0x12, 'top byte'); alt.write(0x2000, 0x34); ok(alt.read(0x2000) === 0xFF, 'above memory reads FFh');
  ok(alt.mem.setProtect(0x0400, true), 'protect board 1'); alt.write(0x0405, 0x55); ok(alt.read(0x0405) !== 0x55, 'protected write lost'); alt.write(0x0005, 0x55); ok(alt.read(0x0005) === 0x55, 'board 0 still writable');
  ok(alt.mem.protectedAt(0x07FF) && !alt.mem.protectedAt(0x0800), 'PS line per board');
  alt.mem.configure('16K', 2); ok(alt.mem.top === 0x8000 && !alt.mem.canProtect() && !alt.mem.setProtect(0, true), '16K boards have no protect'); }
// sense switches at port 377 octal; unanswered ports read FFh
{ const { alt } = machine(); alt.switches = 0xA55A; ok(alt.input(0xFF) === 0xA5, 'sense switches are A15-A8'); ok(alt.input(0x20) === 0xFF, 'empty port reads FFh'); }
// the front panel's EXAMINE: JMP C3h, switches low, switches high, read through the data bus whatever the address
{ const { alt, cpu } = machine(); alt.mem.ram[0x123] = 0x76; alt.jam = [0xC3, 0x23, 0x01]; const cyc = (cpu.log = true, cpu.step());
  ok(cpu.pc === 0x0123 && cyc.length === 3 && cyc[0].st === 0xA2, 'EXAMINE jams a JMP'); alt.jam = [0x00]; cpu.step(); ok(cpu.pc === 0x0124, 'EXAMINE NEXT jams a NOP'); }
// 2SIO: master reset, then TDRE; echo with timing
{ const { alt } = machine(); const s = alt.sio[0];
  ok(alt.input(0x10) === 0, 'in master reset at power-up: status 0'); alt.output(0x10, 0x15); ok(alt.input(0x10) === 0x02, 'TDRE after setting divide by 16');
  ok(s.bits().frame === 10 && s.charT() === Math.round(ALT.CPU_HZ * 10 / 9600), '8N1 at 9600 baud: 10 bits');
  s.baud = 110; alt.output(0x10, 0x11); ok(s.bits().frame === 11, '8N2: 11 bits'); ok(s.charT() === Math.round(ALT.CPU_HZ * 11 / 110), '110 baud Teletype timing');
  alt.output(0x10, 0x16); ok(s.charT() === Math.round(ALT.CPU_HZ * 10 / (110 / 4)), 'divide by 64 runs at a quarter of the jumper rate'); }
{ const { alt, cpu } = machine(`        ORG 0
        MVI A,3
        OUT 10H
        MVI A,15H
        OUT 10H
loop:   IN 10H
        RRC
        JNC loop
        IN 11H
        MOV B,A
w:      IN 10H
        ANI 2
        JZ w
        MOV A,B
        OUT 11H
        JMP loop`);
  let out = '', times = []; alt.sio[0].onTx = v => { out += String.fromCharCode(v); times.push(cpu.cycles); };
  alt.sio[0].send([...'ALTAIR'].map(c => c.charCodeAt(0)));
  while (cpu.cycles < 50000) cpu.step();
  ok(out === 'ALTAIR', 'echo through port 0: ' + JSON.stringify(out));
  const gap = times[2] - times[1], ct = alt.sio[0].charT(); ok(gap >= ct * 0.95 && gap <= ct * 1.2, `characters a character time apart (${gap} T, char ${ct} T)`); }
// receive interrupt: RIE set and the jumper in -> IRQ, status bit 7
{ const { alt } = machine(); alt.output(0x10, 0x95); ok(!alt.irq(), 'no interrupt without the jumper'); alt.intJumper = true; ok(!alt.irq(), 'no interrupt before a character'); alt.sio[0].send([0x41]); ok(alt.irq() && (alt.input(0x10) & 0x81) === 0x81, 'RDRF raises IRQ'); alt.input(0x11); ok(!alt.irq(), 'reading the data clears it'); }
// 88-ACR: UART status (active-low ready bits, undriven bits read 1), a tape of bytes, overrun when not read in time
{ const { alt, cpu } = machine(); ok(alt.input(6) === 0x63, 'ACR idle status 63h: no input, output ready, bits 1, 5, 6 high');
  alt.deck.load(acrTapeFromBytes([0x41, 0x42], 0)); alt.deck.play(0); cpu.cycles = Math.round(ALT.CPU_HZ * 0.001);
  ok((alt.input(6) & 1) === 0 && alt.input(7) === 0x41, 'first byte from the tape'); cpu.cycles += Math.round(ALT.CPU_HZ * 0.034); ok(alt.input(7) === 0x42, 'second byte a character later');
  alt.deck.load(acrTapeFromBytes([1, 2, 3], 0)); alt.deck.play(cpu.cycles); cpu.cycles += Math.round(ALT.CPU_HZ * 0.2); ok((alt.input(6) & 0x10) && alt.input(7) === 3, 'bytes not read in time are lost: overrun'); }
// the modem: a recording of 256 bytes, with a gap, noise and an offset, decodes back to the same bytes
{ const bytes = [...Array(256).keys()], rec = bytes.map((v, i) => [v, i / 30 + (i > 100 ? 0.4 : 0)]);
  const s2 = acrEncode(rec, 22050).map(x => x * 0.4 + (Math.random() - 0.5) * 0.15 + 0.05), d = acrDecode(s2, 22050);
  ok(d.bytes.length === 256 && d.bytes.every((v, i) => v === i), 'FSK round trip through a noisy recording'); }
// ACR output: a program writes four bytes; the deck records them a character time apart
{ const { alt, cpu } = machine(`        ORG 0
        MVI B,4
nx:     IN 6
        ANI 80H
        JNZ nx
        MOV A,B
        OUT 7
        DCR B
        JNZ nx
        HLT`); alt.deck.record(true); while (!cpu.halted) cpu.step(); while (cpu.cycles < 300000) { cpu.cycles += 1000; alt.tick(); }
  const r = alt.deck.rec; ok(r.length === 4 && r.map(x => x[0]).join() === '4,3,2,1', 'recorded the bytes written to port 7'); ok(Math.abs(r[2][1] - r[1][1] - 1 / 30) < 0.002, '300 baud: 1/30 s per byte'); }
// ROM board: 88-PMC at F800h with one socket, wait states, writes ignored; the 2716 board at C000h
{ const { alt } = machine(); ok(alt.peek(0xFD00) === 0xFF, 'empty socket reads FFh'); alt.pmc.place(0xFD00, [0x3E, 0x03]); ok(alt.peek(0xFD01) === 0x03 && alt.pmc.sockets[5], 'socket F at FD00h');
  alt.write(0xFD00, 0); ok(alt.peek(0xFD00) === 0x3E, 'a PROM ignores writes'); ok(alt.readWaits('M1', 0xFD00) === 1 && alt.readWaits('MW', 0xFD00) === 0 && alt.readWaits('M1', 0x100) === 0, 'one wait state on reads of the board');
  alt.pmc.setKind('2716'); alt.pmc.setBase(0xC000); ok(alt.pmc.covers(0xFFFF) && !alt.pmc.covers(0xBFFF) && alt.readWaits('M1', 0xC000) === 0, '16K of 2716s at C000h'); alt.pmc.place(0xC800, [0xAA]); ok(alt.pmc.sockets[1] && alt.peek(0xC800) === 0xAA, 'second 2716 at C800h'); }
// typed text waits after a CR until the program's output is quiet (BASIC drops keys typed while it runs)
{ const { alt } = machine(); const s = alt.sio[0]; alt.output(0x10, 0x15); s.send([0x0D, 0x41], true); let t = 0; alt.now = () => t;
  s.tick(0); ok(s.readData(0) === 0x0D, 'CR delivered'); t = 20000; s.tick(t); ok(!s.rdrf, 'next key held right after CR'); t = 220000; s.tick(t); ok(s.rdrf && s.readData(t) === 0x41, 'then delivered'); }
console.log(bad ? bad + ' failures' : 'All Altair checks pass');
process.exit(bad ? 1 : 0);
