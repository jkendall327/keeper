import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeeperDB } from '../../src/db/types.ts';
import { createReminderScheduler } from '../reminder-scheduler.ts';

describe('reminder scheduler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks immediately on startup, wakes at the next due instant, and broadcasts once', async () => {
    vi.useFakeTimers();
    let currentTime = 1_000;
    let surfaced = false;
    const surfaceDueReminders = vi.fn((now: number) => {
        if (!surfaced && now >= 1_500) {
          surfaced = true;
          return Promise.resolve(1);
        }
        return Promise.resolve(0);
      });
    const db = {
      surfaceDueReminders,
      getNextReminderDueAt: vi.fn(() => Promise.resolve(surfaced ? null : 1_500)),
    } as unknown as KeeperDB;
    const broadcast = vi.fn();
    const scheduler = createReminderScheduler({
      db,
      log: { warn: vi.fn() } as never,
      broadcast,
      now: () => currentTime,
    });

    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(surfaceDueReminders).toHaveBeenLastCalledWith(1_000);

    currentTime = 1_499;
    await vi.advanceTimersByTimeAsync(499);
    expect(broadcast).not.toHaveBeenCalled();

    currentTime = 1_500;
    await vi.advanceTimersByTimeAsync(1);
    expect(surfaceDueReminders).toHaveBeenLastCalledWith(1_500);
    expect(broadcast).toHaveBeenCalledOnce();
    expect(broadcast).toHaveBeenCalledWith('reminders-due');

    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reschedules promptly when a reminder changes', async () => {
    vi.useFakeTimers();
    const surfaceDueReminders = vi.fn(() => Promise.resolve(0));
    const db = {
      surfaceDueReminders,
      getNextReminderDueAt: vi.fn(() => Promise.resolve(null)),
    } as unknown as KeeperDB;
    const scheduler = createReminderScheduler({
      db,
      log: { warn: vi.fn() } as never,
      broadcast: vi.fn(),
      now: () => 1_000,
    });

    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(surfaceDueReminders).toHaveBeenCalledTimes(1);

    scheduler.scheduleChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(surfaceDueReminders).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it.each(['stop', 'scheduleChanged'] as const)('leaves no extra timer when %s arrives during a check', async (method) => {
    vi.useFakeTimers();
    let finish: ((due: number | null) => void) | undefined;
    const db = {
      surfaceDueReminders: vi.fn(() => Promise.resolve(0)),
      getNextReminderDueAt: vi.fn(() => new Promise<number | null>((resolve) => { finish = resolve; })),
    } as unknown as KeeperDB;
    const scheduler = createReminderScheduler({ db, log: { warn: vi.fn() } as never, broadcast: vi.fn(), now: () => 1_000 });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    scheduler[method]();
    finish?.(null);
    await vi.advanceTimersByTimeAsync(0);
    finish?.(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(method === 'stop' ? 0 : 1);
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps checking after a database error', async () => {
    vi.useFakeTimers();
    const surfaceDueReminders = vi.fn(() => Promise.resolve(0)).mockRejectedValueOnce(new Error('locked'));
    const db = { surfaceDueReminders, getNextReminderDueAt: () => Promise.resolve(null) } as unknown as KeeperDB;
    const scheduler = createReminderScheduler({ db, log: { warn: vi.fn() } as never, broadcast: vi.fn() });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(surfaceDueReminders).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });
});
