import {
  attentionNoteAttack,
  attentionNoteLength,
  attentionTones,
  attentionToneStep,
} from "@t3tools/shared/attentionTones";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg({ context: "notification setting, no notifications or sound" })`Off`,
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string | Msg>;

export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (count > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#e5484d";
      context.beginPath();
      context.arc(32, 32, 28, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "white";
      context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(count > 9 ? "9+" : String(count), 32, 34);
      image = canvas.toDataURL("image/png");
    }
  }
  if (!bridge) {
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.sizes.value = "64x64";
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count, image }).catch(() => undefined);
}

let audioContext: AudioContext | undefined;
let audioUnlocked = false;
let playingUntil = 0;
let soundsPending = 0;

// An open sound output keeps working in silence, and can keep a laptop from sleeping.
function restAudio(context: AudioContext) {
  if (soundsPending === 0) void context.suspend().catch(() => undefined);
}

// Electron needs no gesture, and an open output can make macOS ask for the microphone.
const needsGesture = () => window.desktopBridge === undefined;

export function unlockNotificationAudio() {
  if (audioUnlocked || typeof AudioContext === "undefined" || !needsGesture()) return;
  const context = (audioContext ??= new AudioContext());
  void context.resume().then(
    () => {
      audioUnlocked = true;
      restAudio(context);
    },
    () => undefined,
  );
}

export async function playNotificationSound(
  kind: keyof typeof attentionTones,
  shouldPlay: () => boolean,
): Promise<void> {
  if (!shouldPlay()) return;
  if (!needsGesture()) {
    if (await window.desktopBridge?.playAlertSound?.()) return;
    audioContext ??= new AudioContext();
    audioUnlocked = true;
  }
  const context = audioContext;
  if (!context || !audioUnlocked) return;
  soundsPending += 1;
  await context.resume().catch(() => undefined);
  soundsPending -= 1;
  const now = context.currentTime;
  if (context.state !== "running" || now < playingUntil) return restAudio(context);
  for (const [index, frequency] of attentionTones[kind].entries()) {
    const start = now + index * attentionToneStep;
    const end = start + attentionNoteLength;
    const oscillator = context.createOscillator();
    oscillator.frequency.value = frequency;
    const volume = context.createGain();
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.08, start + attentionNoteAttack);
    volume.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(volume).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(end);
    oscillator.onended = () => {
      oscillator.disconnect();
      volume.disconnect();
      soundsPending -= 1;
      restAudio(context);
    };
    soundsPending += 1;
    playingUntil = end;
  }
}
