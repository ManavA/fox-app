import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/** `input` is Linux's remote control portal; macOS grants input with `accessibility`. */
export const ComputerPermissionId = Schema.Literals(["accessibility", "screen_recording", "input"]);
export type ComputerPermissionId = typeof ComputerPermissionId.Type;

export const ComputerPermission = Schema.Struct({
  id: ComputerPermissionId,
  granted: Schema.Boolean,
  detail: Schema.optionalKey(Schema.String),
});
export type ComputerPermission = typeof ComputerPermission.Type;

export const ComputerControlStatus = Schema.Struct({
  /**
   * `no-desktop-app`: a server without the desktop app has no indicator or Stop button to show.
   * `no-helper`: this build has no helper for this system.
   */
  availability: Schema.Literals(["ready", "no-desktop-app", "no-helper"]),
  /** Whether a person allowed it in the desktop app. The setting alone turns nothing on. */
  approved: Schema.Boolean,
  /** The approval ends when the desktop app closes, because this computer cannot keep it safely. */
  untilQuit: Schema.optionalKey(Schema.Boolean),
  platform: Schema.String,
  /** macOS only, such as `27.2`. Apple renamed a permission between versions. */
  systemVersion: Schema.optionalKey(Schema.String),
  permissions: Schema.Array(ComputerPermission),
  controller: Schema.NullOr(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.String,
      app: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ComputerControlStatus = typeof ComputerControlStatus.Type;

/** An agent writes this link in its answer; the app opens the setup page for it. */
export const COMPUTER_SETUP_LINK = "t3-settings://computer-control";

/**
 * `ask` shows the system's own request, or its settings page when the system does not ask again.
 * `restart` restarts the desktop app, for a permission the system gives only to a new process.
 */
export const ComputerPermissionHelp = Schema.Literals(["ask", "settings", "finder", "restart"]);
export type ComputerPermissionHelp = typeof ComputerPermissionHelp.Type;

export const ComputerPermissionInput = Schema.Struct({
  permission: ComputerPermissionId,
  help: ComputerPermissionHelp,
});
export type ComputerPermissionInput = typeof ComputerPermissionInput.Type;

/** `title` is what the helper read from Fox's own test window, or null when it found none. */
export const ComputerControlTestResult = Schema.Struct({ title: Schema.NullOr(Schema.String) });

/**
 * The app in Applications that has this one's name. Only `replaceable`, a Fox that is not newer
 * and does not run, may go to the Trash.
 */
export const DesktopReplacedApp = Schema.Struct({
  kind: Schema.Literals(["replaceable", "newer", "running", "other-app"]),
  version: Schema.NullOr(Schema.String),
});
export type DesktopReplacedApp = typeof DesktopReplacedApp.Type;

/** What only the desktop app can say about this computer while the person sets it up. */
export const DesktopComputerSetup = Schema.Struct({
  /**
   * macOS permissions stick to a copy in Applications. `temporary`: macOS runs a quarantined app
   * from a random read-only folder. `elsewhere` is fine, as is every place on Linux.
   */
  location: Schema.Literals(["applications", "disk-image", "temporary", "downloads", "elsewhere"]),
  /** Paths of other Fox copies, whose entries in System Settings look like this one's. */
  otherCopies: Schema.Array(Schema.String),
  /** What a move to Applications would meet there. */
  replaces: Schema.NullOr(DesktopReplacedApp),
  /** An organization manages this Mac and may keep the person from changing permissions. */
  managed: Schema.Boolean,
  microphone: Schema.Literals(["not-determined", "granted", "denied", "restricted", "unknown"]),
});
export type DesktopComputerSetup = typeof DesktopComputerSetup.Type;

/**
 * Each answers whether it worked. `test-notification`: whether the system showed it.
 * `look-again`: the next read looks for other copies anew.
 */
export const DesktopComputerSetupAction = Schema.Literals([
  "look-again",
  "move-to-applications",
  "ask-microphone",
  "open-microphone-settings",
  "open-notification-settings",
  "test-notification",
  "show-test-window",
  "close-test-window",
]);
export type DesktopComputerSetupAction = typeof DesktopComputerSetupAction.Type;

/** What macOS asks a person to allow Fox, in the order in which the permission card shows it. */
export const MacPermissionId = Schema.Literals([
  "accessibility",
  "screen-recording",
  "full-disk-access",
  "notifications",
  "microphone",
]);
export type MacPermissionId = typeof MacPermissionId.Type;

export const MacPermissionStatus = Schema.Struct({
  permissions: Schema.Array(
    Schema.Struct({
      id: MacPermissionId,
      granted: Schema.Boolean,
      /** Left out of the count of permissions that Fox needs. */
      optional: Schema.Boolean,
    }),
  ),
  /** Granted, but this running Fox does not have it yet. */
  needsRestart: Schema.Boolean,
});
export type MacPermissionStatus = typeof MacPermissionStatus.Type;

export class ComputerControlError extends Schema.TaggedError<ComputerControlError>()(
  "ComputerControlError",
  {
    code: Schema.String,
    message: Schema.String,
    missing: Schema.optionalKey(Schema.Array(ComputerPermissionId)),
  },
) {}

/** Super agent mode: every agent works with full access and without questions from Fox. */
export const SuperAgentStatus = Schema.Struct({
  /** `managed`: the organization's policy keeps chats below full access. */
  availability: Schema.Literals(["ready", "no-desktop-app", "managed"]),
  on: Schema.Boolean,
  /** It turns off when the desktop app closes, because this computer cannot keep it safely. */
  untilQuit: Schema.optionalKey(Schema.Boolean),
});
export type SuperAgentStatus = typeof SuperAgentStatus.Type;

export class SuperAgentError extends Schema.TaggedError<SuperAgentError>()("SuperAgentError", {
  message: Schema.String,
}) {}

/** From the desktop app, over the pipe only it and its server share. */
export const DesktopComputerEvent = Schema.Union([
  /** The indicator with its Stop button is on the screen. */
  Schema.Struct({ type: Schema.Literal("indicatorShown") }),
  Schema.Struct({ type: Schema.Literal("stop") }),
  /** The sign that Fox records is on the screen. */
  Schema.Struct({ type: Schema.Literal("recordingShown") }),
  Schema.Struct({
    type: Schema.Literal("recording"),
    action: Schema.Literals(["pause", "resume", "stop"]),
  }),
  Schema.Struct({
    type: Schema.Literal("approval"),
    approved: Schema.Boolean,
    /** Repeats the command's `ask`. */
    asked: Schema.Boolean,
    untilQuit: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("superAgent"),
    on: Schema.Boolean,
    asked: Schema.Boolean,
    untilQuit: Schema.optionalKey(Schema.Boolean),
    /** Repeats the command's `turn`. */
    turn: Schema.optionalKey(Schema.Int),
    /** The person turned it off in the app itself. */
    off: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type DesktopComputerEvent = typeof DesktopComputerEvent.Type;

export const DesktopComputerCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("showIndicator"),
    title: Schema.String,
    superAgent: Schema.optionalKey(Schema.Boolean),
  }),
  /** Names the app that is being controlled in the indicator. */
  Schema.Struct({ type: Schema.Literal("nameApp"), app: Schema.String }),
  /** Fox waits while the person moves the pointer. */
  Schema.Struct({ type: Schema.Literal("setPaused"), paused: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("hideIndicator") }),
  /** Shows that Fox writes down what the person does, with Pause and Stop. */
  Schema.Struct({ type: Schema.Literal("showRecording") }),
  Schema.Struct({ type: Schema.Literal("setRecording"), paused: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("hideRecording") }),
  Schema.Struct({
    type: Schema.Literal("helpWithPermission"),
    ...ComputerPermissionInput.fields,
  }),
  /** With `ask`, the desktop app asks the person in its own window first. */
  Schema.Struct({ type: Schema.Literal("checkApproval"), ask: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("forgetApproval") }),
  /** Super agent mode has its own approval, because it allows much more. */
  Schema.Struct({
    type: Schema.Literal("checkSuperAgent"),
    ask: Schema.Boolean,
    /** Counts the turn offs, so that an answer to a question from before one is known as such. */
    turn: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({ type: Schema.Literal("forgetSuperAgent") }),
]);
export type DesktopComputerCommand = typeof DesktopComputerCommand.Type;

const WindowTarget = {
  window: Schema.optional(
    Schema.String.annotate({
      description: "Window id such as `w3`, or `screen1` for a whole display.",
    }),
  ),
  app: Schema.optional(
    Schema.String.annotate({
      description: "App name or id. Without window or app: the last window used.",
    }),
  ),
};

const MaxEdge = Schema.Int.check(Schema.isBetween({ minimum: 64, maximum: 2_560 })).annotate({
  description: "Longest side of the picture.",
});

export const ComputerAppsInput = Schema.Struct({
  // An empty struct serializes as `anyOf [object, array]`, which some providers reject.
  app: Schema.optional(
    Schema.String.annotate({
      description: "Only apps whose name contains this. Reads that app's window.",
    }),
  ),
});

export const ComputerLookInput = Schema.Struct({
  ...WindowTarget,
  find: Schema.optional(
    Schema.String.annotate({
      description: "Return only elements with this text, also out of view.",
    }),
  ),
  inside: Schema.optional(
    Schema.String.annotate({
      description: "Element id. Return everything in it, with long text.",
    }),
  ),
  picture: Schema.optional(
    Schema.String.annotate({
      description:
        "Only for what text cannot say: the image, colour or layout to check. A window without readable elements brings its own. `none`: never.",
    }),
  ),
  region: Schema.optional(
    Schema.Struct({
      x: Schema.Finite,
      y: Schema.Finite,
      width: Schema.Finite,
      height: Schema.Finite,
    }).annotate({
      description: "Zoom: a part of the last picture, in its pixels.",
    }),
  ),
  max_edge: Schema.optional(MaxEdge),
});
export type ComputerLookInput = typeof ComputerLookInput.Type;

const place = {
  on: Schema.optional(
    Schema.String.annotate({
      description:
        "Element id such as `e4` or `t2`, or its exact label, such as `Save` or `button Save`. A label may appear during the batch.",
    }),
  ),
  x: Schema.optional(Schema.Finite.annotate({ description: "Pixel in the last picture." })),
  y: Schema.optional(Schema.Finite),
};

/** One flat object: several providers reject or mangle a union of steps. */
export const ComputerStep = Schema.Struct({
  do: Schema.Literals([
    "click",
    "type",
    "key",
    "scroll",
    "drag",
    "set",
    "menu",
    "open",
    "focus",
    "wait",
  ]),
  ...place,
  to: Schema.optional(Schema.Struct(place).annotate({ description: "drag: where to." })),
  through: Schema.optional(
    // Not a tuple: some providers reject its `prefixItems`.
    Schema.Array(Schema.Array(Schema.Finite).check(Schema.isMinLength(2), Schema.isMaxLength(2)))
      .check(Schema.isMaxLength(256))
      .annotate({ description: "drag: pixels [x, y] to pass on the way, to draw." }),
  ),
  text: Schema.optional(
    Schema.String.annotate({
      description:
        "type: text to add. set: the new value, or the option of a choice. wait: text to wait for.",
    }),
  ),
  keys: Schema.optional(
    Schema.String.annotate({
      description: "key: such as `mod+s` (mod is Cmd or Ctrl), `enter`, `f5`.",
    }),
  ),
  path: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description: 'menu: such as ["File", "Save"].',
    }),
  ),
  app: Schema.optional(Schema.String.annotate({ description: "open: app to start or switch to." })),
  button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
  count: Schema.optional(
    Schema.Int.annotate({ description: "Clicks, key presses, or lines to scroll." }),
  ),
  modifiers: Schema.optional(Schema.Array(Schema.String)),
  direction: Schema.optional(Schema.Literals(["up", "down", "left", "right"])),
  gone: Schema.optional(
    Schema.Boolean.annotate({ description: "wait: until the text disappears." }),
  ),
  timeout_ms: Schema.optional(Schema.Int),
  repeat: Schema.optional(
    Schema.Int.annotate({
      description:
        "click, key, scroll: up to this often, until nothing changes. Returns rows passed.",
    }),
  ),
  until: Schema.optional(Schema.String.annotate({ description: "Repeat until this text shows." })),
  foreground: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Bring the app to the front and use the user's own pointer. Only when the app ignored the step without it.",
    }),
  ),
});

export const ComputerActInput = Schema.Struct({
  ...WindowTarget,
  steps: Schema.Array(ComputerStep).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  picture: Schema.optional(
    Schema.String.annotate({ description: "As in computer_look, but only what changed." }),
  ),
  max_edge: Schema.optional(MaxEdge),
});
export type ComputerActInput = typeof ComputerActInput.Type;

export const ComputerScreenshot = Schema.Struct({
  mimeType: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
  data: Schema.String,
});
