import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { BackendModulePage } from '../helpers/2fa-pages.ts';
import { generateOtp } from '../helpers/totp.ts';

const { When, Then } = createBdd();

// A forged link (e.g. an <img src> on a foreign page) is a plain GET with the victim's session cookie - no CSRF token.
// Flow skips the CSRF check for GET, so state-changing module actions must reject it (GHSA-944w-5hjq-x6vh).
// page.request shares the browser context's cookies, i.e. the logged-in session.

const TWO_FACTOR_MODULE_URL = '/neos/management/twoFactorAuthentication';
const USER_MANAGEMENT_MODULE_URL = '/neos/administration/userManagement';

// attacker-known TOTP secret (base32)
const ATTACKER_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

let lastForgedResponse: { status: number; body: string } | undefined;

async function sendForgedGet(page: Page, url: string): Promise<void> {
  const response = await page.request.get(url, { maxRedirects: 0 });
  lastForgedResponse = { status: response.status(), body: await response.text() };
}

When(
  'I send a forged GET request that registers a TOTP 2FA device with name {string}',
  async ({ page }, deviceName: string) => {
    const query = new URLSearchParams({
      'moduleArguments[secret]': ATTACKER_TOTP_SECRET,
      'moduleArguments[secondFactorFromApp]': generateOtp(ATTACKER_TOTP_SECRET),
      'moduleArguments[name]': deviceName,
    });
    await sendForgedGet(page, `${TWO_FACTOR_MODULE_URL}/create?${query}`);
  },
);

When(
  'I send a forged GET request that removes the 2FA device with the name {string}',
  async ({ page }, deviceName: string) => {
    const modulePage = new BackendModulePage(page);
    await modulePage.goto();
    // the delete form's action URI carries the factor identity - replay it as GET, without the form's CSRF token
    const action = await modulePage
      .locatorForDeviceRow(deviceName)
      .locator('form:has(button[data-test-id="confirm-delete"])')
      .getAttribute('action');
    if (!action) throw new Error(`Delete form for 2FA device "${deviceName}" not found`);
    await sendForgedGet(page, action);
  },
);

When(
  'I send a forged GET request that deletes the user {string} in the user management module',
  async ({ page }, username: string) => {
    await page.goto(USER_MANAGEMENT_MODULE_URL);
    const editUri = await page
      .locator(`[data-test-id="user-row"][data-username="${username}"] a`)
      .first()
      .getAttribute('href');
    const userId = editUri ? new URL(editUri, page.url()).searchParams.get('moduleArguments[userId]') : null;
    if (!userId) throw new Error(`User id of "${username}" not found in the edit link "${editUri}"`);
    const query = new URLSearchParams({ 'moduleArguments[userIds][0]': userId });
    await sendForgedGet(page, `${USER_MANAGEMENT_MODULE_URL}/delete?${query}`);
  },
);

// Neos 8 passes the module's 405 through. Neos 9 (Backend\ModuleController) only keeps the module response for
// redirects and non-HTML formats - otherwise it renders the module body ("405 Method Not Allowed") inside the backend
// layout with status 200. A successful (unguarded) action redirects instead, so both cases are told apart.
Then('the forged request should be rejected as "Method Not Allowed"', async () => {
  expect(lastForgedResponse).toBeDefined();
  const { status, body } = lastForgedResponse!;
  expect(status === 405 || (status === 200 && body.includes('405 Method Not Allowed'))).toBe(true);
});
