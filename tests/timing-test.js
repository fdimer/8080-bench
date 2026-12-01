// Checks T-state counts and the status byte of each machine cycle against the Intel 8080 datasheet.
// Usage: node tests/timing-test.js
const { I8080 } = require(require('path').join(__dirname, '..', 'src', 'i8080core.js'));
const run = (hex, setup) => {
  const mem = new Uint8Array(65536); hex.split(' ').forEach((b, i) => mem[i] = parseInt(b, 16));
  const cpu = new I8080({ read: a => mem[a], write: (a, v) => { mem[a] = v; }, input: () => 0xFF, output: () => {} });
  cpu.pc = 0; cpu.sp = 0x8000; cpu.hl = 0x9000; cpu.f = 0x02; if (setup) setup(cpu);
  return { cpu, cyc: cpu.step() };
};
const T = c => c.reduce((n, x) => n + x.t, 0);
const S = c => c.filter(x => x.k !== 'ID').map(x => x.st.toString(16).toUpperCase().padStart(2, '0')).join(' ');
// [bytes, T-states, status bytes of the bus cycles, name]
const cases = [
  ['00', 4, 'A2', 'NOP'], ['41', 5, 'A2', 'MOV B,C'], ['7E', 7, 'A2 82', 'MOV A,M'], ['77', 7, 'A2 00', 'MOV M,A'],
  ['06 05', 7, 'A2 82', 'MVI B'], ['36 05', 10, 'A2 82 00', 'MVI M'], ['01 34 12', 10, 'A2 82 82', 'LXI B'],
  ['3A 00 80', 13, 'A2 82 82 82', 'LDA'], ['32 00 80', 13, 'A2 82 82 00', 'STA'], ['2A 00 80', 16, 'A2 82 82 82 82', 'LHLD'],
  ['22 00 80', 16, 'A2 82 82 00 00', 'SHLD'], ['0A', 7, 'A2 82', 'LDAX B'], ['02', 7, 'A2 00', 'STAX B'], ['EB', 4, 'A2', 'XCHG'],
  ['80', 4, 'A2', 'ADD B'], ['86', 7, 'A2 82', 'ADD M'], ['C6 01', 7, 'A2 82', 'ADI'], ['04', 5, 'A2', 'INR B'],
  ['34', 10, 'A2 82 00', 'INR M'], ['03', 5, 'A2', 'INX B'], ['09', 10, 'A2', 'DAD B'], ['27', 4, 'A2', 'DAA'],
  ['07', 4, 'A2', 'RLC'], ['2F', 4, 'A2', 'CMA'], ['C3 00 10', 10, 'A2 82 82', 'JMP'], ['C2 00 10', 10, 'A2 82 82', 'JNZ'],
  ['CD 00 10', 17, 'A2 82 82 04 04', 'CALL'], ['C4 00 10', 17, 'A2 82 82 04 04', 'CNZ taken'], ['CC 00 10', 11, 'A2 82 82', 'CZ not taken'],
  ['C9', 10, 'A2 86 86', 'RET'], ['C0', 11, 'A2 86 86', 'RNZ taken'], ['C8', 5, 'A2', 'RZ not taken'], ['FF', 11, 'A2 04 04', 'RST 7'],
  ['E9', 5, 'A2', 'PCHL'], ['F9', 5, 'A2', 'SPHL'], ['C5', 11, 'A2 04 04', 'PUSH B'], ['F1', 10, 'A2 86 86', 'POP PSW'],
  ['E3', 18, 'A2 86 86 04 04', 'XTHL'], ['DB 01', 10, 'A2 82 42', 'IN'], ['D3 01', 10, 'A2 82 10', 'OUT'],
  ['FB', 4, 'A2', 'EI'], ['F3', 4, 'A2', 'DI'], ['76', 7, 'A2 8A', 'HLT'],
  ['08', 4, 'A2', 'NOP alias 08'], ['CB 00 10', 10, 'A2 82 82', 'JMP alias CB'], ['D9', 10, 'A2 86 86', 'RET alias D9'], ['DD 00 10', 17, 'A2 82 82 04 04', 'CALL alias DD'],
];
let bad = 0;
for (const [hex, expT, expS, name] of cases) {
  const { cyc } = run(hex);
  if (T(cyc) !== expT || S(cyc) !== expS) { bad++; console.log('MISMATCH', name, 'got', T(cyc), S(cyc), 'expected', expT, expS); }
}
// interrupt: RST 7 from the data bus, INTA status 23h; while halted 2Bh
{ const { cpu, cyc } = run('00', c => { c.inte = 1; c.intLine = true; });
  if (T(cyc) !== 11 || S(cyc) !== '23 04 04' || cpu.pc !== 0x38 || cpu.inte) { bad++; console.log('INT', T(cyc), S(cyc), cpu.pc); } }
{ const { cpu } = run('76'); cpu.inte = 1; cpu.intLine = true; const cyc = cpu.step();
  if (S(cyc) !== '2B 04 04' || cpu.halted || cpu.pc !== 0x38) { bad++; console.log('INT from HLT', S(cyc)); } }
// EI takes effect after the following instruction
{ const { cpu } = run('FB 00 00', c => { c.intLine = true; }); const c2 = cpu.step();
  if (c2[0].k !== 'M1') { bad++; console.log('EI delay'); } const c3 = cpu.step(); if (c3[0].k !== 'IA') { bad++; console.log('EI then INT'); } }
// flags: PUSH PSW shows bit 1 set, bits 3 and 5 clear
{ const { cyc } = run('F5', c => { c.f = 0xFF; }); if (cyc[2].d !== 0xD7) { bad++; console.log('PSW bits', cyc[2].d.toString(16)); } }
console.log(bad ? bad + ' mismatches' : 'All ' + (cases.length + 4) + ' timing and status checks match');
process.exit(bad ? 1 : 0);
