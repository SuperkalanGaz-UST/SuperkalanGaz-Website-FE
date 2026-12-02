import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

// Exercise the real picker with synthetic data; never offer a real delivery.
test('rider selection updates its custom label without a text/portal conflict', { timeout: 90_000 }, async () => {
  const env = await readFile(new URL('../.env.local', import.meta.url), 'utf8');
  const baseUrl = process.env.TEST_BASE_URL ?? 'http://localhost:3000';
  const authOrigin = new URL(env.match(/^NEXT_PUBLIC_SUPABASE_URL=(.+)$/m)[1].trim()).origin;
  const apiOrigin = new URL(env.match(/^NEXT_PUBLIC_API_URL=(.+)$/m)?.[1]?.trim() ?? 'http://localhost:3001').origin;
  const branchId = '11111111-1111-4111-8111-111111111111';
  const user = {
    id: '55555555-5555-4555-8555-555555555555', email: 'select@example.invalid',
    app_metadata: { role: 'branch-manager', status: 'Active', display_name: 'Select Test', branch_ids: [branchId], branches: ['Test Branch'] },
    user_metadata: {}, aud: 'authenticated', created_at: new Date().toISOString(),
  };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, exp, role: 'authenticated' })}.synthetic`, refresh_token: 'synthetic', expires_at: exp, expires_in: 3600, token_type: 'bearer', user };
  const request = {
    id: '00000000-0000-4000-8000-000000000001', sr_code: 'SR-0001', branch_id: branchId,
    customer_id: null, customer_code: null, order_source: 'Mobile App', status: 'Pending',
    customer_name: 'Select Customer', customer_contact: '+639171234567', delivery_address: 'Test address',
    cylinder_size: '11kg', quantity: 1, unit_price: 679, total_amount: 679, special_instructions: null,
    rider_id: null, requested_at: new Date().toISOString(), dispatched_at: null, in_transit_at: null,
    delivered_at: null, delay_reason: null, sla_breached: false, created_at: new Date().toISOString(),
  };
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), {
      key: `sb-${new URL(authOrigin).hostname.split('.')[0]}-auth-token`, session,
    });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(baseUrl).origin) return route.continue();
      if (url.origin === authOrigin) {
        if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
        if (url.pathname === '/auth/v1/token') return route.fulfill({ json: session });
        return route.abort();
      }
      if (url.origin !== apiOrigin) return route.abort();
      assert.equal(route.request().method(), 'GET', 'selecting a rider must not submit an offer');
      if (url.pathname === '/api/users/me') return route.fulfill({ json: { user: { ...user.app_metadata, id: user.id, email: user.email } } });
      if (url.pathname === '/api/branches/assigned') return route.fulfill({ json: { branches: [{ id: branchId, name: 'Test Branch', geofence: null }] } });
      if (url.pathname === '/api/service-requests') return route.fulfill({ json: { serviceRequests: [request] } });
      if (url.pathname === '/api/riders') return route.fulfill({ json: { riders: [
        { id: 'rider-a', name: 'Rider Alpha', status: 'Available', operational_location: null },
        { id: 'rider-b', name: 'Rider Beta', status: 'Available', operational_location: null },
      ] } });
      return route.fulfill({ json: { notifications: [], unreadCount: 0, prices: [], items: [], customers: [] } });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${baseUrl}/branch-manager/service-requests`);
    await page.getByRole('button', { name: 'Assign Delivery Rider', exact: true }).click();
    const picker = page.getByRole('combobox', { name: 'Delivery Rider', exact: true });
    await picker.waitFor();
    assert.match(await picker.innerText(), /Select Delivery Rider/);
    for (const name of ['Rider Alpha', 'Rider Beta']) {
      await picker.click();
      await page.getByRole('option', { name: new RegExp(name) }).click();
      assert.equal((await picker.innerText()).trim(), name, 'trigger shows only the selected rider name');
    }
    assert.deepEqual(errors.filter(message => /createRoot|createPortal|hydration|uncaught/i.test(message)), []);
  } finally {
    await browser.close();
  }
});
