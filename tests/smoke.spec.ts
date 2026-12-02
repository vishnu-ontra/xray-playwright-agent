import { test, expect } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';

// Hand-written smoke test: proves Playwright, browsers and network work before the agent runs.
test('smoke: saucedemo login page loads', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await expect(login.username()).toBeVisible();
  await expect(login.password()).toBeVisible();
});
