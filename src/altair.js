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
//   88-ACR   the audio cassette interface: an 88-SIO board (a UART, AY-5-1013 type) at 6 and 7, wired for
//            300 baud, 8 data bits, 1 stop bit, no parity, and a modem board that records a 1 as 2400 Hz and a
//            0 as 1850 Hz (the 2 MHz clock divided by 104 or 135, then by 8) and plays back through a phase-locked
//            loop. Status (port 6): bit 0 low = a byte has come in, bit 7 low = the transmitter is free, bit 4
//            overrun, bit 3 framing error, bit 2 parity error; the bits the board does not drive read 1 (DI pull-ups).
//   88-PMC   PROM board: eight sockets (A-H) of 1702A PROMs, 256 bytes each, 2K from a start address set in 2K steps
//            by switches (A15-A11); A10-A8 pick the socket. Its wait circuit adds 0 to 3 wait states to every
//            read of the board, through XRDY. An empty socket reads FFh.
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
  constructor(name) { this.name = name; this.baud = 9600; this.reset(); this.onTx = null; this.rxQ = []; this.lastTx = 0; this.afterCr = -1; }
  reset() { this.cr = 0x03; this.inReset = true; this.rdr = 0; this.rdrf = false; this.ovrn = false; this.txBusyUntil = 0; this.tdr = null; this.rxAt = 0; }
  div() { return [1, 16, 64, 16][this.cr & 3]; }
  bits() { const w = this.cr >> 2 & 7; const data = w < 4 ? 7 : 8, stop = (w === 4 || w < 2) ? 2 : 1, par = (w === 4 || w === 5) ? 0 : 1; return { data, stop, par, frame: 1 + data + par + stop }; }
  charT() { const baud = this.baud * 16 / this.div(); return Math.round(ALT.CPU_HZ * this.bits().frame / baud); }
  // move time forward to `now` (CPU T-states): finish a transmission, take the next received character
  tick(now) {
    if (this.inReset) return;
    // the shift register finished: the waiting character moves into it at that moment
    if (this.tdr !== null && now >= this.txBusyUntil) { const v = this.tdr; this.tdr = null; this.lastTx = this.txBusyUntil; this.txBusyUntil += this.charT(); if (this.onTx) this.onTx(this.bits().data === 7 ? v & 0x7F : v); }
    if (this.rxQ.length && now >= this.rxAt) {
      if (this.rdrf) { if (this.rxQ.length > 512) { this.ovrn = true; this.rxQ.shift(); } return; }   // the terminal waits while RDRF is set (paced input)
      // typed or pasted text (flag 100h) waits after each CR until the program's output has been quiet for 0.1 s,
      // as someone typing ahead would: BASIC reads a key while it runs, to look for Ctrl-C, and drops it
      if ((this.rxQ[0] & 0x100) && this.afterCr >= 0 && now - Math.max(this.afterCr, this.lastTx) < ALT.CPU_HZ / 10) return;
      const raw = this.rxQ.shift(), v = raw & 0xFF; this.rdr = this.bits().data === 7 ? v & 0x7F : v; this.rdrf = true; this.rxAt = now + this.charT();
      this.afterCr = (raw & 0x100) && (v & 0x7F) === 13 ? now : -1;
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
    if (this.tdr === null && now >= this.txBusyUntil) { this.txBusyUntil = now + this.charT(); this.lastTx = now; if (this.onTx) this.onTx(this.bits().data === 7 ? v & 0x7F : v); }
    else this.tdr = v;   // waits in the transmit data register for the shift register
  }
  send(bytes, paced) { for (const b of bytes) this.rxQ.push((b & 0xFF) | (paced ? 0x100 : 0)); }
}

