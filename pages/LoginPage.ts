import { expect, type Page } from '@playwright/test';

export class LoginPage {
  constructor(private readonly page: Page) {}

  readonly username = () => this.page.getByPlaceholder('Username');
  readonly password = () => this.page.getByPlaceholder('Password');
  readonly loginButton = () => this.page.getByRole('button', { name: 'Login' });
  readonly error = () => this.page.getByTestId('error');

  async goto() {
    await this.page.goto('/');
    await expect(this.loginButton()).toBeVisible();
  }

  async login(username: string, password: string) {
    await this.username().fill(username);
    await this.password().fill(password);
    await this.loginButton().click();
  }
}
