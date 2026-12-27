import * as Schema from "effect/Schema";

const CODES = ["not-an-export", "manifest-only", "damaged", "too-large", "encrypted"] as const;
export type WebChatExportErrorCode = (typeof CODES)[number];

/** An export that cannot be read; `errorMessages.ts` holds the text a person sees. */
export class WebChatExportError extends Schema.TaggedError<WebChatExportError>()(
  "WebChatExportError",
  { code: Schema.Literals(CODES) },
) {
  override get message(): string {
    return `The chat export could not be read: ${this.code}.`;
  }
}

export const isWebChatExportError = Schema.is(WebChatExportError);
