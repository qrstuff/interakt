import Interakt, { type Condition, type Context } from '../../src';
import { waitForExpect } from './helpers';

function createCondition(evaluate: jest.Mock<boolean, [Context]>): Condition {
  return {
    setUp: jest.fn(),
    evaluate,
    destroy: jest.fn()
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('Interakt lifecycle races', () => {
  it('cancels pending setup through destroy before waiting for lifecycle completion', async () => {
    const started = deferred<void>();
    const stopped = deferred<void>();
    const cleanupFinished = deferred<void>();
    let active = false;
    let lateResource = false;
    const condition = {
      setUp: jest
        .fn()
        .mockImplementationOnce(async () => {
          active = true;
          started.resolve();
          await stopped.promise;
          lateResource = true;
        })
        .mockImplementation(() => {
          expect(lateResource).toBe(false);
        }),
      evaluate: jest.fn(() => false),
      destroy: jest.fn(async () => {
        if (active) {
          active = false;
          stopped.resolve();
          await cleanupFinished.promise;
          return;
        }
        lateResource = false;
      })
    };
    const callback = jest.fn();
    const hatch = new Interakt({ userId: 'known', conditions: [condition], callback });
    try {
      const first = hatch.setUp();
      await started.promise;
      const cleanups = condition.destroy.mock.calls.length;
      hatch.destroy();
      expect(condition.destroy).toHaveBeenCalledTimes(cleanups + 1);
      const second = hatch.setUp();
      await first;
      expect(condition.setUp).toHaveBeenCalledTimes(1);
      cleanupFinished.resolve();
      await second;
      expect(condition.setUp).toHaveBeenCalledTimes(2);
      expect(condition.evaluate).toHaveBeenCalledTimes(1);
      expect(callback).not.toHaveBeenCalled();
    } finally {
      stopped.resolve();
      cleanupFinished.resolve();
      hatch.destroy();
    }
  });
  it('handles rejected setup cancellation and retries cleanup before restart', async () => {
    const started = deferred<void>();
    const stopped = deferred<void>();
    let active = false;
    const condition = {
      setUp: jest
        .fn()
        .mockImplementationOnce(async () => {
          active = true;
          started.resolve();
          await stopped.promise;
        })
        .mockResolvedValue(undefined),
      evaluate: () => false,
      destroy: jest.fn(async () => {
        if (!active) return;
        active = false;
        stopped.resolve();
        throw new Error('cancellation failed');
      })
    };
    const hatch = new Interakt({ userId: 'known', conditions: [condition], callback: jest.fn() });
    try {
      const first = hatch.setUp();
      await started.promise;
      hatch.destroy();
      await first;
      for (let index = 0; index < 20; index++) await Promise.resolve();
      await hatch.setUp();
      expect(condition.setUp).toHaveBeenCalledTimes(2);
      expect(condition.destroy.mock.calls.length).toBeGreaterThanOrEqual(4);
    } finally {
      stopped.resolve();
      hatch.destroy();
    }
  });

  it('rechecks fingerprint consent when a delayed callback becomes due', async () => {
    jest.useFakeTimers();
    try {
      localStorage.setItem('userId', 'persisted');
      let consent = true;
      const callback = jest.fn();
      const hatch = new Interakt({
        fingerprintConsent: () => consent,
        delay: 100,
        conditions: [{ evaluate: () => true }],
        callback
      });
      await hatch.setUp();
      consent = false;
      await jest.advanceTimersByTimeAsync(100);
      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, userIdSource: 'none' })
      );
      hatch.destroy();
    } finally {
      jest.useRealTimers();
    }
  });
  it('lets destroy cancel a pending evaluation without deadlocking restart', async () => {
    let finish: ((matches: boolean) => void) | undefined;
    const started = deferred<void>();
    const condition = {
      evaluate: jest
        .fn()
        .mockImplementationOnce(() => {
          started.resolve();
          return new Promise<boolean>((resolve) => {
            finish = resolve;
          });
        })
        .mockReturnValue(false),
      destroy: () => {
        finish?.(false);
      }
    };
    const hatch = new Interakt({ userId: 'known', conditions: [condition], callback: jest.fn() });
    const first = hatch.setUp();
    await started.promise;
    hatch.destroy();
    await Promise.all([first, hatch.setUp()]);
    hatch.destroy();
    expect(condition.evaluate).toHaveBeenCalledTimes(2);
  });

  it('attempts every cleanup and recovers on the next setup after a teardown rejection', async () => {
    const cleanup = jest
      .fn()
      .mockRejectedValueOnce(new Error('cleanup failed'))
      .mockResolvedValue(undefined);
    const secondCleanup = jest.fn();
    const hatch = new Interakt({
      userId: 'known',
      conditions: [
        { evaluate: () => false, destroy: cleanup },
        { evaluate: () => false, destroy: secondCleanup }
      ],
      callback: jest.fn()
    });
    await expect(hatch.setUp()).rejects.toThrow('cleanup failed');
    expect(secondCleanup).toHaveBeenCalledTimes(1);
    await hatch.setUp();
    hatch.destroy();
  });
  it('drops fingerprint identity revoked during evaluation', async () => {
    localStorage.setItem('userId', 'persisted');
    let consent = true;
    const result = deferred<boolean>();
    const started = deferred<void>();
    const callback = jest.fn();
    const hatch = new Interakt({
      fingerprintConsent: () => consent,
      conditions: [
        {
          evaluate: () => {
            started.resolve();
            return result.promise;
          }
        }
      ],
      callback
    });
    const pending = hatch.setUp();
    await started.promise;
    consent = false;
    result.resolve(true);
    await pending;
    expect(callback).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null, userIdSource: 'none' })
    );
    expect(localStorage.getItem('userId')).toBeNull();
  });

  it('waits for old evaluation before teardown and restarting conditions', async () => {
    const result = deferred<boolean>();
    const started = deferred<void>();
    const events: string[] = [];
    const condition = {
      setUp: () => {
        events.push('setup');
      },
      destroy: () => {
        events.push('destroy');
      },
      evaluate: jest
        .fn()
        .mockImplementationOnce(async () => {
          started.resolve();
          await result.promise;
          events.push('evaluate');
          return false;
        })
        .mockReturnValue(false)
    };
    const hatch = new Interakt({ userId: 'known', conditions: [condition], callback: jest.fn() });
    const first = hatch.setUp();
    await started.promise;
    hatch.destroy();
    const second = hatch.setUp();
    expect(events).toEqual(['destroy', 'setup']);
    result.resolve(false);
    await Promise.all([first, second]);
    expect(events.slice(0, 6)).toEqual([
      'destroy',
      'setup',
      'evaluate',
      'destroy',
      'destroy',
      'setup'
    ]);
    hatch.destroy();
  });
  it('cleans up a cancelled async setup before setting up again', async () => {
    const ready = deferred<void>();
    const started = deferred<void>();
    const events: string[] = [];
    const condition = {
      setUp: jest.fn(async () => {
        started.resolve();
        await ready.promise;
        events.push('setup');
      }),
      destroy: jest.fn(async () => {
        events.push('destroy');
      }),
      evaluate: jest.fn(() => false)
    };
    const callback = jest.fn();
    const hatch = new Interakt({ userId: 'known', conditions: [condition], callback });
    const first = hatch.setUp();
    await started.promise;
    hatch.destroy();
    const second = hatch.setUp();
    ready.resolve();
    await Promise.all([first, second]);
    hatch.destroy();
    expect(events.slice(0, 6)).toEqual([
      'destroy',
      'destroy',
      'setup',
      'destroy',
      'destroy',
      'setup'
    ]);
    expect(condition.evaluate).toHaveBeenCalledTimes(1);
    expect(callback).not.toHaveBeenCalled();
  });

  it('does not trigger after destruction during evaluation', async () => {
    const result = deferred<boolean>();
    const started = deferred<void>();
    const callback = jest.fn();
    const hatch = new Interakt({
      userId: 'known',
      conditions: [
        {
          evaluate: () => {
            started.resolve();
            return result.promise;
          }
        }
      ],
      callback
    });
    const pending = hatch.setUp();
    await started.promise;
    hatch.destroy();
    result.resolve(true);
    await pending;
    expect(callback).not.toHaveBeenCalled();
  });
});

