import { extractUrls } from "../url-detect.ts";
import type { AutoTagRule, AutoTagRuleInput, AutoTagRunResult, KeeperDB } from "../types.ts";
import type { KeeperDBContext } from "./context.ts";
import { rowNumber, rowString } from "./rows.ts";

export function createAutoTagRuleMethods({ db, ensureTag, now }: KeeperDBContext): Pick<
  KeeperDB,
  | "getAutoTagRules"
  | "createAutoTagRule"
  | "updateAutoTagRule"
  | "deleteAutoTagRule"
  | "runAutoTagRules"
> {
  function normalizeRuleInput(input: AutoTagRuleInput): AutoTagRuleInput {
    const pattern = input.pattern.trim();
    if (pattern === "") throw new Error("Pattern is required");
    try {
      new RegExp(pattern, "i");
    } catch {
      throw new Error("Pattern must be a valid regular expression");
    }

    const tagNames = Array.from(
      new Set(input.tagNames.map((name) => name.trim()).filter((name) => name !== "")),
    );
    if (tagNames.length === 0) throw new Error("At least one tag is required");
    return { pattern, tagNames };
  }

  function readRules(): AutoTagRule[] {
    const tagNames = new Map<number, string[]>();
    for (const row of db.query("SELECT rule_id, tag_name FROM auto_tag_rule_tags ORDER BY tag_name")) {
      const ruleId = rowNumber(row, "rule_id");
      tagNames.set(ruleId, [...(tagNames.get(ruleId) ?? []), rowString(row, "tag_name")]);
    }
    return db.query("SELECT * FROM auto_tag_rules ORDER BY created_at DESC, id DESC").map((row) => {
      const id = rowNumber(row, "id");
      return {
        id,
        pattern: rowString(row, "pattern"),
        tagNames: tagNames.get(id) ?? [],
        created_at: rowString(row, "created_at"),
        updated_at: rowString(row, "updated_at"),
      };
    });
  }

  // Every write replaces a rule's tags along with it.
  function saveTags(id: number, tagNames: string[]): AutoTagRule {
    db.run("DELETE FROM auto_tag_rule_tags WHERE rule_id = ?", [id]);
    for (const tagName of tagNames) {
      db.run("INSERT INTO auto_tag_rule_tags (rule_id, tag_name) VALUES (?, ?)", [id, tagName]);
    }
    const rule = readRules().find((candidate) => candidate.id === id);
    if (rule === undefined) throw new Error(`Autotag rule not found: ${String(id)}`);
    return rule;
  }

  return {
    getAutoTagRules() {
      return Promise.resolve(readRules());
    },

    async createAutoTagRule(input) {
      const { pattern, tagNames } = normalizeRuleInput(input);
      const timestamp = now();
      return Promise.resolve(db.transaction(() => {
        const row = db.query(
          "INSERT INTO auto_tag_rules (pattern, created_at, updated_at) VALUES (?, ?, ?) RETURNING id",
          [pattern, timestamp, timestamp],
        )[0];
        if (row === undefined) throw new Error("Unable to create autotag rule");
        return saveTags(rowNumber(row, "id"), tagNames);
      }));
    },

    async updateAutoTagRule(input) {
      const { pattern, tagNames } = normalizeRuleInput(input);
      return Promise.resolve(db.transaction(() => {
        const updated = db.query(
          "UPDATE auto_tag_rules SET pattern = ?, updated_at = ? WHERE id = ? RETURNING id",
          [pattern, now(), input.id],
        );
        if (updated.length === 0) throw new Error(`Autotag rule not found: ${String(input.id)}`);
        return saveTags(input.id, tagNames);
      }));
    },

    deleteAutoTagRule(id) {
      db.run("DELETE FROM auto_tag_rules WHERE id = ?", [id]);
      return Promise.resolve();
    },

    runAutoTagRules(): Promise<AutoTagRunResult> {
      const rules = readRules().map((rule) => ({
        tagNames: rule.tagNames,
        regex: new RegExp(rule.pattern, "i"),
      }));
      if (rules.length === 0) {
        return Promise.resolve({ matchedNoteCount: 0, archivedNoteCount: 0, appliedTagCount: 0 });
      }

      return Promise.resolve(db.transaction(() => {
        const noteRows = db.query(
          "SELECT id, body FROM notes WHERE archived = 0 AND trashed = 0 AND has_links = 1 ORDER BY updated_at DESC, rowid DESC",
        );
        let matchedNoteCount = 0;
        let appliedTagCount = 0;
        const tagIds = new Map<string, number>();

        for (const row of noteRows) {
          const noteId = rowString(row, "id");
          const urls = extractUrls(rowString(row, "body"));
          const matchedTagNames = new Set(rules
            .filter(({ regex }) => urls.some((url) => regex.test(url)))
            .flatMap(({ tagNames }) => tagNames));
          if (matchedTagNames.size === 0) continue;

          matchedNoteCount++;
          for (const tagName of matchedTagNames) {
            const tagId = tagIds.get(tagName) ?? ensureTag(tagName);
            tagIds.set(tagName, tagId);
            appliedTagCount += db.query(
              "INSERT INTO note_tags (note_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING tag_id",
              [noteId, tagId],
            ).length;
          }
        }

        return { matchedNoteCount, archivedNoteCount: 0, appliedTagCount };
      }));
    },
  };
}