// ---- the 88-ACR's UART (on its 88-SIO board) ----
class Uart88 {
  constructor() { this.baud = 300; this.frame = 10; this.reset(); this.onTx = null; this.source = null; }
  reset() { this.rdr = 0; this.rdav = false; this.ovr = false; this.fe = false; this.inten = false; this.outen = false; this.txBusyUntil = 0; this.thr = null; }
  charT() { return Math.round(ALT.CPU_HZ * this.frame / this.baud); }
  tick(now) {
    if (this.thr !== null && now >= this.txBusyUntil) { const v = this.thr; this.thr = null; const at = this.txBusyUntil; this.txBusyUntil += this.charT(); if (this.onTx) this.onTx(v, at); }
    if (this.source) for (const [v, fe] of this.source(now)) { if (this.rdav) this.ovr = true; this.rdr = v; this.fe = !!fe; this.rdav = true; }
  }
  // bits the board does not drive (1, 5, 6) read 1; the ready bits are active low
  status(now) { this.tick(now); return 0x62 | (this.rdav ? 0 : 1) | (this.thr === null ? 0 : 0x80) | (this.ovr ? 0x10 : 0) | (this.fe ? 0x08 : 0); }
  control(v) { this.inten = !!(v & 1); this.outen = !!(v & 2); }
  readData(now) { this.tick(now); const v = this.rdr; this.rdav = false; this.ovr = false; this.fe = false; return v; }
  writeData(v, now) {
    this.tick(now);
    if (this.thr === null && now >= this.txBusyUntil) { this.txBusyUntil = now + this.charT(); if (this.onTx) this.onTx(v, now); }
    else this.thr = v;
  }
  irq(now) { this.tick(now); return (this.inten && this.rdav) || (this.outen && this.thr === null); }
}

