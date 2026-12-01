// ---- Intel 8080 CPU core with machine-cycle bus logging ----
// Each step() runs one instruction (or an interrupt response) and returns an array of
// machine cycles. Every bus cycle carries the status byte the 8080 puts on D7–D0 during
// SYNC (what an 8212/8228 latches and what an Altair front panel shows):
//   { k, a, d, st, t }   k = 'M1' fetch | 'MR' read | 'MW' write | 'SR' stack read |
//                            'SW' stack write | 'IR' input | 'IW' output |
//                            'IA' interrupt acknowledge | 'HA' halt acknowledge |
//                            'ID' internal cycle (no bus access, no SYNC)
//                       t = T-states in the cycle without wait states (T1–T3, T4, T5)
const FS = 0x80, FZ = 0x40, FAC = 0x10, FP = 0x04, F1 = 0x02, FC = 0x01;
// status byte bits (D7..D0): MEMR INP M1 OUT HLTA STACK /WO INTA
const ST = { MEMR: 0x80, INP: 0x40, M1: 0x20, OUT: 0x10, HLTA: 0x08, STACK: 0x04, WO: 0x02, INTA: 0x01 };
const STATUS = { M1: 0xA2, MR: 0x82, MW: 0x00, SR: 0x86, SW: 0x04, IR: 0x42, IW: 0x10, IA: 0x23, HA: 0x8A, IAH: 0x2B };
const SZP = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let p = i; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1;
  SZP[i] = (i & FS) | (i ? 0 : FZ) | ((p & 1) ? 0 : FP);
}
// opcodes whose fetch (M1) takes 5 T-states instead of 4
const M1_5T = new Uint8Array(256);
(() => {
  for (let op = 0x40; op < 0x80; op++) if (op !== 0x76 && (op & 7) !== 6 && ((op >> 3) & 7) !== 6) M1_5T[op] = 1; // MOV r,r
  for (let y = 0; y < 8; y++) if (y !== 6) { M1_5T[0x04 | (y << 3)] = 1; M1_5T[0x05 | (y << 3)] = 1; } // INR/DCR r
  for (let p = 0; p < 4; p++) { M1_5T[0x03 | (p << 4)] = 1; M1_5T[0x0B | (p << 4)] = 1; M1_5T[0xC5 | (p << 4)] = 1; } // INX DCX PUSH
  for (let y = 0; y < 8; y++) { M1_5T[0xC0 | (y << 3)] = 1; M1_5T[0xC4 | (y << 3)] = 1; M1_5T[0xC7 | (y << 3)] = 1; } // Rcc Ccc RST
  for (const op of [0xCD, 0xDD, 0xED, 0xFD, 0xE9, 0xF9]) M1_5T[op] = 1; // CALL (and aliases) PCHL SPHL
})();

class I8080 {
  constructor(bus) {
    this.bus = bus;
    this.log = true;
    this.cyc = [];
    this.intLine = false;   // INT input (active high on the 8080)
    this.intVector = 0xFF;  // instruction placed on the data bus during INTA (FFh = RST 7, a floating bus)
    this.cycles = 0;        // running T-state count (without wait states), kept even when logging is off
    this.reset();
  }
  // RESET clears PC, INTE and the halt state only; the other registers keep their values
  reset() {
    this.pc = 0; this.inte = 0; this.halted = false; this.eiDelay = false; this.lastEvent = null;
    if (this.a === undefined) { this.a = 0; this.f = F1; this.b = this.c = this.d = this.e = this.h = this.l = 0; this.sp = 0; }
  }
  snapshot() {
    const s = {};
    for (const k of ['a', 'f', 'b', 'c', 'd', 'e', 'h', 'l', 'sp', 'pc', 'inte', 'halted']) s[k] = this[k];
    return s;
  }
  get bc() { return (this.b << 8) | this.c; } set bc(v) { this.b = (v >> 8) & 0xFF; this.c = v & 0xFF; }
  get de() { return (this.d << 8) | this.e; } set de(v) { this.d = (v >> 8) & 0xFF; this.e = v & 0xFF; }
  get hl() { return (this.h << 8) | this.l; } set hl(v) { this.h = (v >> 8) & 0xFF; this.l = v & 0xFF; }
  get psw() { return (this.a << 8) | (this.f & 0xD5) | F1; } set psw(v) { this.a = (v >> 8) & 0xFF; this.f = (v & 0xD5) | F1; }

