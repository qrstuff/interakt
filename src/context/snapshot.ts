import type { Context, FingerprintConsent, UserIdSource } from './types';

const VISITOR_ID_KEY = 'userId';
const HISTORY_KEY = 'history';
const SITE_START_KEY = 'siteStartTime';

function storage(
  kind: 'localStorage' | 'sessionStorage',
  key: string,
  value?: string | null
): string | null {
  try {
    if (value === null) window[kind].removeItem(key);
    else if (value !== undefined) window[kind].setItem(key, value);
    else return window[kind].getItem(key);
  } catch {
    // Storage may be blocked even when consent is granted.
  }
  return null;
}

export class ContextSnapshot {
  private visitorId?: string;
  private readonly identities = new WeakMap<Context, number>();
  private identityPromise?: Promise<string | null>;
  private generation = 0;
  private storageGeneration = 0;
  private active = true;
  private readonly pageStartTime = new Date();
  private readonly currentPath = window.location.pathname;

  constructor(
    private readonly userId?: string,
    private readonly fingerprintConsent?: FingerprintConsent,
    private readonly storageConsent?: FingerprintConsent
  ) {}

  destroy(): void {
    this.active = false;
    this.generation++;
    this.visitorId = undefined;
    this.identityPromise = undefined;
  }

  private static async granted(check?: FingerprintConsent): Promise<boolean> {
    try {
      return (await check?.()) === true;
    } catch {
      return false;
    }
  }

  private async canFingerprint(generation: number): Promise<boolean> {
    const granted = await ContextSnapshot.granted(this.fingerprintConsent);
    if (!this.active || generation !== this.generation) return false;
    if (!granted) {
      this.generation++;
      this.visitorId = undefined;
      this.identityPromise = undefined;
      storage('localStorage', VISITOR_ID_KEY, null);
    }
    return granted;
  }

  private async canUseSessionStorage(): Promise<boolean> {
    const generation = this.storageGeneration;
    const granted = !this.storageConsent || (await ContextSnapshot.granted(this.storageConsent));
    if (!this.active || generation !== this.storageGeneration) return false;
    if (!granted) {
      this.storageGeneration++;
      storage('sessionStorage', HISTORY_KEY, null);
      storage('sessionStorage', SITE_START_KEY, null);
    }
    return granted;
  }

  private getHistory(persist: boolean): string[] {
    if (!persist) return [this.currentPath];
    let history: string[] = [];
    try {
      const parsed: unknown = JSON.parse(storage('sessionStorage', HISTORY_KEY) ?? '[]');
      if (Array.isArray(parsed) && parsed.every((path) => typeof path === 'string'))
        history = parsed;
    } catch {
      // Ignore malformed history from an earlier session.
    }
    if (history[history.length - 1] !== this.currentPath) {
      history.push(this.currentPath);
      storage('sessionStorage', HISTORY_KEY, JSON.stringify(history));
    }
    return history;
  }

  private getSiteStartTime(persist: boolean): Date {
    if (!persist) return this.pageStartTime;
    const stored = storage('sessionStorage', SITE_START_KEY);
    const date = stored ? new Date(stored) : this.pageStartTime;
    if (stored && Number.isFinite(date.getTime())) return date;
    storage('sessionStorage', SITE_START_KEY, this.pageStartTime.toISOString());
    return this.pageStartTime;
  }

  private async collectVisitorId(generation: number): Promise<string | null> {
    const { collectFingerprint } = await import('./fingerprint');
    const visitorId = await collectFingerprint(
      () => this.canFingerprint(generation),
      () => this.active && generation === this.generation
    );
    if (
      !visitorId ||
      !(await this.canFingerprint(generation)) ||
      !this.active ||
      generation !== this.generation
    )
      return null;
    storage('localStorage', VISITOR_ID_KEY, visitorId);
    this.visitorId = visitorId;
    return visitorId;
  }

  private async getVisitorId(): Promise<string | null> {
    const generation = this.generation;
    if (!(await this.canFingerprint(generation)) || !this.active || generation !== this.generation)
      return null;
    if (this.visitorId) return this.visitorId;
    const stored = storage('localStorage', VISITOR_ID_KEY);
    if (stored) return (this.visitorId = stored);
    if (!this.identityPromise) {
      const pending = this.collectVisitorId(generation);
      this.identityPromise = pending;
      void pending
        .finally(() => {
          if (this.identityPromise === pending) this.identityPromise = undefined;
        })
        .catch(() => undefined);
    }
    return this.identityPromise;
  }

  private async getIdentity(): Promise<{ userId: string | null; userIdSource: UserIdSource }> {
    if (this.userId) return { userId: this.userId, userIdSource: 'explicit' };
    const visitorId = await this.getVisitorId();
    return { userId: visitorId, userIdSource: visitorId ? 'fingerprint' : 'none' };
  }

  async validateIdentity(context: Context): Promise<void> {
    if (context.userIdSource !== 'fingerprint') return;
    const generation = this.identities.get(context);
    const granted = generation !== undefined && (await this.canFingerprint(generation));
    if (!granted || !this.active || generation !== this.generation) {
      context.userId = null;
      context.userIdSource = 'none';
    }
  }

  async build(): Promise<Context> {
    await this.canUseSessionStorage();
    const generation = this.generation;
    const identity = await this.getIdentity();
    if (identity.userIdSource === 'fingerprint' && !(await this.canFingerprint(generation))) {
      identity.userId = null;
      identity.userIdSource = 'none';
    }
    const storageGeneration = this.storageGeneration;
    const persist = await this.canUseSessionStorage();
    const canPersist = persist && this.active && storageGeneration === this.storageGeneration;
    if (
      identity.userIdSource === 'fingerprint' &&
      (!this.active || generation !== this.generation)
    ) {
      identity.userId = null;
      identity.userIdSource = 'none';
    }
    const siteStart = this.getSiteStartTime(canPersist);
    const now = new Date();
    const scrollableHeight = Math.max(
      1,
      document.documentElement.scrollHeight - window.innerHeight
    );
    const scrollY = window.scrollY || window.pageYOffset;
    const context: Context = {
      ...identity,
      duration: {
        site: now.getTime() - siteStart.getTime(),
        page: now.getTime() - this.pageStartTime.getTime()
      },
      ts: { site: siteStart, page: this.pageStartTime },
      history: this.getHistory(canPersist),
      scroll: { px: scrollY, percent: (scrollY / scrollableHeight) * 100 },
      referrer: document.referrer || null
    };
    this.identities.set(context, generation);
    return context;
  }
}