// ---- the cassette deck on the 88-ACR: a tape is a list of bytes with the time (in seconds) each starts ----
class AcrDeck {
  constructor(uart) { this.uart = uart; this.tape = null; this.playing = false; this.pos = 0; this.t0 = 0; this.rec = null; uart.source = now => this.due(now); }
  load(tape) { this.tape = tape; this.playing = false; this.pos = 0; }
  play(now) { if (!this.tape) return; this.playing = true; this.t0 = now - (this.pos ? this.tape.times[this.pos] * ALT.CPU_HZ : 0); }
  stop() { this.playing = false; }
  rewind() { this.pos = 0; this.playing = false; }
  due(now) {
    const out = []; if (!this.playing || !this.tape) return out;
    const tp = this.tape;
    while (this.pos < tp.bytes.length && this.t0 + tp.times[this.pos] * ALT.CPU_HZ <= now) { out.push([tp.bytes[this.pos], tp.fe ? tp.fe[this.pos] : 0]); this.pos++; }
    if (this.pos >= tp.bytes.length) this.playing = false;
    return out;
  }
  record(on) { this.rec = on ? [] : null; }
  captured(v, at) { if (this.rec) this.rec.push([v, at / ALT.CPU_HZ]); }
}
// a byte image (.tap, .bin) as a tape: a second of leader tone, then the bytes back to back at 300 baud
function acrTapeFromBytes(bytes, leader = 1) { const ct = 10 / 300; return { bytes: Uint8Array.from(bytes), times: Float64Array.from(bytes, (v, i) => leader + i * ct) }; }
// FSK demodulation of a recording, as the modem board's filters and phase-locked loop do it: the signal's energy
// near 2400 Hz and near 1850 Hz over a sliding window of a third of a bit; the stronger tone gives the bit (2400 Hz
// is a 1). Where both are weak (no carrier) the line idles at 1. Then the UART's framing at 300 baud: a start bit
// (0), eight data bits sampled at their middles, least significant first, and a stop bit (1).
function acrDecode(samples, rate) {
  const n = samples.length, W = Math.max(4, Math.round(rate / 900)), f1 = 2400, f0 = 1850;
  const c1 = Math.cos(2 * Math.PI * f1 / rate), s1 = Math.sin(2 * Math.PI * f1 / rate), c0 = Math.cos(2 * Math.PI * f0 / rate), s0 = Math.sin(2 * Math.PI * f0 / rate);
  // running sums of the signal mixed with each tone (rotating phasors), over the last W samples
  const I1 = new Float64Array(n + 1), Q1 = new Float64Array(n + 1), I0 = new Float64Array(n + 1), Q0 = new Float64Array(n + 1);
  let a1 = 1, b1 = 0, a0 = 1, b0 = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i]; peak = Math.max(peak, Math.abs(v));
    I1[i + 1] = I1[i] + v * a1; Q1[i + 1] = Q1[i] + v * b1; I0[i + 1] = I0[i] + v * a0; Q0[i + 1] = Q0[i] + v * b0;
    let t = a1 * c1 - b1 * s1; b1 = a1 * s1 + b1 * c1; a1 = t; t = a0 * c0 - b0 * s0; b0 = a0 * s0 + b0 * c0; a0 = t;
    if ((i & 1023) === 0) { const m1 = Math.hypot(a1, b1), m0 = Math.hypot(a0, b0); a1 /= m1; b1 /= m1; a0 /= m0; b0 /= m0; }
  }
  const floor = (peak * W / 2) * 0.15, seg = [[0, 1]]; let prev = 1;
  for (let i = W; i <= n; i++) {
    const e1 = Math.hypot(I1[i] - I1[i - W], Q1[i] - Q1[i - W]), e0 = Math.hypot(I0[i] - I0[i - W], Q0[i] - Q0[i - W]);
    const bit = (e1 < floor && e0 < floor) ? 1 : e1 >= e0 ? 1 : 0;
    if (bit !== prev) { seg.push([(i - W / 2) / rate, bit]); prev = bit; }
  }
  const T = samples.length / rate, at = t => { let lo = 0, hi = seg.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (seg[m][0] <= t) lo = m; else hi = m - 1; } return seg[lo][1]; };
  const bytes = [], times = [], fe = [], bt = 1 / 300;
  for (let k = 1; k < seg.length; k++) {
    let t = seg[k][0]; if (seg[k][1] !== 0) continue;
    if (bytes.length && t < times[times.length - 1] + 9.5 * bt) continue;
    if (t + 9.6 * bt > T || at(t + 0.5 * bt) !== 0) continue;
    let v = 0; for (let b = 0; b < 8; b++) v |= at(t + (1.5 + b) * bt) << b;
    bytes.push(v); times.push(t); fe.push(at(t + 9.5 * bt) ? 0 : 1);
  }
  return { bytes: Uint8Array.from(bytes), times: Float64Array.from(times), fe: Uint8Array.from(fe) };
}
// a recording of bytes with their times (seconds): leader tone, then each byte's ten bits as phase-continuous sine
function acrEncode(rec, rate = 44100, leader = 1) {
  const bt = 1 / 300, t0 = rec.length ? rec[0][1] : 0;
  const starts = rec.map(([, t], i) => leader + Math.min(t - t0, (i ? 1e9 : 0)));
  // keep the program's own gaps, but no shorter than a character and no longer than 2 s
  for (let i = 1; i < starts.length; i++) starts[i] = starts[i - 1] + Math.min(2, Math.max(10 * bt, rec[i][1] - rec[i - 1][1]));
  const end = (starts.length ? starts[starts.length - 1] + 10 * bt : 0) + leader, n = Math.ceil(end * rate), out = new Float32Array(n);
  let ph = 0, k = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    while (k < starts.length && t >= starts[k] + 10 * bt) k++;
    let bit = 1;
    if (k < starts.length && t >= starts[k]) { const j = Math.floor((t - starts[k]) / bt); bit = j === 0 ? 0 : j <= 8 ? rec[k][0] >> (j - 1) & 1 : 1; }
    ph += 2 * Math.PI * (bit ? 2400 : 1850) / rate; out[i] = 0.6 * Math.sin(ph);
  }
  return out;
}
function wavFile(samples, rate) {   // 16-bit mono PCM
  const n = samples.length, buf = new ArrayBuffer(44 + 2 * n), d = new DataView(buf), str = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); d.setUint32(4, 36 + 2 * n, true); str(8, 'WAVE'); str(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); str(36, 'data'); d.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) d.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Uint8Array(buf);
}