  // ---- bus cycles ----
  fetch() {
    const a = this.pc, v = this.bus.read(a) & 0xFF;
    this.cycles += M1_5T[v] ? 5 : 4;
    if (this.log) this.cyc.push({ k: 'M1', a, d: v, st: STATUS.M1, t: M1_5T[v] ? 5 : 4 });
    this.pc = (a + 1) & 0xFFFF;
    return v;
  }
  mr(a) { a &= 0xFFFF; const v = this.bus.read(a) & 0xFF; this.cycles += 3; if (this.log) this.cyc.push({ k: 'MR', a, d: v, st: STATUS.MR, t: 3 }); return v; }
  mw(a, v) { a &= 0xFFFF; v &= 0xFF; this.bus.write(a, v); this.cycles += 3; if (this.log) this.cyc.push({ k: 'MW', a, d: v, st: STATUS.MW, t: 3 }); }
  sr(a) { a &= 0xFFFF; const v = this.bus.read(a) & 0xFF; this.cycles += 3; if (this.log) this.cyc.push({ k: 'SR', a, d: v, st: STATUS.SR, t: 3 }); return v; }
  sw(a, v, t = 3) { a &= 0xFFFF; v &= 0xFF; this.bus.write(a, v); this.cycles += t; if (this.log) this.cyc.push({ k: 'SW', a, d: v, st: STATUS.SW, t }); }
  imm() { const v = this.mr(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
  imm16() { const lo = this.imm(); return (this.imm() << 8) | lo; }
  idle(t) { this.cycles += t; if (this.log) this.cyc.push({ k: 'ID', t }); }
  // the port number appears on both A7–A0 and A15–A8
  ioIn(p) { p &= 0xFF; const a = (p << 8) | p, v = this.bus.input(p) & 0xFF; this.cycles += 3; if (this.log) this.cyc.push({ k: 'IR', a, d: v, st: STATUS.IR, t: 3 }); return v; }
  ioOut(p, v) { p &= 0xFF; v &= 0xFF; const a = (p << 8) | p; this.bus.output(p, v); this.cycles += 3; if (this.log) this.cyc.push({ k: 'IW', a, d: v, st: STATUS.IW, t: 3 }); }
  push(v) { this.sp = (this.sp - 1) & 0xFFFF; this.sw(this.sp, v >> 8); this.sp = (this.sp - 1) & 0xFFFF; this.sw(this.sp, v); }
  pop() { const lo = this.sr(this.sp); this.sp = (this.sp + 1) & 0xFFFF; const hi = this.sr(this.sp); this.sp = (this.sp + 1) & 0xFFFF; return (hi << 8) | lo; }

  // ---- registers: 0 B, 1 C, 2 D, 3 E, 4 H, 5 L, 6 M (memory at HL), 7 A ----
  getR(i) {
    switch (i) { case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return this.h; case 5: return this.l; case 6: return this.mr(this.hl); case 7: return this.a; }
  }
  setR(i, v) {
    v &= 0xFF;
    switch (i) { case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: this.h = v; break; case 5: this.l = v; break; case 6: this.mw(this.hl, v); break; case 7: this.a = v; break; }
  }
  getRP(p) { return p === 0 ? this.bc : p === 1 ? this.de : p === 2 ? this.hl : this.sp; }
  setRP(p, v) { v &= 0xFFFF; if (p === 0) this.bc = v; else if (p === 1) this.de = v; else if (p === 2) this.hl = v; else this.sp = v; }
  cond(y) {
    const f = this.f;
    switch (y) { case 0: return !(f & FZ); case 1: return !!(f & FZ); case 2: return !(f & FC); case 3: return !!(f & FC);
      case 4: return !(f & FP); case 5: return !!(f & FP); case 6: return !(f & FS); case 7: return !!(f & FS); }
  }

  // ---- ALU ----
  add(v, c) {
    const a = this.a, r = a + v + c;
    this.f = SZP[r & 0xFF] | ((a ^ v ^ r) & FAC) | (r >> 8 & FC) | F1;
    this.a = r & 0xFF;
  }
  // subtraction is an addition of the complement: AC is the carry out of bit 3 of that addition
  sub(v, b, store) {
    const a = this.a, nv = (~v) & 0xFF, x = a + nv + (b ? 0 : 1);
    this.f = SZP[x & 0xFF] | ((a ^ nv ^ x) & FAC) | ((x & 0x100) ? 0 : FC) | F1;
    if (store) this.a = x & 0xFF;
  }
  alu(y, v) {
    switch (y) {
      case 0: this.add(v, 0); break;                    // ADD
      case 1: this.add(v, this.f & FC); break;          // ADC
      case 2: this.sub(v, 0, true); break;              // SUB
      case 3: this.sub(v, this.f & FC, true); break;    // SBB
      case 4: { const r = this.a & v; this.f = SZP[r] | (((this.a | v) & 0x08) << 1) | F1; this.a = r; break; } // ANA: AC = OR of bit 3
      case 5: this.a ^= v; this.f = SZP[this.a] | F1; break; // XRA
      case 6: this.a |= v; this.f = SZP[this.a] | F1; break; // ORA
      case 7: this.sub(v, 0, false); break;             // CMP
    }
  }
  inr(v) { const r = (v + 1) & 0xFF; this.f = SZP[r] | ((r & 0x0F) ? 0 : FAC) | (this.f & FC) | F1; return r; }
  dcr(v) { const r = (v - 1) & 0xFF; this.f = SZP[r] | ((r & 0x0F) === 0x0F ? 0 : FAC) | (this.f & FC) | F1; return r; }
  daa() {
    const a = this.a, lsb = a & 0x0F, msb = a >> 4;
    let corr = 0, cy = this.f & FC;
    if ((this.f & FAC) || lsb > 9) corr |= 0x06;
    if (cy || msb > 9 || (msb >= 9 && lsb > 9)) { corr |= 0x60; cy = FC; }
    this.add(corr, 0);
    this.f = (this.f & ~FC) | cy;
  }

  // ---- one instruction (or interrupt response); returns the machine-cycle log ----
  step() {
    this.cyc = [];
    const blockInt = this.eiDelay; this.eiDelay = false;
    if (this.intLine && this.inte && !blockInt) {
      // INTA replaces the fetch: the instruction comes from the data bus and PC is not incremented
      const op = this.intVector & 0xFF;
      this.cycles += M1_5T[op] ? 5 : 4;
      if (this.log) this.cyc.push({ k: 'IA', a: this.pc, d: op, st: this.halted ? STATUS.IAH : STATUS.IA, t: M1_5T[op] ? 5 : 4 });
      this.halted = false; this.inte = 0;
      this.lastEvent = 'INT';
      this.exec(op);
      return this.cyc;
    }
    this.lastEvent = null;
    if (this.halted) return this.cyc; // stopped in the halt state: no bus cycles until INT or RESET
    this.exec(this.fetch());
    return this.cyc;
  }

  exec(op) {
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7, p = y >> 1, q = y & 1;
    if (x === 0) {
      switch (z) {
        case 0: break; // NOP (08 10 18 20 28 30 38 are NOP too)
        case 1:
          if (!q) this.setRP(p, this.imm16());
          else { this.idle(3); this.idle(3); const r = this.hl + this.getRP(p); this.f = (this.f & ~FC) | (r > 0xFFFF ? FC : 0); this.hl = r; } // DAD
          break;
        case 2:
          if (!q) {
            if (p === 0) this.mw(this.bc, this.a);
            else if (p === 1) this.mw(this.de, this.a);
            else if (p === 2) { const n = this.imm16(); this.mw(n, this.l); this.mw(n + 1, this.h); } // SHLD
            else this.mw(this.imm16(), this.a); // STA
          } else {
            if (p === 0) this.a = this.mr(this.bc);
            else if (p === 1) this.a = this.mr(this.de);
            else if (p === 2) { const n = this.imm16(); this.l = this.mr(n); this.h = this.mr(n + 1); } // LHLD
            else this.a = this.mr(this.imm16()); // LDA
          }
          break;
        case 3: this.setRP(p, this.getRP(p) + (q ? -1 : 1)); break; // INX / DCX
        case 4: this.setR(y, this.inr(this.getR(y))); break;
        case 5: this.setR(y, this.dcr(this.getR(y))); break;
        case 6: { const n = this.imm(); this.setR(y, n); break; } // MVI
        case 7: {
          const a = this.a, c = this.f & FC;
          switch (y) {
            case 0: this.a = ((a << 1) | (a >> 7)) & 0xFF; this.f = (this.f & ~FC) | (a >> 7); break;   // RLC
            case 1: this.a = (a >> 1) | ((a & 1) << 7); this.f = (this.f & ~FC) | (a & 1); break;       // RRC
            case 2: this.a = ((a << 1) | c) & 0xFF; this.f = (this.f & ~FC) | (a >> 7); break;          // RAL
            case 3: this.a = (a >> 1) | (c << 7); this.f = (this.f & ~FC) | (a & 1); break;             // RAR
            case 4: this.daa(); break;
            case 5: this.a = (~a) & 0xFF; break;  // CMA
            case 6: this.f |= FC; break;          // STC
            case 7: this.f ^= FC; break;          // CMC
          }
          break;
        }
      }
    } else if (x === 1) {
      if (op === 0x76) { // HLT: a halt-acknowledge cycle, then the CPU stops
        this.cycles += 3;
        if (this.log) this.cyc.push({ k: 'HA', a: this.pc, d: 0xFF, st: STATUS.HA, t: 3 });
        this.halted = true;
      } else this.setR(y, this.getR(z)); // MOV
    } else if (x === 2) this.alu(y, this.getR(z));
    else {
      switch (z) {
        case 0: if (this.cond(y)) this.pc = this.pop(); break; // Rcc
        case 1:
          if (!q) { const v = this.pop(); if (p === 3) this.psw = v; else this.setRP(p, v); } // POP
          else if (p <= 1) this.pc = this.pop();   // RET (D9 is RET too)
          else if (p === 2) this.pc = this.hl;     // PCHL
          else this.sp = this.hl;                  // SPHL
          break;
        case 2: { const n = this.imm16(); if (this.cond(y)) this.pc = n; break; } // Jcc
        case 3:
          switch (y) {
            case 0: case 1: this.pc = this.imm16(); break; // JMP (CB is JMP too)
            case 2: { const n = this.imm(); this.ioOut(n, this.a); break; }
            case 3: { const n = this.imm(); this.a = this.ioIn(n); break; }
            case 4: { // XTHL
              const lo = this.sr(this.sp), hi = this.sr(this.sp + 1);
              this.sw(this.sp + 1, this.h); this.sw(this.sp, this.l, 5);
              this.h = hi; this.l = lo; break;
            }
            case 5: { const t = this.de; this.de = this.hl; this.hl = t; break; } // XCHG
            case 6: this.inte = 0; break;                            // DI
            case 7: this.inte = 1; this.eiDelay = true; break;       // EI: takes effect after the next instruction
          }
          break;
        case 4: { const n = this.imm16(); if (this.cond(y)) { this.push(this.pc); this.pc = n; } break; } // Ccc
        case 5:
          if (!q) this.push(p === 3 ? this.psw : this.getRP(p)); // PUSH
          else { const n = this.imm16(); this.push(this.pc); this.pc = n; } // CALL (DD ED FD are CALL too)
          break;
        case 6: this.alu(y, this.imm()); break;
        case 7: this.push(this.pc); this.pc = y << 3; break; // RST
      }
    }
  }
}

// ---- Disassembler (Intel mnemonics) ----
const DR = ['B', 'C', 'D', 'E', 'H', 'L', 'M', 'A'];
const DRP = ['B', 'D', 'H', 'SP'], DRP2 = ['B', 'D', 'H', 'PSW'];
const DCC = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];
const DALU = ['ADD', 'ADC', 'SUB', 'SBB', 'ANA', 'XRA', 'ORA', 'CMP'];
const DALUI = ['ADI', 'ACI', 'SUI', 'SBI', 'ANI', 'XRI', 'ORI', 'CPI'];
const ALIASES = new Set([0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0xCB, 0xD9, 0xDD, 0xED, 0xFD]);
const h2 = v => v.toString(16).toUpperCase().padStart(2, '0');
const h4 = v => v.toString(16).toUpperCase().padStart(4, '0');
const ihex = s => (/^[A-F]/.test(s) ? '0' : '') + s + 'H'; // Intel style: 0FFH, 1234H

// rec: optional array; when given, operands become placeholders ({n} {nn})
// and every byte read is recorded with its role (used to build the assembler's table).
// Returns { len, text, alias } — alias is true for the undocumented duplicate opcodes.
function disasm(read, addr, rec) {
  let pc = addr, kind = 'fix';
  const rd = () => { const v = read(pc & 0xFFFF); if (rec) rec.push(kind === 'fix' ? v : kind); pc++; return v; };
  const as = (k, f) => { kind = k; const v = f(); kind = 'fix'; return v; };
  const n8 = () => rec ? (as('n', rd), '{n}') : ihex(h2(rd()));
  const n16 = () => { if (rec) { as('nl', rd); as('nh', rd); return '{nn}'; } const lo = rd(); return ihex(h4((rd() << 8) | lo)); };
  const op = rd();
  const x = op >> 6, y = (op >> 3) & 7, z = op & 7, p = y >> 1, q = y & 1;
  let text;
  if (x === 0) {
    switch (z) {
      case 0: text = 'NOP'; break;
      case 1: text = q ? 'DAD ' + DRP[p] : 'LXI ' + DRP[p] + ',' + n16(); break;
      case 2: text = q ? ['LDAX B', 'LDAX D', null, null][p] : ['STAX B', 'STAX D', null, null][p];
        if (!text) text = (q ? ['LHLD ', 'LDA '] : ['SHLD ', 'STA '])[p - 2] + n16();
        break;
      case 3: text = (q ? 'DCX ' : 'INX ') + DRP[p]; break;
      case 4: text = 'INR ' + DR[y]; break;
      case 5: text = 'DCR ' + DR[y]; break;
      case 6: text = 'MVI ' + DR[y] + ',' + n8(); break;
      case 7: text = ['RLC', 'RRC', 'RAL', 'RAR', 'DAA', 'CMA', 'STC', 'CMC'][y]; break;
    }
  } else if (x === 1) text = op === 0x76 ? 'HLT' : 'MOV ' + DR[y] + ',' + DR[z];
  else if (x === 2) text = DALU[y] + ' ' + DR[z];
  else {
    switch (z) {
      case 0: text = 'R' + DCC[y]; break;
      case 1: text = !q ? 'POP ' + DRP2[p] : ['RET', 'RET', 'PCHL', 'SPHL'][p]; break;
      case 2: text = 'J' + DCC[y] + ' ' + n16(); break;
      case 3: text = [() => 'JMP ' + n16(), () => 'JMP ' + n16(), () => 'OUT ' + n8(), () => 'IN ' + n8(), () => 'XTHL', () => 'XCHG', () => 'DI', () => 'EI'][y](); break;
      case 4: text = 'C' + DCC[y] + ' ' + n16(); break;
      case 5: text = !q ? 'PUSH ' + DRP2[p] : 'CALL ' + n16(); break;
      case 6: text = DALUI[y] + ' ' + n8(); break;
      case 7: text = 'RST ' + y; break;
    }
  }
  return { len: pc - addr, text, alias: ALIASES.has(op) };
}

if (typeof module !== 'undefined') module.exports = { I8080, disasm, h2, h4, ihex, STATUS, ST, M1_5T };
