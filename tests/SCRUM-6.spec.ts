import { test, expect } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';

// Xray data
const USERNAME = 'locked_out_user';
const PASSWORD = 'secret_sauce';
const LOCKED_OUT_ERROR = 'Epic sadface: Sorry, this user has been locked out.';

test('SCRUM-6: Locked-out user sees an error on login', { tag: '@SCRUM-6' }, async ({ page }) => {
  const login = new LoginPage(page);

  await test.step('Step 1: Open the login page', async () => {
    await login.goto();
    await expect(login.username()).toBeVisible();
    await expect(login.password()).toBeVisible();
    await expect(login.loginButton()).toBeVisible();
  });

  await test.step('Step 2: Enter the username and password, then click Login', async () => {
    await login.login(USERNAME, PASSWORD);

    // Lockout error is shown
    await expect(login.error()).toBeVisible();
    await expect(login.error()).toHaveText(LOCKED_OUT_ERROR);

    // User stays on the login page
    await expect(page).toHaveURL('/');
    await expect(login.loginButton()).toBeVisible();
    await expect(page).not.toHaveURL(/\/inventory\.html/);
  });
});
