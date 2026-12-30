import { assert, describe, it } from "@effect/vitest";

import {
  endProgram,
  makeProgramSignals,
  programStatus,
  readProgramSignals,
  readClaudeTrustPrompt,
  clearClaudeTrustPrompt,
  type ProgramSignals,
} from "./ProgramSignals.ts";

const base64 = (text: string) => Buffer.from(text).toString("base64");

function read(signals: ProgramSignals, data: string, now = 0, isProgramRunning = true) {
  return readProgramSignals(signals, data, { now, isProgramRunning, hostname: "studio.local" });
}

const PAPER = { foreground: "#27272a", background: "#fcfcfc" };
const INK = { foreground: "#f5f5f5", background: "#0a0a0a" };

const noticeKind = (signals: ProgramSignals) => signals.notice?.kind;

describe("readProgramSignals", () => {
  it("follows a program's status and answers its question about support", () => {
    const signals = makeProgramSignals();
    assert.deepEqual(read(signals, "\x1b]7501;?\x1b\\"), [
      "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\",
    ]);
    read(signals, "\x1b]7501;state=working:app=agent:progress=40\x07");
    assert.deepEqual(programStatus(signals), {
      state: "working",
      kind: null,
      progress: 40,
      message: null,
    });
    assert.isNull(signals.notice);
    read(
      signals,
      `\x1b]7501;state=blocked:id=ask/1:kind=permission:msg=${base64("Run é?")}\x07`,
      5,
    );
    assert.deepEqual(programStatus(signals), {
      state: "blocked",
      kind: "permission",
      progress: null,
      message: "Run é?",
    });
    assert.deepEqual(signals.notice, { kind: "blocked", title: null, text: "Run é?", at: 5 });
    read(signals, "\x1b]7501;state=clear:id=ask\x07");
    assert.equal(programStatus(signals)?.state, "working");
    read(signals, "\x1b]7501;state=done\x07", 10_000);
    assert.equal(noticeKind(signals), "done");
    read(signals, "\x1b]7501;state=clear\x07");
    assert.isNull(programStatus(signals));
  });

  it("answers what a program asks about the colours, in the way it asked", () => {
    const signals = makeProgramSignals();
    const ask = (data: string, colors: typeof PAPER | null = PAPER) =>
      readProgramSignals(signals, data, { now: 0, isProgramRunning: true, hostname: "", colors });
    const foreground = "10;rgb:2727/2727/2a2a";
    const background = "11;rgb:fcfc/fcfc/fcfc";
    assert.deepEqual(ask("\x1b]10;?\x1b\\\x1b]11;?\x07"), [
      `\x1b]${foreground}\x1b\\`,
      `\x1b]${background}\x07`,
    ]);
    assert.deepEqual(ask("\x1b]10;?;?\x07"), [`\x1b]${foreground}\x07`, `\x1b]${background}\x07`]);
    assert.deepEqual(ask("text\x1b[?99"), []);
    assert.deepEqual(ask("6n\x1b[?2031$"), ["\x1b[?997;2n"]);
    assert.deepEqual(ask("p\x1b[?25;2031h\x1b[?2031$p"), ["\x1b[?2031;2$y", "\x1b[?2031;1$y"]);
    assert.isTrue(signals.colorReports);
    assert.deepEqual(ask("\x1b[?996n", INK), ["\x1b[?997;1n"]);
    assert.deepEqual(ask("\x1b]11;?\x07\x1b[?996n", null), []);

    assert.deepEqual(ask("\x1b]11;rgb:0/0/0\x07\x1b]11;?\x07"), []);
    assert.deepEqual(ask("\x1b]111\x07\x1b]11;?\x07"), [`\x1b]${background}\x07`]);
    endProgram(signals);
    assert.isFalse(signals.colorReports);
  });

  it("discards a status report that breaks the protocol's rules", () => {
    const signals = makeProgramSignals();
    for (const body of [
      "state=sleeping",
      "id=a",
      "state=working:id=a//b",
      "state=working:msg=YQ=b",
      `state=working:msg=${base64("a\x1bb")}`,
    ]) {
      read(signals, `\x1b]7501;${body}\x07`);
      assert.isNull(programStatus(signals), body);
    }
  });

  it("reads each kind of notification, split at any place", () => {
    for (const [sequence, title, text] of [
      ["\x1b]9;Turn complete\x07", null, "Turn complete"],
      ["\x1b]777;notify;Agent;Needs you; now\x1b\\", "Agent", "Needs you; now"],
      ["\x1b]99;i=1:d=0;Agent\x1b\\\x1b]99;i=1:p=body;Needs you\x1b\\", "Agent", "Needs you"],
    ] as const) {
      for (let cut = 0; cut <= sequence.length; cut += 1) {
        const signals = makeProgramSignals();
        read(signals, `a${sequence.slice(0, cut)}`, 1);
        read(signals, `${sequence.slice(cut)}b`, 1);
        assert.deepEqual(signals.notice, { kind: "message", title, text, at: 1 });
      }
    }
  });

  it("keeps hostile text to one plain short line and limits how often it alerts", () => {
    const signals = makeProgramSignals();
    read(signals, `\x1b]777;notify;\u202Eevil\u200B;a\n\tb${"x".repeat(1_000)}\x07`);
    assert.equal(signals.notice?.title, "evil");
    assert.match(signals.notice?.text ?? "", /^a bx+…$/);
    assert.equal(signals.notice?.text?.length, 240);
    for (let now = 1; now < 3_000; now += 100) read(signals, "\x1b]9;again\x07", now);
    assert.equal(signals.notice?.at, 0);
    read(signals, "\x1b]7501;state=blocked\x07", 100);
    read(signals, "\x1b]7501;state=working\x07\x1b]7501;state=blocked\x07", 200);
    assert.equal(signals.notice?.at, 100);
    read(signals, `\x1b]9;${"y".repeat(1_000_000)}\x07`, 60_000);
    assert.equal(signals.notice?.at, 100);
  });

  it("counts only a program's own bell", () => {
    const signals = makeProgramSignals();
    read(signals, "\x07", 0, false);
    read(signals, "\x1b]0;title\x07\x1bPq\x07\x1b\\\x1b]52;c;QQ==\x07");
    assert.isNull(signals.notice);
    read(signals, "\x07");
    assert.equal(noticeKind(signals), "bell");
  });

  it("shows progress and its failure", () => {
    const signals = makeProgramSignals();
    read(signals, "\x1b]9;4;1;65\x07");
    assert.deepInclude(programStatus(signals), { state: "working", progress: 65 });
    read(signals, "\x1b]9;4;2;65\x07");
    assert.deepInclude(programStatus(signals), { state: "error", progress: 65 });
    read(signals, "\x1b]9;4;0\x07");
    assert.isNull(programStatus(signals));
  });

  it("drops what a gone program was doing and keeps what it finished", () => {
    const signals = makeProgramSignals();
    read(signals, "\x1b]133;C\x07\x1b]2;⠋ Fix the build\x07\x1b]7501;state=working\x07");
    assert.equal(signals.title, "Fix the build");
    read(signals, "\x1b]133;D;0\x07");
    assert.isNull(signals.title);
    assert.isNull(programStatus(signals));
    read(signals, "\x1b]7501;state=done\x07");
    endProgram(signals);
    assert.equal(programStatus(signals)?.state, "done");
    read(signals, "\x1b]133;C\x07");
    assert.isNull(programStatus(signals));
  });

  it("follows the shell's folder on this computer only", () => {
    const signals = makeProgramSignals();
    read(signals, "\x1b]7;file://studio/srv/my%20app\x07");
    assert.equal(signals.currentDirectory, "/srv/my app");
    read(signals, "\x1b]7;file://remote.example/root\x07");
    assert.equal(signals.currentDirectory, "/srv/my app");
    read(signals, "\x1b]7;file:///C:/work\x07");
    assert.equal(signals.currentDirectory, "C:/work");
  });
});

it("reports Claude's split trust prompt until the person answers", () => {
  const signals = makeProgramSignals();
  readClaudeTrustPrompt(signals, "\x1b[1mTrust this ");
  readClaudeTrustPrompt(signals, "folder?\x1b[0m");
  assert.deepEqual(programStatus(signals), {
    state: "blocked",
    kind: "permission",
    progress: null,
    message: "Trust this folder?",
  });
  assert.isTrue(clearClaudeTrustPrompt(signals));
  assert.isNull(programStatus(signals));
});
