import type { KeeperDB, SearchOptions, SearchResult } from "../types.ts";
import { hasFilters } from "../../search-filters.ts";
import { duplicateJoin, duplicateOrder } from "./smart-views.ts";
import type { KeeperDBContext } from "./context.ts";
import { rowNumber, rowToNote } from "./rows.ts";

// Quote every word so FTS5 operators are searched for literally. The word being
// typed matches as a prefix. FTS5 ends its query at a NUL.
function prepareFts5Query(input: string): string {
  const words = input.replaceAll("\0", " ").split(/\s+/).filter(word => word !== "");
  if (words.length === 0) return "";
  return words.map(word => `"${word.replaceAll('"', '""')}"`).join(" ") + "*";
}

export function createSearchMethods(ctx: KeeperDBContext): Pick<KeeperDB, "search"> {
  const { db, withTagsBatch } = ctx;

  return {
    search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
      const fts = prepareFts5Query(query);
      if (fts === "" && !hasFilters(options)) return Promise.resolve([]);

      const conditions = ["n.trashed = ?"];
      const trashed = options.scope === "trash" || options.trashed === true ? 1 : 0;
      // Duplicate groups are computed before narrowing by tag, text or archive
      // status. Trashed notes form a separate collection.
      const duplicates = options.duplicates === true;
      const params: (string | number)[] = duplicates ? [trashed, trashed] : [trashed];
      if (fts !== "") {
        conditions.push("notes_fts MATCH ?");
        params.push(fts);
      }
      if (options.scope === "inbox") conditions.push("n.archived = 0");
      if (options.scope === "archive") conditions.push("n.archived = 1");
      if (options.links === true) conditions.push("n.has_links = 1");
      if (options.count === "none") conditions.push("NOT EXISTS (SELECT 1 FROM note_tags WHERE note_id = n.id)");
      if (options.count === "multiple") conditions.push("EXISTS (SELECT 1 FROM note_tags WHERE note_id = n.id LIMIT 1 OFFSET 1)");

      const tags = [...new Set(options.tags)];
      if (tags.length > 0) {
        // One row per (note, tag). Counting matching rows implements intersection
        // without a separate join for each selected tag.
        const requireAll = options.match !== "any" && tags.length > 1;
        conditions.push(`n.id IN (SELECT note_id FROM note_tags
          WHERE tag_id IN (${tags.map(() => "?").join(",")})
          ${requireAll ? "GROUP BY note_id HAVING COUNT(*) = ?" : ""})`);
        params.push(...tags);
        if (requireAll) params.push(tags.length);
      }

      const order = fts === "" ? "n.archived, n.pinned DESC, n.updated_at DESC, n.rowid DESC" : "n.archived, rank";
      const rows = db.query(
        `SELECT n.*, ${fts === "" ? "0 AS rank" : "rank"} FROM notes n
         ${fts === "" ? "" : "JOIN notes_fts ON notes_fts.rowid = n.rowid"}
         ${duplicates ? duplicateJoin : ""}
         WHERE ${conditions.join(" AND ")}
         ORDER BY ${duplicates ? duplicateOrder : order}`,
        params,
      );
      const notesWithTags = withTagsBatch(rows.map(rowToNote));
      return Promise.resolve(notesWithTags.map((n, i) => {
        const row = rows[i];
        return {
          ...n,
          rank: row === undefined ? 0 : rowNumber(row, "rank"),
        };
      }));
    },
  };
}
