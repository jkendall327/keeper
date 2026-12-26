import type { SqlRow } from "../sqlite-db.ts";
import { toNoteId, type LinkMetadata, type LinkMetadataStatus, type Note, type Tag } from "../types.ts";

// SQLite columns are loosely typed. Check each value once, where it is read.

const LINK_METADATA_STATUSES: readonly LinkMetadataStatus[] = ["found", "missing", "error"];

function rowValue(row: SqlRow, key: string) {
  if (!(key in row)) throw new Error(`Expected row to include ${key}`);
  return row[key];
}

export function rowString(row: SqlRow, key: string): string {
  const value = rowValue(row, key);
  if (typeof value !== "string") throw new Error(`Expected ${key} to be a string`);
  return value;
}

export function rowNumber(row: SqlRow, key: string): number {
  const value = rowValue(row, key);
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Expected ${key} to be a number`);
  return value;
}

export function rowNullableString(row: SqlRow, key: string): string | null {
  return rowValue(row, key) === null ? null : rowString(row, key);
}

export function rowNullableNumber(row: SqlRow, key: string): number | null {
  return rowValue(row, key) === null ? null : rowNumber(row, key);
}

export function rowSqliteBool(row: SqlRow, key: string): boolean {
  const value = rowNumber(row, key);
  if (value !== 0 && value !== 1) throw new Error(`Expected ${key} to be a SQLite boolean`);
  return value === 1;
}

export function rowToNote(row: SqlRow): Note {
  return {
    id: toNoteId(rowString(row, "id")),
    revision: rowNumber(row, "revision"),
    title: rowString(row, "title"),
    body: rowString(row, "body"),
    has_links: rowSqliteBool(row, "has_links"),
    pinned: rowSqliteBool(row, "pinned"),
    archived: rowSqliteBool(row, "archived"),
    todoCompleted: rowValue(row, "archived_before_completion") !== null,
    trashed: rowSqliteBool(row, "trashed"),
    created_at: rowString(row, "created_at"),
    updated_at: rowString(row, "updated_at"),
  };
}

export function rowToTag(row: SqlRow): Tag {
  return {
    id: rowNumber(row, "id"),
    name: rowString(row, "name"),
    icon: rowNullableString(row, "icon"),
  };
}

export function rowToLinkMetadata(row: SqlRow): LinkMetadata {
  const status = LINK_METADATA_STATUSES.find(option => option === row["status"]);
  if (status === undefined) throw new Error(`Expected status to be one of ${LINK_METADATA_STATUSES.join(", ")}`);
  return {
    url: rowString(row, "url"),
    image_url: rowNullableString(row, "image_url"),
    image_alt: rowNullableString(row, "image_alt"),
    image_width: rowNullableNumber(row, "image_width"),
    image_height: rowNullableNumber(row, "image_height"),
    title: rowNullableString(row, "title"),
    site_name: rowNullableString(row, "site_name"),
    canonical_url: rowNullableString(row, "canonical_url"),
    type: rowNullableString(row, "type"),
    status,
    failure_reason: rowNullableString(row, "failure_reason"),
    fetched_at: rowString(row, "fetched_at"),
    updated_at: rowString(row, "updated_at"),
  };
}
