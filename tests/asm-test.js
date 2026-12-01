// Assembles every instruction form in the opcode table and checks the bytes; then a sample program,
// round trips of the disassembler, and error cases.
// Usage: node tests/asm-test.js
const fs = require('fs'), path = require('path');
const load = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8').replace(/if \(typeof module[^\n]*/, '');
const { assemble, ASM_TABLE, disasm: dis } = new Function(load('i8080core.js') + '\n' + load('i8080asm.js') + '\nreturn { assemble, ASM_TABLE, disasm };')();
let n = 0, bad = 0;
const fail = (...a) => { bad++; if (bad < 20) console.log('FAIL', ...a); };
for (const [key, tpl] of ASM_TABLE) {
  const r = assemble('  ORG 100H\n  ' + key.replace('{NN}', '1234H').replace('{N}', '12H'));
  const exp = tpl.map(k => typeof k === 'number' ? k : k === 'n' ? 0x12 : k === 'nl' ? 0x34 : 0x12);
  const got = r.chunks[0] ? r.chunks[0].bytes : [];
  n++;
  if (r.errors.length || got.join() !== exp.join()) fail(key, JSON.stringify(r.errors), got, exp);
}
if (n !== 244) fail('expected 244 documented opcodes, table has', n);
// every documented opcode: disassemble with operands, reassemble, same bytes
for (let op = 0; op < 256; op++) {
  const bytes = [op, 0x5A, 0xA5];
  const d = dis(a => bytes[a - 0x200] ?? 0, 0x200);
  if (d.alias) continue;
  const r = assemble('  ORG 200H\n  ' + d.text);
  const got = r.chunks[0] ? r.chunks[0].bytes : [];
  if (r.errors.length || got.join() !== bytes.slice(0, d.len).join()) fail('round trip', d.text, r.errors, got);
}
const prog = `
; echo characters on an 88-2SIO (port A at 10h/11h)
STAT    EQU 10H
DATA    EQU 11H
        ORG 0
start:  LXI SP,STACK
        MVI A,3         ; ACIA master reset
        OUT STAT
        MVI A,15H       ; ÷16, 8N1
        OUT STAT
loop:   IN STAT
        RRC             ; RDRF -> carry
        JNC loop
        IN DATA
        PUSH PSW
wait:   IN STAT
        ANI 2           ; TDRE
        JZ wait
        POP PSW
        OUT DATA
        CPI 'Q'
        JNZ loop
        HLT
msg:    DB 'Hi',0DH,0AH,0
        DW start,1234H
        DS 4,0FFH
        RST 7
        MVI M,377Q
STACK   EQU 1000H
`;
const r = assemble(prog);
if (r.errors.length) fail('program', r.errors);
const bytes = r.chunks.flatMap(c => c.bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
const want = '31 00 10 3e 03 d3 10 3e 15 d3 10 db 10 0f d2 0b 00 db 11 f5 db 10 e6 02 ca 14 00 f1 d3 11 fe 51 c2 0b 00 76 48 69 0d 0a 00 00 00 34 12 ff ff ff ff ff 36 ff';
if (bytes !== want) fail('program bytes\n got ' + bytes + '\nwant ' + want);
for (const [src, msg] of [['  MOV A', 'not an 8080'], ['  MVI A,300', "doesn't fit"], ['x: NOP\nx: NOP', 'twice'], ['  JMP nowhere', 'unknown label'], ['  RST 8', 'RST takes'], ['M: NOP', 'register name'], ['  LD A,B', 'not an 8080']]) {
  const e = assemble(src).errors;
  if (!e.length || !e[0].msg.includes(msg)) fail('error case', JSON.stringify(src), JSON.stringify(e));
}
console.log(n + ' forms, ' + (bad ? bad + ' failures' : 'all correct'));
process.exit(bad ? 1 : 0);
