import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

for (const format of ['umd', 'es'] as const) {
  for (const action of ['withdraw', 'destroy', 'grant'] as const) {
    test(`real FingerprintJS ${format} idle initialization: ${action}`, async ({ page }) => {
      await page.route('**/fingerprint-test', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Fingerprint test</title>'
        })
      );
      await page.goto('/fingerprint-test');
      if (format === 'umd') {
        await page.addScriptTag({ content: readFileSync('dist/interakt.umd.cjs', 'utf8') });
      } else {
        await page.addScriptTag({
          type: 'module',
          content: "import * as runtime from '/dist/interakt.es.js'; window.Interakt = runtime;"
        });
        await page.waitForFunction(() => 'Interakt' in window);
      }
      const result = await page.evaluate(async (action) => {
        const runtime = (window as unknown as { Interakt: typeof import('../../src') }).Interakt;
        let resume!: IdleRequestCallback;
        const idle = new Promise<void>((resolve) => {
          window.requestIdleCallback = (callback) => {
            resume = callback;
            resolve();
            return 1;
          };
        });
        let probes = 0;
        let iframes = 0;
        const createElement = Document.prototype.createElement;
        Document.prototype.createElement = function (
          this: Document,
          ...args: Parameters<Document['createElement']>
        ) {
          if (args[0] === 'iframe') iframes++;
          return Reflect.apply(createElement, this, args);
        } as typeof createElement;
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args) {
          probes++;
          return Reflect.apply(getContext, this, args);
        } as typeof getContext;
        let consent = true;
        const snapshot = new runtime.ContextSnapshot(
          undefined,
          () => consent,
          () => false
        );
        const pending = snapshot.build();
        await idle;
        const probesBeforeResume = probes;
        if (action === 'withdraw') consent = false;
        if (action === 'destroy') snapshot.destroy();
        resume({ didTimeout: false, timeRemaining: () => 50 });
        const context = await pending;
        // Allow upstream async initialization to run, not only the returned identity promise.
        await new Promise((resolve) => setTimeout(resolve, 150));
        return {
          userId: context.userId,
          stored: localStorage.getItem('userId'),
          probesBeforeResume,
          iframes,
          probes
        };
      }, action);
      expect(result.probesBeforeResume).toBe(0);
      if (action === 'grant') {
        expect(result.probes).toBeGreaterThan(0);
        expect(result.iframes).toBeGreaterThan(0);
        expect(result.userId).toMatch(/^[a-f0-9]{32}$/);
        expect(result.stored).toBe(result.userId);
      } else {
        expect(result).toEqual({
          userId: null,
          stored: null,
          probesBeforeResume: 0,
          iframes: 0,
          probes: 0
        });
      }
    });
  }
}
