import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const audio = {
  opened: 0,
  currentTime: 0,
  frequencies: [] as number[],
  sounding: [] as Array<() => void>,
  state: "suspended",
};
const endSounds = () => {
  audio.currentTime += 1;
  for (const end of audio.sounding.splice(0)) end();
};
class FakeAudioContext {
  constructor() {
    audio.opened += 1;
  }
  get state() {
    return audio.state;
  }
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    audio.state = "running";
    return Promise.resolve();
  }
  suspend() {
    audio.state = "suspended";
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
      onended: () => {},
      start() {
        audio.sounding.push(() => oscillator.onended());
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
  audio.opened = 0;
  audio.currentTime = 0;
  audio.frequencies = [];
  audio.sounding = [];
  audio.state = "suspended";
  vi.stubGlobal("window", {});
  vi.stubGlobal("AudioContext", FakeAudioContext);
});

afterEach(() => vi.unstubAllGlobals());

it("plays distinct tones for each alert and skips overlapping or disabled sounds", async () => {
  const { playNotificationSound, unlockNotificationAudio } = await import("./threadNotifications");
  unlockNotificationAudio();
  await Promise.resolve();
  await playNotificationSound("input", () => true);
  await playNotificationSound("failed", () => true);
  expect(audio.frequencies).toEqual([660, 880]);
  endSounds();
  await playNotificationSound("failed", () => false);
  expect(audio.frequencies).toEqual([660, 880]);
  await playNotificationSound("failed", () => true);
  endSounds();
  await playNotificationSound("completion", () => true);
  expect(audio.frequencies).toEqual([660, 880, 392, 294, 523, 659, 784]);
});

it("opens the sound output only while a tone plays", async () => {
  const { playNotificationSound, unlockNotificationAudio } = await import("./threadNotifications");
  await playNotificationSound("input", () => true);
  expect(audio.frequencies).toEqual([]);

  unlockNotificationAudio();
  await Promise.resolve();
  expect(audio.state).toBe("suspended");

  await Promise.all([
    playNotificationSound("input", () => true),
    playNotificationSound("failed", () => true),
  ]);
  expect(audio.frequencies).toEqual([660, 880]);
  expect(audio.state).toBe("running");
  endSounds();
  expect(audio.state).toBe("suspended");
});

it("opens no sound output while the desktop app plays the alert itself", async () => {
  const playAlertSound = vi.fn(() => Promise.resolve(true));
  vi.stubGlobal("window", { desktopBridge: { playAlertSound } });
  const { playNotificationSound } = await import("./threadNotifications");
  await playNotificationSound("input", () => true);
  expect(playAlertSound).toHaveBeenCalledOnce();
  expect(audio.opened).toBe(0);
  playAlertSound.mockResolvedValue(false);
  await playNotificationSound("input", () => true);
  expect(audio.frequencies).toEqual([660, 880]);
});

// macOS can ask for the microphone as soon as an app opens a sound output.
it("opens no sound output in the desktop app before the first tone", async () => {
  vi.stubGlobal("window", { desktopBridge: {} });
  const { playNotificationSound, unlockNotificationAudio } = await import("./threadNotifications");
  unlockNotificationAudio();
  await playNotificationSound("input", () => false);
  expect(audio.opened).toBe(0);
  await playNotificationSound("input", () => true);
  expect(audio.frequencies).toEqual([660, 880]);
  expect(audio.opened).toBe(1);
});
