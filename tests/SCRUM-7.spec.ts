import { test, expect } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
import { InventoryPage } from '../pages/InventoryPage';
import { CheckoutPage } from '../pages/CheckoutPage';

// Xray data
const USERNAME = 'standard_user';
const PASSWORD = 'secret_sauce';
const PRODUCT = 'Sauce Labs Backpack';
const FIRST_NAME = 'Jane';
const LAST_NAME = 'Doe';
const ZIP = '94105';

test('SCRUM-7: Add item to cart and complete checkout', { tag: '@SCRUM-7' }, async ({ page }) => {
  const login = new LoginPage(page);
  const inventory = new InventoryPage(page);
  const checkout = new CheckoutPage(page);

  await test.step('Step 1: Log in as a standard user', async () => {
    await login.goto();
    await login.login(USERNAME, PASSWORD);

    // Products page is displayed
    await expect(page).toHaveURL(/\/inventory\.html/);
    await expect(inventory.title()).toHaveText('Products');
  });

  await test.step('Step 2: Click Add to cart for the Sauce Labs Backpack', async () => {
    await inventory.addToCart(PRODUCT);

    // Shopping cart badge shows 1
    await expect(inventory.cartBadge()).toHaveText('1');
  });

  await test.step('Step 3: Open the cart, click Checkout, enter your details and click Continue', async () => {
    await inventory.openCart();
    await expect(checkout.title()).toHaveText('Your Cart');
    await checkout.checkoutButton().click();

    await expect(checkout.title()).toHaveText('Checkout: Your Information');
    await checkout.fillInformation(FIRST_NAME, LAST_NAME, ZIP);
    await checkout.continueButton().click();

    // Checkout: Overview lists Sauce Labs Backpack
    await expect(checkout.title()).toHaveText('Checkout: Overview');
    await expect(checkout.itemNames()).toHaveText([PRODUCT]);
  });

  await test.step('Step 4: Click Finish', async () => {
    await checkout.finishButton().click();

    // "Thank you for your order!" confirmation is displayed
    await expect(checkout.completeHeader()).toHaveText('Thank you for your order!');
  });
});
