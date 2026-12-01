# Altair 8800 (8080 Bench, `altair` branch)

A MITS Altair 8800 built on 8080 Bench from the 1975 Theory of Operation, the 8800 Operator's Manual
and the 88-2SIO documentation, as a reference for building a real Altair clone.

- **Front panel:** every light and switch of the original 8800 panel, driven the way the
  Display/Control board drives the CPU:
  - STOP pulls PRDY low on the next instruction fetch.
  - SINGLE STEP lets one *machine cycle* through. That is what the Theory of Operation's circuit
    does; the Operator's Manual says one instruction.
  - EXAMINE and EXAMINE NEXT jam a JMP (C3h, A0–A7, A8–A15) or a NOP onto the data bus.
  - DEPOSIT and DEPOSIT NEXT pulse MWRITE with A0–A7.
  - PROTECT and UNPROTECT set the flip-flop on the addressed memory board.
  - RESET and CLR, and POWER (memory comes up random).
- **The lights:** the status lights show the 8212 status latch (so a stopped fetch lights MEMR, M1
  and WO). The data lights show the DI bus (FFh from the pull-ups when nothing drives it). While the
  machine runs, each light glows by its share of the time, as on the real panel.
- **Hex display:** a line above the lights shows what the hex display planned for the clone would
  show: address, data and status while WAIT or HLTA is lit, RUN otherwise.
- **Memory:** 88-1MCS 1K boards (with write protect) or 88-16MCS 16K boards, from 0000h.
- **Sense switches:** A15–A8, read by `IN 377Q` (FFh).
- **88-2SIO:** two 6850 ACIAs at 10h–13h, with jumpered baud rates and character timing. Port 0
  goes to a terminal; paper tape images can be read through it. An optional interrupt jumper
  raises INT, which runs RST 7.
- **Clock:** the 8080 runs at 2 MHz, in real time, or at full speed.
- **88-ACR cassette interface:**
  - Its UART is at ports 6 and 7: 300 baud, 8 data bits, 1 stop bit, with active-low ready bits as on
    the 88-SIO.
  - The modem's tones are 2400 Hz for a 1 and 1850 Hz for a 0.
  - Recordings (WAV, MP3…) are demodulated by tone energy; byte images play as 300-baud tapes.
  - What a program writes to the ACR can be recorded and saved as WAV or bytes.
- **ROM board:** the 88-PMC (eight 1702A, 2K, with 0–3 wait states through XRDY), or an EPROM board of
  eight 2716s (16K) for MITS ROM BASIC. ROM files load by address (Intel HEX) or per socket, and stay
  in your browser only.

The bench's pinout, bus timing, disassembly, memory and debugging panels stay underneath. MITS
software (BASIC, the loaders) is not included.

```
node tests/altair-test.js    # memory, protect, sense switches, the jammed JMP/NOP, the 2SIO, the ACR and its modem, the ROM board
```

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
