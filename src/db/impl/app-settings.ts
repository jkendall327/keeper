import { DEFAULT_POPULAR_TAG_SUGGESTION_LIMIT, normalizePopularTagSuggestionLimit } from "../types.ts";
import type { AppSettings, KeeperDB } from "../types.ts";
import type { SqliteDb } from "../sqlite-db.ts";
import { normalizeExtensionTitleMaxLength, parseExtensionTitleMaxLength } from "../../utils/extension-title.ts";
import type { KeeperDBContext } from "./context.ts";
import { rowString } from "./rows.ts";

type Flags = Omit<AppSettings, "extensionTitleMaxLength" | "popularTagSuggestionLimit">;

const FLAG_DEFAULTS: Flags = {
  extensionBadgeEnabled: true,
  linkPreviewFetchEnabled: true,
  linkPreviewDisplayEnabled: true,
  popularTagSuggestionsEnabled: true,
  sightAutoExpire: true,
  quickAddAutofocusEnabled: true,
  cleanupAutoTagRulesEnabled: true,
  cleanupArchiveTaggedEnabled: true,
  advancedModeEnabled: false,
};
const FLAG_NAMES = Object.keys(FLAG_DEFAULTS) as (keyof Flags)[];

export function readAppSettings(db: SqliteDb): AppSettings {
  const values = new Map(db.query("SELECT key, value FROM app_settings")
    .map(row => [rowString(row, "key"), rowString(row, "value")]));
  const flags = { ...FLAG_DEFAULTS };
  for (const name of FLAG_NAMES) {
    const value = values.get(name);
    if (value === "true" || value === "false") flags[name] = value === "true";
  }
  const limit = values.get("popularTagSuggestionLimit");
  return {
    ...flags,
    extensionTitleMaxLength: parseExtensionTitleMaxLength(values.get("extensionTitleMaxLength")),
    popularTagSuggestionLimit: limit === undefined
      ? DEFAULT_POPULAR_TAG_SUGGESTION_LIMIT
      : normalizePopularTagSuggestionLimit(Number(limit)),
  };
}

export function createAppSettingsMethods({ db, now }: KeeperDBContext): Pick<
  KeeperDB,
  "getAppSettings" | "updateAppSettings"
> {
  return {
    getAppSettings() {
      return Promise.resolve(readAppSettings(db));
    },

    updateAppSettings(input) {
      const changes: [string, boolean | number | undefined][] = FLAG_NAMES.map(name => [name, input[name]]);
      if (input.extensionTitleMaxLength !== undefined) {
        changes.push(["extensionTitleMaxLength", normalizeExtensionTitleMaxLength(input.extensionTitleMaxLength)]);
      }
      if (input.popularTagSuggestionLimit !== undefined) {
        changes.push(["popularTagSuggestionLimit", normalizePopularTagSuggestionLimit(input.popularTagSuggestionLimit)]);
      }
      db.transaction(() => {
        for (const [key, value] of changes) {
          if (value === undefined) continue;
          db.run(
            `INSERT INTO app_settings (key, value, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            [key, String(value), now()],
          );
        }
      });
      return Promise.resolve(readAppSettings(db));
    },
  };
}
