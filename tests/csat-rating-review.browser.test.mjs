import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

test('positive feedback requires review while low feedback requires a resolution note', { timeout: 90_000 }, async () => {
  const env = await readFile(new URL('../.env.local', import.meta.url), 'utf8');
  const baseUrl = process.env.TEST_BASE_URL ?? 'http://localhost:3000';
  const authOrigin = new URL(env.match(/^NEXT_PUBLIC_SUPABASE_URL=(.+)$/m)[1].trim()).origin;
  const apiOrigin = new URL(env.match(/^NEXT_PUBLIC_API_URL=(.+)$/m)?.[1]?.trim() ?? 'http://localhost:3001').origin;
  const branchId = '11111111-1111-4111-8111-111111111111';
  const user = {
    id: '55555555-5555-4555-8555-555555555555', email: 'ratings@example.invalid',
    app_metadata: { role: 'branch-manager', status: 'Active', display_name: 'Ratings Test', branch_ids: [branchId], branches: ['Test Branch'] },
    user_metadata: {}, aud: 'authenticated', created_at: new Date().toISOString(),
  };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, exp, role: 'authenticated' })}.synthetic`, refresh_token: 'synthetic', expires_at: exp, expires_in: 3600, token_type: 'bearer', user };
  const ratings = [
    { id: 'positive', stars: 4, resolution_status: 'New', customer_name: 'Positive Customer', comment: 'Good service, but please improve arrival updates.' },
    { id: 'low', stars: 3, resolution_status: 'Open', customer_name: 'Low Customer', comment: 'Delivery was late.' },
  ].map(row => ({ ...row, branch_id: branchId, submitted_at: new Date().toISOString(), resolution_note: null,
    customer_resolution_message: null, resolution_email_status: null, resolved_at: null, reviewed_at: null, service_request: null }));
  const writes = [];
  let failReview = true;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), {
      key: `sb-${new URL(authOrigin).hostname.split('.')[0]}-auth-token`, session,
    });
    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === new URL(baseUrl).origin) return route.continue();
      if (url.origin === authOrigin) {
        if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
        if (url.pathname === '/auth/v1/token') return route.fulfill({ json: session });
        return route.abort();
      }
      if (url.origin !== apiOrigin) return route.abort();
      if (url.pathname === '/api/users/me') return route.fulfill({ json: { user: { ...user.app_metadata, id: user.id, email: user.email } } });
      if (url.pathname === '/api/branches/assigned') return route.fulfill({ json: { branches: [{ id: branchId, name: 'Test Branch' }] } });
      if (url.pathname === '/api/csat/ratings/positive/review') {
        writes.push(url.pathname);
        if (failReview) return route.fulfill({ status: 503, json: { message: 'Review temporarily unavailable' } });
        Object.assign(ratings[0], { resolution_status: 'Reviewed', reviewed_at: new Date().toISOString() });
        return route.fulfill({ json: { rating: ratings[0] } });
      }
      if (url.pathname === '/api/csat/ratings/low/resolve') {
        writes.push(url.pathname);
        assert.deepEqual(req.postDataJSON(), { note: 'Contacted the customer about the delay.', emailCustomer: false });
        Object.assign(ratings[1], { resolution_status: 'Resolved', resolution_note: req.postDataJSON().note, resolved_at: new Date().toISOString() });
        return route.fulfill({ json: { rating: ratings[1] } });
      }
      assert.equal(req.method(), 'GET', 'No other writes are allowed');
      if (url.pathname.endsWith('/resolution-email')) return route.fulfill({ json: { recipient: null, subject: 'Feedback', unavailableReason: 'Feedback email is not configured.' } });
      if (url.pathname === '/api/csat/ratings') {
        const status = url.searchParams.get('resolution');
        const maxStars = Number(url.searchParams.get('maxStars') ?? 5);
        return route.fulfill({ json: { ratings: ratings.filter(row => (status === 'all' || row.resolution_status === status) && row.stars <= maxStars) } });
      }
      if (url.pathname === '/api/csat/summary') return route.fulfill({ json: { summary: { open_ratings_count: 1, low_csat_open_count: 1, resolved_count: 0, total_ratings: 2, average_stars: 3.5 } } });
      return route.fulfill({ json: { notifications: [], unreadCount: 0, incidents: [], summary: {} } });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${baseUrl}/branch-manager/csat`);
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await page.getByText('Positive Customer', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Resolve', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    await page.getByText('Review temporarily unavailable', { exact: true }).waitFor();
    assert.equal(ratings[0].resolution_status, 'New', 'failed review stays New');
    failReview = false;
    await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    await page.getByRole('button', { name: 'Reviewed', exact: true }).click();
    await page.getByText('Positive Customer', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Mark reviewed', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    assert.equal(await dialog.getByRole('button', { name: 'Preview resolution', exact: true }).isDisabled(), true);
    await dialog.getByPlaceholder('What did you find and what action did you take?').fill('Contacted the customer about the delay.');
    await dialog.getByRole('button', { name: 'Preview resolution', exact: true }).click();
    await dialog.getByRole('button', { name: 'Log & Mark Addressed', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Resolved', exact: true }).click();
    await page.getByText('Low Customer', { exact: true }).waitFor();
    assert.deepEqual(writes, ['/api/csat/ratings/positive/review', '/api/csat/ratings/positive/review', '/api/csat/ratings/low/resolve']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
