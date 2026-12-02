import type { Page } from '@playwright/test';

/** Cart page and the checkout flow (information, overview, complete) */
export class CheckoutPage {
  constructor(private readonly page: Page) {}

  readonly title = () => this.page.getByTestId('title');
  readonly checkoutButton = () => this.page.getByRole('button', { name: 'Checkout' });
  readonly firstName = () => this.page.getByPlaceholder('First Name');
  readonly lastName = () => this.page.getByPlaceholder('Last Name');
  readonly postalCode = () => this.page.getByPlaceholder('Zip/Postal Code');
  readonly continueButton = () => this.page.getByRole('button', { name: 'Continue' });
  readonly finishButton = () => this.page.getByRole('button', { name: 'Finish' });
  readonly itemNames = () => this.page.getByTestId('inventory-item-name');
  readonly completeHeader = () => this.page.getByTestId('complete-header');

  async fillInformation(firstName: string, lastName: string, postalCode: string) {
    await this.firstName().fill(firstName);
    await this.lastName().fill(lastName);
    await this.postalCode().fill(postalCode);
  }
}
