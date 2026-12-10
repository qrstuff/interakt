import type { Options } from './types';
import { ContextSnapshot } from './context';

export class Interakt {
  private readonly conditions: Options['conditions'];
  private readonly userId?: Options['userId'];
  private readonly fingerprintConsent?: Options['fingerprintConsent'];
  private readonly storageConsent?: Options['storageConsent'];
  private readonly interval: number;
  private readonly delay?: Options['delay'];
  private readonly callback: Options['callback'];
  private context?: ContextSnapshot;
  private timer1?: ReturnType<typeof setInterval>;
  private timer2?: ReturnType<typeof setTimeout>;
  private checkingRun?: number;
  private evaluation?: Promise<boolean>;
  private settingUp?: {
    condition: Options['conditions'][number];
    cancellation?: Promise<PromiseSettledResult<void>[]>;
  };
  private runId = 0;
  private lifecycle: Promise<void> = Promise.resolve();
  private hasTriggered = false;

  constructor(options: Options) {
    this.conditions = options.conditions;
    this.userId = options.userId;
    this.fingerprintConsent = options.fingerprintConsent;
    this.storageConsent = options.storageConsent;
    this.interval = options.interval ?? 250;
    this.delay = options.delay;
    this.callback = options.callback;
  }

  async setUp(): Promise<void> {
    this.destroy();
    this.context = new ContextSnapshot(this.userId, this.fingerprintConsent, this.storageConsent);
    const runId = this.runId;
    this.hasTriggered = false;

    const setup = this.lifecycle.then(async () => {
      for (const condition of this.conditions) {
        if (runId !== this.runId) return;
        const pending = { condition };
        this.settingUp = pending;
        try {
          await condition.setUp?.();
        } finally {
          if (this.settingUp === pending) this.settingUp = undefined;
        }
      }
    });
    this.lifecycle = setup.catch(() => undefined);
    await setup;
    if (runId !== this.runId) return;

    await this.check();
    if (runId === this.runId && !this.hasTriggered) {
      this.timer1 = setInterval(() => void this.check().catch(() => undefined), this.interval);
    }
  }

  destroy(): void {
    this.runId += 1;
    this.context?.destroy();
    this.context = undefined;
    this.stopWatching();
  }

  private stopWatching(): void {
    if (this.timer1) {
      clearInterval(this.timer1);
      this.timer1 = undefined;
    }

    if (this.timer2) {
      clearTimeout(this.timer2);
      this.timer2 = undefined;
    }

    const pending = this.settingUp;
    if (pending && !pending.cancellation) {
      // Cancellation must not wait for the setup operation it needs to settle.
      pending.cancellation = Promise.allSettled([(async () => pending.condition.destroy?.())()]);
    }
    const cancellation = pending?.cancellation;
    const evaluation = this.evaluation;
    this.lifecycle = this.lifecycle
      .catch(() => undefined)
      .then(async () => {
        const cancelled = await cancellation;
        // Setup may create resources while cancellation is settling.
        const cleanup = await Promise.allSettled(
          this.conditions.map(async (condition) => condition.destroy?.())
        );
        await evaluation?.catch(() => undefined);
        const failure = [...(cancelled ?? []), ...cleanup].find(
          (result) => result.status === 'rejected'
        );
        if (failure?.status === 'rejected') throw failure.reason;
      });
    // Preserve rejected teardown for the next setup without an unhandled rejection.
    void this.lifecycle.catch(() => undefined);
  }

  private async check(): Promise<void> {
    if (!this.context || this.checkingRun === this.runId || this.hasTriggered) {
      return;
    }

    const runId = this.runId;
    const context = this.context;
    this.checkingRun = runId;

    try {
      const ctx = await context.build();
      if (runId !== this.runId) return;
      for (const condition of this.conditions) {
        const evaluation = Promise.resolve().then(() =>
          runId === this.runId ? condition.evaluate(ctx) : false
        );
        this.evaluation = evaluation;
        let matches: boolean;
        try {
          matches = await evaluation;
        } finally {
          if (this.evaluation === evaluation) this.evaluation = undefined;
        }
        if (runId !== this.runId || !matches) {
          return;
        }
      }

      this.hasTriggered = true;
      this.stopWatching();
      await this.lifecycle;
      if (runId !== this.runId) return;

      if (this.delay && this.delay > 0) {
        this.timer2 = setTimeout(() => {
          this.timer2 = undefined;
          void (async () => {
            await context.validateIdentity(ctx);
            if (runId === this.runId) await this.callback(ctx);
          })().catch(() => undefined);
        }, this.delay);
        return;
      }

      await context.validateIdentity(ctx);
      if (runId === this.runId) await this.callback(ctx);
    } finally {
      if (this.checkingRun === runId) this.checkingRun = undefined;
    }
  }
}
