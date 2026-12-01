// Runs the standard 8080 CPU test programs (CP/M .COM files) and checks the
// output and the total T-state count against known-good values.
// Usage: node tests/cpu-tests.js path/to/folder-with-the-COM-files [--exm]
//   TST8080.COM  Microcosm Associates 8080/8085 CPU diagnostic (1980)
//   8080PRE.COM  8080 preliminary tests (Ian Bartholomew)
//   CPUTEST.COM  SuperSoft Diagnostics II (1981)
//   8080EXM.COM  8080 instruction exerciser (Ian Bartholomew), with --exm (takes several minutes)
// The test programs are not included in this repository.
const fs = require('fs'), path = require('path');
const { I8080 } = require(path.join(__dirname, '..', 'src', 'i8080core.js'));
const dir = process.argv[2];
if (!dir) { console.log('usage: node tests/cpu-tests.js <folder> [--exm]'); process.exit(1); }
const tests = [['TST8080.COM', 4924, /CPU IS OPERATIONAL/], ['8080PRE.COM', 7817, /Preliminary tests complete/], ['CPUTEST.COM', 255653383, /CPU TESTS OK/]];
if (process.argv.includes('--exm')) tests.push(['8080EXM.COM', 23803381171, /Tests complete/]);
let bad = 0;
for (const [name, expT, ok] of tests) {
  const mem = new Uint8Array(65536);
  mem.set(fs.readFileSync(path.join(dir, name)), 0x100);
  mem[0] = 0xD3; mem[1] = 0x00;                 // OUT 0: end of test (CP/M warm boot)
  mem[5] = 0xD3; mem[6] = 0x01; mem[7] = 0xC9;  // OUT 1 / RET: BDOS console output
  let done = false, out = '';
  const cpu = new I8080({ read: a => mem[a], write: (a, v) => { mem[a] = v; }, input: () => 0,
    output: p => {
      if (p === 0) done = true;
      else if (cpu.c === 2) out += String.fromCharCode(cpu.e);
      else if (cpu.c === 9) { for (let a = cpu.de; mem[a] !== 0x24; a = (a + 1) & 0xFFFF) out += String.fromCharCode(mem[a]); }
    } });
  cpu.log = false; cpu.pc = 0x100;
  const t0 = Date.now();
  while (!done) cpu.step();
  const pass = ok.test(out) && !/ERROR|FAIL/i.test(out) && cpu.cycles === expT;
  if (!pass) bad++;
  console.log(`--- ${name}: ${pass ? 'PASS' : 'FAIL'}  ${cpu.cycles} T-states (expected ${expT})  ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log(out.trim().split(/\r?\n/).map(l => '    ' + l).join('\n'));
}
console.log(bad ? bad + ' test(s) failed' : 'All tests passed');
process.exit(bad ? 1 : 0);
