# Conventions for generated Playwright tests

These rules apply to the agent and to any human editing tests in this repo.

## Mapping Xray to Playwright
- One spec file per Xray Test: `tests/<KEY>.spec.ts` (e.g. `tests/SCRUM-5.spec.ts`).
- Test title starts with the Xray key and summary, and carries the key as a tag:
  `test('SCRUM-5: Login with valid credentials', { tag: '@SCRUM-5' }, async ({ page }) => { ... })`
- One `test.step()` per Xray step, named `Step <n>: <Action>`.
- Every Xray "Expected Result" becomes at least one `expect(...)` inside that step.
- Values from the Xray "Data" column go into the step as constants; don't invent extra data.

## Locators
- Priority: `getByRole` > `getByLabel` / `getByPlaceholder` > `getByTestId` (this app uses `data-test`) > `getByText`.
- Never use XPath or layout-dependent CSS (`div > div:nth-child(3)`).
- Shared page interactions go in `pages/` as small page objects; reuse them before creating new ones.

## Reliability
- No `page.waitForTimeout()` or fixed sleeps. Rely on web-first assertions (`await expect(locator).toBeVisible()`).
- No `test.skip`, `test.fixme`, `test.only`, or retries to make a test pass.
- Don't loosen or delete an assertion to get green. If the app's behavior contradicts the Xray expected result,
  stop and report it as a possible defect instead of changing the test.

## Scope of edits
- The agent may only create or edit files under `tests/` and `pages/`.
- Never commit `.env` or any credentials.
