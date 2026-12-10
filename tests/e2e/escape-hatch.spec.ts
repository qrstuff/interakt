import { expect, test } from '@playwright/test';

test('consentless context never loads FingerprintJS and teardown cancels pending evaluation', async ({
  page
}) => {
  const fingerprintRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('@fingerprintjs') || request.url().includes('openfpcdn'))
      fingerprintRequests.push(request.url());
  });
  await page.goto('/tests/e2e/site/');
  const observed = await page.evaluate(async () => {
    // Vite resolves this URL in the browser, not in the Playwright runner.
    const entry = '/src/index.ts';
    const { Interakt, ContextSnapshot } = await import(entry);
    localStorage.clear();
    sessionStorage.clear();
    const snapshot = new ContextSnapshot(
      undefined,
      () => false,
      () => false
    );
    const context = await snapshot.build();
    let finish!: (matches: boolean) => void;
    let started!: () => void;
    const evaluating = new Promise<void>((resolve) => {
      started = resolve;
    });
    const matches = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    let called = false;
    const hatch = new Interakt({
      fingerprintConsent: () => false,
      storageConsent: () => false,
      conditions: [
        {
          evaluate: () => {
            started();
            return matches;
          }
        }
      ],
      callback: () => {
        called = true;
      }
    });
    const pending = hatch.setUp();
    await evaluating;
    hatch.destroy();
    finish(true);
    await pending;
    return {
      id: context.userId,
      called,
      local: localStorage.getItem('userId'),
      history: sessionStorage.getItem('history')
    };
  });
  expect(observed).toEqual({ id: null, called: false, local: null, history: null });
  expect(fingerprintRequests).toEqual([]);
});

test('shows the timed Bootstrap modal after enough time on page', async ({ page }) => {
  await page.goto('/tests/e2e/site/');

  await expect(page.locator('#timeModal')).toHaveClass(/show/, { timeout: 6500 });
  await expect(page.getByRole('heading', { name: 'Need help now?' })).toBeVisible();
});

test('dismisses a Bootstrap modal from its close button', async ({ page }) => {
  await page.goto('/tests/e2e/site/');

  await expect(page.locator('#timeModal')).toHaveClass(/show/, { timeout: 6500 });
  await page.locator('#timeModal .btn-close').click();

  await expect(page.locator('#timeModal')).not.toHaveClass(/show/);
});

test('shows the pricing Bootstrap modal after the pricing table has been seen and passed', async ({
  page
}) => {
  await page.goto('/tests/e2e/site/');

  await page.locator('#pricing').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

  await expect(page.locator('#pricingModal')).toHaveClass(/show/, { timeout: 2000 });
  await expect(page.getByRole('heading', { name: 'Want a better offer?' })).toBeVisible();
});

test('shows the custom plan Bootstrap modal after hovering the custom plan card', async ({
  page
}) => {
  await page.goto('/tests/e2e/site/');

  await page.locator('#custom-plan').hover();

  await expect(page.locator('#customPlanModal')).toHaveClass(/show/, { timeout: 7000 });
  await expect(page.getByRole('heading', { name: 'Need a custom plan?' })).toBeVisible();
});

test('shows the exit Bootstrap modal when exit intent is detected', async ({ page }) => {
  await page.goto('/tests/e2e/site/');

  await page.evaluate(() => {
    document.dispatchEvent(
      new MouseEvent('mouseleave', {
        clientY: 4,
        bubbles: true
      })
    );
  });

  await expect(page.locator('#exitModal')).toHaveClass(/show/);
  await expect(page.getByRole('heading', { name: 'Wait, we have an offer.' })).toBeVisible();
});
