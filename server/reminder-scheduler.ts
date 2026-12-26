import type { FastifyBaseLogger } from "fastify";
import type { KeeperDB } from "../src/db/types.ts";
import type { BroadcastFn } from "./events.ts";

// Timers don't advance while the computer sleeps, and the clock can change.
const MAX_RECHECK_DELAY_MS = 60_000;

export function createReminderScheduler(params: {
  db: KeeperDB;
  log: FastifyBaseLogger;
  broadcast: BroadcastFn;
  now?: () => number;
}) {
  const { db, log, broadcast } = params;
  const now = params.now ?? Date.now;
  let stopped = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule(delay: number): void {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => { void check(timer); }, delay);
  }

  async function check(current: typeof timer): Promise<void> {
    let delay = MAX_RECHECK_DELAY_MS;
    try {
      const surfacedCount = await db.surfaceDueReminders(now());
      if (surfacedCount > 0) broadcast("reminders-due");
      const nextDueAt = await db.getNextReminderDueAt();
      if (nextDueAt !== null) delay = Math.min(delay, Math.max(0, nextDueAt - now()));
    } catch (error) {
      log.warn({ error }, "Failed to check due reminders");
    }
    // A change during this check has already scheduled the next one.
    if (timer === current) schedule(delay);
  }

  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      schedule(0);
    },

    scheduleChanged(): void {
      schedule(0);
    },

    stop(): void {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
