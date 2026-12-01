// MITS Altair 8800 for 8080 Bench.
// From the Altair 8800 Theory of Operation (MITS, 1975), the 8800 Operator's Manual, the 88-2SIO documentation
// (MITS, March 1977) and the bus definition. The machine as modelled:
//   CPU      the 8080A on the 88-CPU board at 2 MHz. The 8212 at IC K latches the status byte when SYNC and φ1
//            coincide and holds it for the rest of the machine cycle; the front panel shows the latch.
//   Memory   static RAM boards from 0000h up: 88-1MCS 1K boards, each with a write-protect flip-flop, or 88-16MCS
//            16K boards, without one. Above the last board nothing answers: the CPU board's pull-ups on the DI bus
//            make reads FFh, and writes are lost.
//   Panel    the 8800 Display/Control board (see FrontPanel below): STOP/RUN and SINGLE STEP work the CPU's READY
//            input through PRDY; EXAMINE and EXAMINE NEXT jam a JMP or a NOP into the CPU through the data bus;
//            DEPOSIT pulses MWRITE; PROTECT and UNPROTECT set the flip-flop on the addressed memory board; the
//            sense switches (A15–A8) are read by IN 377 octal (FFh).
//   88-2SIO  two 6850 ACIAs at 20–23 octal (10h–13h): port 0 (10h status/control, 11h data) to the terminal,
//            port 1 (12h, 13h) not connected. Baud rates by jumper: 110, 150, 300, 1200, 1800, 2400, 4800, 9600
//            (the ACIA's clock is 16 times the rate). The single-level interrupt jumper ties IRQ to PINT.
// I/O ports that nothing answers read FFh (the DI pull-ups); writes to them are lost.

const ALT = { CPU_HZ: 2000000, BAUDS: [110, 150, 300, 1200, 1800, 2400, 4800, 9600] };

// ---- a Motorola 6850 ACIA, as wired on the 88-2SIO ----
// Status: bit 0 RDRF, 1 TDRE, 2 DCD, 3 CTS, 4 FE, 5 OVRN, 6 PE, 7 IRQ. On the 2SIO, DCD and CTS come from the RS-232
// connector; here the terminal holds both active (low), so bits 2 and 3 read 0.
// Control: bits 1-0 clock divide (00 ÷1, 01 ÷16, 10 ÷64, 11 master reset), 4-2 word select, 6-5 transmit control
// (01 enables the transmit interrupt), 7 receive interrupt enable.
// Timing runs on the CPU's T-state count: a character takes start + data + parity + stop bits at the baud rate.
class Acia6850 {
  constructor(name) { this.name = name; this.baud = 9600; this.reset(); this.onTx = null; this.rxQ = []; this.txLog = 0; }
  reset() { this.cr = 0x03; this.inReset = true; this.rdr = 0; this.rdrf = false; this.ovrn = false; this.txBusyUntil = 0; this.tdr = null; this.rxAt = 0; }
  div() { return [1, 16, 64, 16][this.cr & 3]; }
  bits() { const w = this.cr >> 2 & 7; const data = w < 4 ? 7 : 8, stop = (w === 4 || w < 2) ? 2 : 1, par = (w === 4 || w === 5) ? 0 : 1; return { data, stop, par, frame: 1 + data + par + stop }; }
  charT() { const baud = this.baud * 16 / this.div(); return Math.round(ALT.CPU_HZ * this.bits().frame / baud); }
  // move time forward to `now` (CPU T-states): finish a transmission, take the next received character
  tick(now) {
    if (this.inReset) return;
    // the shift register finished: the waiting character moves into it at that moment
    if (this.tdr !== null && now >= this.txBusyUntil) { const v = this.tdr; this.tdr = null; this.txBusyUntil += this.charT(); if (this.onTx) this.onTx(this.bits().data === 7 ? v & 0x7F : v); }
    if (this.rxQ.length && now >= this.rxAt) {
      if (this.rdrf) { if (this.rxQ.length > 512) { this.ovrn = true; this.rxQ.shift(); } return; }   // the terminal waits while RDRF is set (paced input)
      const v = this.rxQ.shift(); this.rdr = this.bits().data === 7 ? v & 0x7F : v; this.rdrf = true; this.rxAt = now + this.charT();
    }
  }
  status(now) {
    this.tick(now);
    if (this.inReset) return 0;
    const tdre = this.tdr === null;   // the transmit data register empties as soon as the shift register takes it
    let s = (this.rdrf ? 1 : 0) | (tdre ? 2 : 0) | (this.ovrn ? 0x20 : 0);
    if (this.irq(now)) s |= 0x80;
    return s;
  }
  irq(now) {
    if (this.inReset) return false;
    const rie = this.cr & 0x80, tie = (this.cr & 0x60) === 0x20;
    return !!((rie && (this.rdrf || this.ovrn)) || (tie && this.tdr === null));
  }
  control(v, now) {
    if ((v & 3) === 3) { this.reset(); this.cr = v; return; }
    this.cr = v; if (this.inReset) { this.inReset = false; this.rxAt = now; this.txBusyUntil = 0; }
  }
  readData(now) { this.tick(now); const v = this.rdr; this.rdrf = false; this.ovrn = false; this.tick(now); return v; }
  writeData(v, now) {
    if (this.inReset) return;
    this.tick(now);
    if (this.tdr === null && now >= this.txBusyUntil) { this.txBusyUntil = now + this.charT(); if (this.onTx) this.onTx(this.bits().data === 7 ? v & 0x7F : v); }
    else this.tdr = v;   // waits in the transmit data register for the shift register
  }
  send(bytes) { for (const b of bytes) this.rxQ.push(b & 0xFF); }
}

