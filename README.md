# 8080 Bench

An Intel 8080 emulator for debugging programs and designing hardware, in a single web page.
It shows the 40-pin 8080A with live pin levels, and runs a program one T-state, one
instruction or full speed at a time.

**Live:** https://fdimer.github.io/8080-bench/ ([documentation](https://fdimer.github.io/8080-bench/docs/))

## What it shows

- **Pinout:** every pin of the 8080A, updated each T-state. Click φ1 or φ2 to pulse the clock;
  click INT, HOLD, READY or RESET to change them. Click any bus or control pin to give it a fault
  (disconnected, held high or held low) and watch what the program does.
- **Status latch:** during T1 of every machine cycle SYNC is high and the data bus carries the
  status byte (MEMR, INP, M1, OUT, HLTA, STACK, /WO, INTA). The bench decodes it, as an 8228 or
  8212 latches it for the rest of the system, and as an Altair front panel lights it.
- **Bus timing:** SYNC, DBIN, /WR, WAIT, the address and the data bus for each T-state of the
  current instruction, with wait states from READY and the halt state.
- **Disassembly, memory, memory bitmap, registers and flags,** with breakpoints, register,
  memory, pin and bus stops, as in Z80 Bench.
- **Program:** an assembler with Intel mnemonics, or hex and Intel HEX; binary files import as
  hex and are disassembled.

## The CPU core

`src/i8080core.js` runs the full 8080 instruction set with the 8080's own flag rules (parity, AC
after ANA and subtraction, DAA), the undocumented duplicate opcodes (08h–38h as NOP, CBh as JMP,
D9h as RET, DDh/EDh/FDh as CALL), and the datasheet's T-state counts. Each instruction returns
its machine cycles with their status bytes.

It passes the standard test programs with exact cycle counts:

| Program | Result | T-states |
|---|---|---|
| TST8080.COM (Microcosm Associates, 1980) | CPU IS OPERATIONAL | 4,924 |
| 8080PRE.COM (Ian Bartholomew) | Preliminary tests complete | 7,817 |
| CPUTEST.COM (SuperSoft Diagnostics II, 1981) | CPU TESTS OK | 255,653,383 |
| 8080EXM.COM (Ian Bartholomew) | all 25 groups PASS | 23,803,381,171 |

The test programs are not part of this repository. To run them:

```
node tests/cpu-tests.js path/to/folder-with-the-COM-files          # first three, about a second
node tests/cpu-tests.js path/to/folder-with-the-COM-files --exm    # adds 8080EXM, about a minute
node tests/timing-test.js    # T-states and status bytes against the Intel datasheet
node tests/asm-test.js       # every opcode assembles and disassembles back to itself
```

## Files

- `8080-bench.html`: the page (loads `src/`).
- `src/i8080core.js`: CPU core and disassembler. `src/i8080asm.js`: assembler.
- `build.py`: writes `8080-bench-standalone.html`, one file with everything inlined.

## Related

Built from [Z80 Bench](https://github.com/fdimer/z80-bench), like
[6502 Bench](https://github.com/fdimer/6502-bench). Machines built on it go on their own
branches, starting with the MITS Altair 8800.

## Licence

PolyForm Noncommercial 1.0.0: free for any noncommercial use. See `LICENSE.md` and `NOTICE`.