describe('Interakt', () => {
  it('calls the callback once when every condition is met', async () => {
    const condition = createCondition(jest.fn().mockReturnValue(true));
    const callback = jest.fn();
    const hatch = new Interakt({
      userId: 'user_123',
      conditions: [condition],
      interval: 10,
      callback
    });

    await hatch.setUp();

    await waitForExpect(() => {
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user_123' }));
    });

    await new Promise((resolve) => window.setTimeout(resolve, 25));
    expect(callback).toHaveBeenCalledTimes(1);
    expect(condition.destroy).toHaveBeenCalled();
  });

  it('waits until all conditions evaluate to true', async () => {
    const first = createCondition(jest.fn().mockReturnValue(true));
    const second = createCondition(jest.fn().mockReturnValueOnce(false).mockReturnValue(true));
    const callback = jest.fn();
    const hatch = new Interakt({
      userId: 'user_123',
      conditions: [first, second],
      interval: 10,
      callback
    });

    await hatch.setUp();

    await waitForExpect(() => expect(callback).toHaveBeenCalledTimes(1));
    expect(first.evaluate).toHaveBeenCalled();
    expect(second.evaluate).toHaveBeenCalled();
  });

  it('can be destroyed before conditions are met', async () => {
    const condition = createCondition(jest.fn().mockReturnValue(false));
    const callback = jest.fn();
    const hatch = new Interakt({
      userId: 'user_123',
      conditions: [condition],
      interval: 10,
      callback
    });

    await hatch.setUp();
    hatch.destroy();

    await new Promise((resolve) => window.setTimeout(resolve, 25));
    expect(callback).not.toHaveBeenCalled();
    expect(condition.destroy).toHaveBeenCalled();
  });

  it('supports host-owned callback side effects', async () => {
    const hostEffect = jest.fn();
    const hatch = new Interakt({
      userId: 'user_123',
      conditions: [
        {
          evaluate: () => true
        }
      ],
      callback: async (ctx) => {
        hostEffect(ctx.userId, ctx.history);
      }
    });

    await hatch.setUp();

    await waitForExpect(() =>
      expect(hostEffect).toHaveBeenCalledWith('user_123', expect.arrayContaining(['/']))
    );
  });

  it('delays callback execution until after all conditions are met', async () => {
    jest.useFakeTimers();

    try {
      const callback = jest.fn();
      const hatch = new Interakt({
        userId: 'user_123',
        conditions: [createCondition(jest.fn().mockReturnValue(true))],
        delay: 100,
        callback
      });

      await hatch.setUp();

      expect(callback).not.toHaveBeenCalled();

      jest.advanceTimersByTime(99);
      await Promise.resolve();
      expect(callback).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      await Promise.resolve();
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels a delayed callback when destroyed before the delay elapses', async () => {
    jest.useFakeTimers();

    try {
      const callback = jest.fn();
      const hatch = new Interakt({
        userId: 'user_123',
        conditions: [createCondition(jest.fn().mockReturnValue(true))],
        delay: 100,
        callback
      });

      await hatch.setUp();
      hatch.destroy();

      jest.advanceTimersByTime(100);
      await Promise.resolve();
      expect(callback).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