// ---- memory boards ----
// kind '1K': 88-1MCS, 1K each, with write protect; kind '16K': 88-16MCS, 16K each, no protect circuit.
class AltairMemory {
  constructor() { this.ram = new Uint8Array(65536); this.configure('1K', 8); }
  configure(kind, boards) {
    this.kind = kind; this.boardSize = kind === '16K' ? 0x4000 : 0x400;
    this.boards = Math.max(1, Math.min(boards, 0x10000 / this.boardSize));
    this.top = this.boards * this.boardSize;
    this.prot = new Uint8Array(this.boards);
  }
  board(a) { const b = Math.floor((a & 0xFFFF) / this.boardSize); return b < this.boards ? b : -1; }
  canProtect() { return this.kind === '1K'; }
  // PS: the protect status of the board the address bus points at (what the PROT light shows)
  protectedAt(a) { const b = this.board(a); return b >= 0 && this.prot[b] === 1; }
  setProtect(a, on) { const b = this.board(a); if (b < 0 || !this.canProtect()) return false; this.prot[b] = on ? 1 : 0; return true; }
  read(a) { a &= 0xFFFF; return a < this.top ? this.ram[a] : 0xFF; }
  write(a, v) { a &= 0xFFFF; if (a >= this.top) return false; if (this.prot[this.board(a)]) return false; this.ram[a] = v & 0xFF; return true; }
}

// ---- the Altair: memory, front panel jam and sense switches, the 2SIO ----
class Altair {
  constructor() {
    this.mem = new AltairMemory();
    this.sio = [new Acia6850('port 0'), new Acia6850('port 1')];
    this.switches = 0;           // A15–A0 toggle switches; A15–A8 are the sense switches
    this.jam = [];               // bytes the front panel is forcing onto the data bus (EXAMINE, EXAMINE NEXT)
    this.intJumper = false;      // 2SIO single-level interrupt jumper: IRQ drives PINT
    this.now = () => 0;          // CPU T-states, set by the page
    this.lastIO = null;
  }
  // the CPU's view: memory read (or the panel's jammed byte), memory write, input and output
  read(a) { if (this.jam.length) return this.jam.shift(); return this.mem.read(a); }
  peek(a) { return this.mem.read(a); }
  write(a, v) { this.mem.write(a, v); }
  input(p) {
    p &= 0xFF; const t = this.now();
    if (p === 0xFF) return this.switches >> 8 & 0xFF;          // sense switches, IN 377 octal
    if (p >= 0x10 && p <= 0x13) { const s = this.sio[(p - 0x10) >> 1]; return (p & 1) ? s.readData(t) : s.status(t); }
    return 0xFF;
  }
  output(p, v) {
    p &= 0xFF; const t = this.now();
    if (p >= 0x10 && p <= 0x13) { const s = this.sio[(p - 0x10) >> 1]; if (p & 1) s.writeData(v, t); else s.control(v, t); }
  }
  irq() { if (!this.intJumper) return false; const t = this.now(); for (const s of this.sio) { s.tick(t); if (s.irq(t)) return true; } return false; }
  tick() { const t = this.now(); for (const s of this.sio) s.tick(t); }
}

// ---- the 8800 Display/Control board's state machine (Theory of Operation, Display/Control board) ----
// PRDY goes to the CPU's READY input. RUN holds it high. STOP sets the stop flip-flop, which pulls PRDY low when
// PSYNC comes with D5 (the M1 bit of the status byte) and φ2: the CPU stops in the wait state of the next
// instruction fetch. SINGLE STEP, while stopped, sets the SGL STP flip-flop, which lets PRDY high until the next
// PSYNC resets it: one machine cycle. EXAMINE steps a 2-bit counter through four states: the JMP opcode (303 octal)
// onto the data lines, switches A0–A7, switches A8–A15, then PRDY low again: the CPU jumps to the address on the
// switches and stops on its fetch. EXAMINE NEXT does the same with a NOP, which steps the program counter. DEPOSIT
// pulses MWRITE with switches A0–A7 on the data lines, storing them at the address on the bus; DEPOSIT NEXT is
// EXAMINE NEXT then DEPOSIT. Every switch but RESET works only while the machine is stopped.
class FrontPanel {
  constructor(alt) {
    this.alt = alt;
    this.run = false;            // RUN/STOP flip-flop: true lets PRDY high
    this.grant = 0;              // machine cycles the panel lets through while stopped (single step, the jam)
    this.cycleReady = false;     // PRDY for the machine cycle in progress
    this.pendingDeposit = false; // DEPOSIT NEXT: deposit once the NOP has stepped the address
    this.stopAtM1 = false;       // STOP was pressed while running: the instruction in progress finishes first
    this.resetPulse = false;     // RESET pressed: taken on the next clock
    this.power = true;
  }
  stopped() { return !this.run; }
  // called at the start of every machine cycle (T1): decides PRDY for it. isM1: an instruction fetch (or INTA),
  // which is when the stop flip-flop acts (PSYNC with status bit D5)
  cycleStart(isM1) {
    if (this.run) this.cycleReady = true;
    else if (this.grant > 0) { this.grant--; this.cycleReady = true; }
    else this.cycleReady = this.stopAtM1 && !isM1;
  }
}

if (typeof module !== 'undefined') module.exports = { ALT, Acia6850, AltairMemory, Altair, FrontPanel };
