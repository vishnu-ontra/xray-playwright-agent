import type { Page } from '@playwright/test';

export class InventoryPage {
  constructor(private readonly page: Page) {}

  /** Page header title, e.g. "Products" */
  readonly title = () => this.page.getByTestId('title');
  readonly cartBadge = () => this.page.getByTestId('shopping-cart-badge');
  readonly cartLink = () => this.page.getByTestId('shopping-cart-link');

  /** The inventory card for a product, located by its visible name */
  readonly product = (name: string) =>
    this.page.getByTestId('inventory-item').filter({ hasText: name });

  async addToCart(productName: string) {
    await this.product(productName).getByRole('button', { name: 'Add to cart' }).click();
  }

  async openCart() {
    await this.cartLink().click();
  }
}