// ---- the ROM board: the 88-PMC (eight 1702A, 256 bytes each: 2K) or an EPROM board of eight 2716s (2K each: 16K) ----
// The board decodes its start address on the upper address lines and picks a socket with the next three; an empty
// socket reads FFh. The 88-PMC's wait circuit adds 0-3 wait states to each read of it (1 suits a 1702A's 1 us access).
// The 2716 board is not a MITS product: MITS's own ROM BASIC came as eight 2K ROMs for C000h-FFFFh, and a board of
// 2716s (or one 27C512) is what a clone uses for them.
const ROMBOARDS = { '1702A': { name: '88-PMC, eight 1702A (2K)', socket: 0x100, waits: 1, base: 0xF800 }, '2716': { name: 'EPROM board, eight 2716 (16K)', socket: 0x800, waits: 0, base: 0xC000 } };
class Pmc {
  constructor() { this.fitted = true; this.setKind('1702A'); }
  setKind(kind) { const k = ROMBOARDS[kind]; this.kind = kind; this.socket = k.socket; this.size = 8 * k.socket; this.base = k.base; this.waits = k.waits; this.sockets = Array.from({ length: 8 }, () => null); this.names = Array(8).fill(''); }
  setBase(a) { this.base = a & ~(this.size - 1) & 0xFFFF; }
  covers(a) { return this.fitted && a >= this.base && a < this.base + this.size; }
  read(a) { const s = this.sockets[(a - this.base) / this.socket | 0]; return s ? s[(a - this.base) % this.socket] : 0xFF; }
  socketBase(i) { return this.base + i * this.socket; }
  // put bytes at their addresses; returns how many fell on the board
  place(addr, bytes, name) {
    let n = 0;
    bytes.forEach((v, i) => {
      const a = (addr + i) & 0xFFFF; if (!(a >= this.base && a < this.base + this.size)) return;
      const k = (a - this.base) / this.socket | 0; if (!this.sockets[k]) { this.sockets[k] = new Uint8Array(this.socket).fill(0xFF); }
      if (name) this.names[k] = name;
      this.sockets[k][(a - this.base) % this.socket] = v; n++;
    });
    return n;
  }
  clear(k) { this.sockets[k] = null; this.names[k] = ''; }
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
    this.acr = new Uart88(); this.deck = new AcrDeck(this.acr); this.acr.onTx = (v, at) => this.deck.captured(v, at); this.acrIntJumper = false;
    this.pmc = new Pmc();
    this.switches = 0;           // A15–A0 toggle switches; A15–A8 are the sense switches
    this.jam = [];               // bytes the front panel is forcing onto the data bus (EXAMINE, EXAMINE NEXT)
    this.intJumper = false;      // 2SIO single-level interrupt jumper: IRQ drives PINT
    this.now = () => 0;          // CPU T-states, set by the page
    this.lastIO = null;
  }
  // the CPU's view: memory read (or the panel's jammed byte), memory write, input and output
  read(a) { if (this.jam.length) return this.jam.shift(); return this.peek(a); }
  peek(a) { a &= 0xFFFF; return this.pmc.covers(a) ? this.pmc.read(a) : this.mem.read(a); }
  write(a, v) { if (this.pmc.covers(a & 0xFFFF)) return; this.mem.write(a, v); }   // a PROM ignores writes
  // wait states the PROM board adds to a read of it (instruction fetch, memory or stack read)
  readWaits(k, a) { return (k === 'M1' || k === 'MR' || k === 'SR') && typeof a === 'number' && this.pmc.covers(a) && !this.jam.length ? this.pmc.waits : 0; }
  mapped(a) { return a < this.mem.top || this.pmc.covers(a); }
  input(p) {
    p &= 0xFF; const t = this.now();
    if (p === 0xFF) return this.switches >> 8 & 0xFF;          // sense switches, IN 377 octal
    if (p >= 0x10 && p <= 0x13) { const s = this.sio[(p - 0x10) >> 1]; return (p & 1) ? s.readData(t) : s.status(t); }
    if (p === 6) return this.acr.status(t);
    if (p === 7) return this.acr.readData(t);
    return 0xFF;
  }
  output(p, v) {
    p &= 0xFF; const t = this.now();
    if (p >= 0x10 && p <= 0x13) { const s = this.sio[(p - 0x10) >> 1]; if (p & 1) s.writeData(v, t); else s.control(v, t); }
    if (p === 6) this.acr.control(v);
    if (p === 7) this.acr.writeData(v, t);
  }
  irq() { const t = this.now(); if (this.acrIntJumper && this.acr.irq(t)) return true; if (!this.intJumper) return false; for (const s of this.sio) { s.tick(t); if (s.irq(t)) return true; } return false; }
  tick() { const t = this.now(); for (const s of this.sio) s.tick(t); this.acr.tick(t); }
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

if (typeof module !== 'undefined') module.exports = { ALT, Acia6850, AltairMemory, Altair, FrontPanel, Uart88, AcrDeck, Pmc, ROMBOARDS, acrTapeFromBytes, acrDecode, acrEncode, wavFile };
