# Actual UI parity in Astro

The existing `packages/desktop-client` UI is the reference. Astro replaces
the browser persistence layer, not the product experience. Keep the original
screens, terminology, keyboard and pointer behavior, responsive layouts, and
light, dark, and midnight themes. Port and compare one workflow at a time.
Keep D1 canonical and do not reintroduce an implicit browser database.

| Surface                  | Astro status                                                                                                                                                                                                                                                              | Remaining parity work                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App shell and accounts   | Shared theme CSS, account list and group totals, account creation                                                                                                                                                                                                         | Main navigation, budget menu, account organization and close/reopen, mobile navigation, settings and shortcuts                                                                                       |
| Account register         | React SPA: creates and removes splits and paired transfers, imports statements with preview and duplicate matching, supports register undo/redo, and bulk-edits notes and cleared status when both sides of a transfer are selected.                                      | Full legacy import matching and rules, and broader mobile and bulk-action coverage.                                                                                                                  |
| Budget                   | Month navigation, allocations, moves and covers, category/group management, prior-month copy, running spending averages, zeroing, carryover controls, and holds.                                                                                                          | Running funding and cleanup rules, and full desktop/mobile visual and workflow verification.                                                                                                         |
| Reports and schedules    | Net Worth and Cash Flow read D1; dashboard widget layout and reference validation; schedule editing, recurrence previews, skip and restart, posting on the scheduled date or today, and catch-up for ordinary entries, paired transfers, and balanced fixed-amount splits | Browser verification of custom report drilldowns and saved filters; unsupported report calculations, creating split schedule rules in the SPA, non-fixed split actions, and broader browser coverage |
| Management               | Owner sign-in, D1-backed budget preferences, payee edits and merges, and tag management.                                                                                                                                                                                  | Budget picker and file flows, rules, onboarding, and management browser coverage.                                                                                                                    |
| Server-dependent screens | Deferred by scope.                                                                                                                                                                                                                                                        | Bank sync, sharing, and multi-user parity.                                                                                                                                                           |

## Budget automations

The React SPA edits funding goals and cleanup rules as structured JSON through the authenticated D1 API. Use **Import automations from note** to convert legacy `#goal`, `#template`, and `#cleanup` directives once. Import leaves the note intact; later note edits do not change saved rules. Running the rules to change allocations is not yet supported in the hosted SPA.

## Budget grid

The native D1 projection uses
[`envelope.ts`](../loot-core/src/server/budget/envelope.ts) and
[`tracking.ts`](../loot-core/src/server/budget/tracking.ts) as calculation
references. The original Actual demo and the imported D1 copy agree for
January 2017 on the envelope summary, grid totals and sampled category
rows. The D1 and Actual spreadsheet tests verify matching totals in both
modes on an equivalent fixture with a year boundary, overspending with and
without carryover, split activity, and an off-budget transfer.

### Tracking budget visual comparison

Compared January 2017 in the React demo and an isolated Astro/D1 copy of the
same demo data, both in tracking mode. Inspected desktop (1280 × 800) and
mobile (390 × 844) in light, dark, and midnight. Theme palettes, account
balances, and sampled expense rows agreed, but the layouts are not at parity:

- Desktop: React shows Income, Expenses, and Projected savings in a summary
  card above the grid. Astro places summary figures in the table header and
  uses a different month picker and column layout. React labels the spending
  column **Spent**; Astro labels it **Activity**.
- Mobile: React uses a compact month header, an overspending banner, and
  bottom navigation. Astro puts the account list and theme controls before
  the budget and uses a horizontally scrolling table, hiding columns until
  the user scrolls.

The next visual parity task is the mobile tracking budget: put the budget
first and keep Budgeted, Spent, and Balance visible at narrow widths. The
comparison did not change screenshot baselines or the default D1 database.

Allocation edits update the current month and the following month’s carried
balance. Envelope category-to-category moves update both allocations in one
D1 write. Moves to and from To Budget and cover actions are available for
envelope budgets. Successful moves and covers append a movement note in the
same D1 batch as the allocation changes, preserving existing month notes.
**Manage categories** supports creation, renaming, hiding, and reordering, plus
moves between compatible groups. Deleting a category or a non-empty expense
group can reassign transactions and combine allocations in both budget modes.
Category activity amounts open a paginated, read-only list of the transactions
used in the monthly total.

## Acceptance for each workflow

- Use the equivalent React screen and existing desktop/mobile screenshot
  fixtures as the visual reference. Check all three built-in themes.
- Compare the whole interaction: default, empty, invalid, selected and saved
  states, plus keyboard and mobile behavior where applicable.
- Test writes against isolated D1 and verify the result after refreshing and in
  a new browser context. Keep financial demo data out of fixtures and captures.

For the register reference, start with
[`Account.tsx`](../desktop-client/src/components/accounts/Account.tsx) and the
[existing account screenshots](../desktop-client/e2e/accounts.test.ts-snapshots/).
The Astro page is [`astro/pages/[...path].astro`](astro/pages/%5B...path%5D.astro);
[`astro/Register.astro`](astro/Register.astro) renders the transaction table.
