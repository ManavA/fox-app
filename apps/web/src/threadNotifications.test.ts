import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const audio = { currentTime: 0, frequencies: [] as number[] };
class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  createGain() {
    return {
      gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
      connect() {},
      disconnect() {},
    };
  }
  createOscillator() {
    const oscillator = {
      frequency: { value: 0 },
      connect: (destination: unknown) => destination,
      start() {
        audio.frequencies.push(oscillator.frequency.value);
      },
      stop() {},
      disconnect() {},
    };
    return oscillator;
  }
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.frequencies = [];
  vi.stubGlobal("AudioContext", FakeAudioContext);
});

afterEach(() => vi.unstubAllGlobals());

it("plays distinct tones for each alert and skips overlapping or disabled sounds", async () => {
  const { playNotificationSound, unlockNotificationAudio } = await import("./threadNotifications");
  unlockNotificationAudio();
  await playNotificationSound("input", () => true);
  await playNotificationSound("failed", () => true);
  expect(audio.frequencies).toEqual([660, 880]);
  audio.currentTime += 1;
  await playNotificationSound("failed", () => false);
  expect(audio.frequencies).toEqual([660, 880]);
  await playNotificationSound("failed", () => true);
  audio.currentTime += 1;
  await playNotificationSound("completion", () => true);
  expect(audio.frequencies).toEqual([660, 880, 392, 294, 523, 659, 784]);
});
