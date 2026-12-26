import type { KeeperDB, LinkMetadata } from "../types.ts";
import type { KeeperDBContext } from "./context.ts";
import { rowNullableString, rowNumber, rowString, rowToLinkMetadata } from "./rows.ts";
import { formatSqliteTimestamp } from "../timestamps.ts";

const RETRY_DELAYS_SECONDS = [60, 5 * 60, 30 * 60, 2 * 60 * 60, 24 * 60 * 60];

export function createLinkMetadataMethods(ctx: KeeperDBContext): Pick<
  KeeperDB,
  | "getLinkMetadata"
  | "upsertLinkMetadata"
  | "enqueueLinkMetadataJobsForUrls"
  | "enqueueMissingLinkMetadataJobs"
  | "claimNextLinkMetadataJob"
  | "completeLinkMetadataJob"
  | "failLinkMetadataJob"
> {
  const { db, now } = ctx;

  function getLinkMetadataSync(url: string): LinkMetadata | null {
    return db.query("SELECT * FROM link_metadata WHERE url = ?", [url]).map(rowToLinkMetadata)[0] ?? null;
  }

  function normalizeMetadataInput(
    input: Partial<LinkMetadata> & Pick<LinkMetadata, "url" | "status">,
  ) {
    const timestamp = now();
    return {
      url: input.url,
      image_url: input.image_url ?? null,
      image_alt: input.image_alt ?? null,
      image_width: input.image_width ?? null,
      image_height: input.image_height ?? null,
      title: input.title ?? null,
      site_name: input.site_name ?? null,
      canonical_url: input.canonical_url ?? null,
      type: input.type ?? null,
      status: input.status,
      failure_reason: input.failure_reason ?? null,
      fetched_at: timestamp,
      updated_at: timestamp,
    };
  }

  function upsertSync(
    input: Partial<LinkMetadata> & Pick<LinkMetadata, "url" | "status">,
  ): LinkMetadata {
    const metadata = normalizeMetadataInput(input);
    db.run(
      `INSERT INTO link_metadata (
        url, image_url, image_alt, image_width, image_height, title, site_name,
        canonical_url, type, status, failure_reason, fetched_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET
         image_url = excluded.image_url,
         image_alt = excluded.image_alt,
         image_width = excluded.image_width,
         image_height = excluded.image_height,
         title = excluded.title,
         site_name = excluded.site_name,
         canonical_url = excluded.canonical_url,
         type = excluded.type,
         status = excluded.status,
         failure_reason = excluded.failure_reason,
         fetched_at = excluded.fetched_at,
         updated_at = excluded.updated_at`,
      [
        metadata.url,
        metadata.image_url,
        metadata.image_alt,
        metadata.image_width,
        metadata.image_height,
        metadata.title,
        metadata.site_name,
        metadata.canonical_url,
        metadata.type,
        metadata.status,
        metadata.failure_reason,
        metadata.fetched_at,
        metadata.updated_at,
      ],
    );
    const stored = getLinkMetadataSync(input.url);
    if (stored === null) throw new Error("Failed to store link metadata");
    return stored;
  }

  function enqueueUrls(urls: Iterable<string>): number {
    const timestamp = now();
    return db.transaction(() => {
      let inserted = 0;
      for (const url of urls) {
        inserted += db.query(
          `INSERT INTO link_metadata_jobs (url, next_run_at, created_at, updated_at)
           VALUES (?, ?, ?, ?) ON CONFLICT(url) DO NOTHING RETURNING url`,
          [url, timestamp, timestamp, timestamp],
        ).length;
      }
      return inserted;
    });
  }

  return {
    getLinkMetadata(url) {
      return Promise.resolve(getLinkMetadataSync(url));
    },

    upsertLinkMetadata(input) {
      return Promise.resolve(upsertSync(input));
    },

    enqueueLinkMetadataJobsForUrls(urls) {
      return Promise.resolve(enqueueUrls(new Set(urls.filter(url => getLinkMetadataSync(url)?.status !== "found"))));
    },

    enqueueMissingLinkMetadataJobs() {
      // Most pages without an image never gain one, so recheck them no more often
      // than the rest. Failed fetches already have a job with a longer delay.
      const rows = db.query(
        `SELECT DISTINCT nl.url
         FROM note_links nl
         LEFT JOIN link_metadata lm ON lm.url = nl.url
         WHERE lm.url IS NULL
            OR lm.status = 'error'
            OR lm.fetched_at <= datetime(?, '-7 days')`,
        [now()],
      );
      return Promise.resolve(enqueueUrls(rows.map(row => rowString(row, "url"))));
    },

    claimNextLinkMetadataJob(currentTime) {
      for (;;) {
        const row = db.query(
          `SELECT url, attempts, next_run_at, last_error,
             EXISTS (SELECT 1 FROM note_links nl WHERE nl.url = link_metadata_jobs.url) AS wanted
           FROM link_metadata_jobs
           WHERE next_run_at <= ?
           ORDER BY next_run_at, created_at
           LIMIT 1`,
          [currentTime],
        )[0];
        if (row === undefined) return Promise.resolve(null);
        const url = rowString(row, "url");
        if (rowNumber(row, "wanted") === 1) {
          return Promise.resolve({
            url,
            attempts: rowNumber(row, "attempts"),
            next_run_at: rowString(row, "next_run_at"),
            last_error: rowNullableString(row, "last_error"),
          });
        }
        // The link was edited out or its notes were deleted. Don't keep contacting the site.
        db.run("DELETE FROM link_metadata_jobs WHERE url = ?", [url]);
      }
    },

    completeLinkMetadataJob(input) {
      return Promise.resolve(db.transaction(() => {
        db.run("DELETE FROM link_metadata_jobs WHERE url = ?", [input.url]);
        return upsertSync(input);
      }));
    },

    failLinkMetadataJob(url, error) {
      db.transaction(() => {
        const row = db.query("SELECT attempts FROM link_metadata_jobs WHERE url = ?", [url])[0];
        const attempts = row === undefined ? 1 : rowNumber(row, "attempts") + 1;
        const delay = RETRY_DELAYS_SECONDS[attempts - 1] ?? RETRY_DELAYS_SECONDS.at(-1) ?? 60;
        const timestamp = now();
        const nextRun = formatSqliteTimestamp(
          new Date(Date.parse(`${timestamp.replace(" ", "T")}Z`) + delay * 1000),
        );
        db.run(
          `INSERT INTO link_metadata_jobs (url, attempts, next_run_at, last_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(url) DO UPDATE SET
             attempts = excluded.attempts,
             next_run_at = excluded.next_run_at,
             last_error = excluded.last_error,
             updated_at = excluded.updated_at`,
          [url, attempts, nextRun, error, timestamp, timestamp],
        );
        // An outage while refreshing must not discard a good preview.
        if (getLinkMetadataSync(url)?.status !== "found") {
          upsertSync({ url, status: "error", image_url: null, failure_reason: error });
        }
      });
      return Promise.resolve();
    },
  };
}
