import {
  ClientSettingsFields,
  DEFAULT_CLIENT_SETTINGS,
  upgradeSavedClientSettings,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import { fromLenientJson } from "./schemaJson.ts";

/** The desktop app keeps its client settings in this file in its state directory. */
export const CLIENT_SETTINGS_FILE_NAME = "client-settings.json";

const decodeClientSettingsDocument = Schema.decodeEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const ReadableClientSettings = ClientSettingsFields.mapFields(
  (fields) =>
    Rec.map(fields, (field: Schema.Top, key) =>
      field.pipe(
        Schema.catchDecoding(() =>
          Effect.succeed(Option.fromUndefinedOr(DEFAULT_CLIENT_SETTINGS[key])),
        ),
      ),
    ) as unknown as typeof fields,
);
/** Reads saved client settings. A value this build cannot read uses its default; the rest load. */
export const SavedClientSettings = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.decodeTo(ReadableClientSettings, {
    decode: SchemaGetter.transform(
      (saved) => upgradeSavedClientSettings(saved) as typeof ReadableClientSettings.Encoded,
    ),
    encode: SchemaGetter.transform((settings): Record<string, unknown> => settings),
  }),
);
const decodeClientSettingsValue = Schema.decodeUnknownEffect(SavedClientSettings);

/** Decodes the file's `{ settings: {...} }` document or its flat legacy shape. */
export const decodeClientSettingsJson = Effect.fnUntraced(function* (raw: string) {
  const document = yield* decodeClientSettingsDocument(raw);
  // Select the shape before validation so invalid legacy settings cannot become defaults.
  return yield* decodeClientSettingsValue(
    Object.hasOwn(document, "settings") ? document.settings : document,
  );
});
