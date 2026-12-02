import { test, expect } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
import { InventoryPage } from '../pages/InventoryPage';

// Xray data
const USERNAME = 'standard_user';
const PASSWORD = 'secret_sauce';

test('SCRUM-5: Login with valid credentials', { tag: '@SCRUM-5' }, async ({ page }) => {
  const login = new LoginPage(page);
  const inventory = new InventoryPage(page);

  await test.step('Step 1: Open the login page', async () => {
    await login.goto();
    await expect(login.username()).toBeVisible();
    await expect(login.password()).toBeVisible();
    await expect(login.loginButton()).toBeVisible();
  });

  await test.step('Step 2: Enter the username and password, then click Login', async () => {
    await login.login(USERNAME, PASSWORD);
    await expect(page).toHaveURL(/\/inventory\.html$/);
    await expect(inventory.title()).toHaveText('Products');
  });
});
