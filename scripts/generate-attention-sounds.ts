import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  attentionNoteAttack,
  attentionNoteLength,
  attentionSoundName,
  attentionTones,
  attentionToneStep,
} from "../packages/shared/src/attentionTones.ts";

const outputs = [
  "../apps/mobile/assets/attention-sounds/",
  "../apps/mobile-nitro/ios/ReactNitro/",
  "../apps/mobile-nitro/android/app/src/main/res/raw/",
].map((path) => new URL(path, import.meta.url));

const sampleRate = 16_000;

function wave(frequencies: readonly number[]) {
  const samples = Math.ceil(
    (attentionToneStep * (frequencies.length - 1) + attentionNoteLength) * sampleRate,
  );
  const output = Buffer.alloc(44 + samples * 2);
  output.write("RIFF");
  output.writeUInt32LE(output.length - 8, 4);
  output.write("WAVEfmt ", 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22);
  output.writeUInt32LE(sampleRate, 24);
  output.writeUInt32LE(sampleRate * 2, 28);
  output.writeUInt16LE(2, 32);
  output.writeUInt16LE(16, 34);
  output.write("data", 36);
  output.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    let sample = 0;
    for (const [note, frequency] of frequencies.entries()) {
      const time = index / sampleRate - note * attentionToneStep;
      if (time < 0 || time >= attentionNoteLength) continue;
      const envelope = Math.min(
        time / attentionNoteAttack,
        (attentionNoteLength - time) / (attentionNoteLength - attentionNoteAttack),
      );
      sample += Math.sin(time * frequency * 2 * Math.PI) * envelope * 0.18;
    }
    output.writeInt16LE(Math.round(sample * 32_767), 44 + index * 2);
  }
  return output;
}

Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const output of outputs) {
    yield* fs.makeDirectory(yield* path.fromFileUrl(output), { recursive: true });
  }
  for (const kind of ["input", "completion", "failed"] as const) {
    const audio = wave(attentionTones[kind]);
    for (const output of outputs) {
      const file = yield* path.fromFileUrl(new URL(`${attentionSoundName(kind)}.wav`, output));
      yield* fs.writeFile(file, audio);
    }
  }
}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
