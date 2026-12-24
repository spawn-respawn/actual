# Actual UI parity in Astro

The existing `packages/desktop-client` UI is the reference. Astro replaces
the browser persistence layer, not the product experience. Keep the original
screens, terminology, keyboard and pointer behavior, responsive layouts, and
light, dark, and midnight themes. Port and compare one workflow at a time.
Keep D1 canonical and do not reintroduce an implicit browser database.

| Surface                  | Astro status                                                                                                                                                                                                                                                                                                                                                                                                  | Remaining parity work                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| App shell and accounts   | Shared theme CSS, account list and group totals, account creation, main navigation, budget menu, account organization and close/reopen, mobile navigation, settings with server version, command bar, and keyboard shortcuts.                                                                                                                                                                                 | Full desktop/mobile visual and keyboard verification.                                                                                  |
| Account register         | React SPA: creates and removes splits and paired transfers, imports statements with preview, duplicate matching, legacy matching and payee normalization options, supports register undo/redo, formula rule actions, and bulk-edits notes and cleared status when both sides of a transfer are selected.                                                                                                      | Template rule actions in hosted rules, and broader mobile and bulk-action coverage.                                                    |
| Budget                   | Month navigation, allocations, moves and covers, category/group management including sorted categories and transfer prompts on delete, prior-month copy, running spending averages, zeroing, carryover controls, holds, and applying funding and cleanup rules.                                                                                                                                               | Full desktop/mobile visual and workflow verification.                                                                                  |
| Reports and schedules    | Net Worth, Cash Flow, and custom report queries read D1 with sum, count, average, min, max, and running-balance calculations; dashboard widget layout and reference validation; schedule editing, recurrence previews, skip and restart, posting on the scheduled date or today, and catch-up for ordinary entries, paired transfers, and balanced fixed-amount, fixed-percent, formula, and remainder splits | Browser verification of custom report drilldowns and broader browser coverage; report queries outside the supported typed calculations |
| Management               | Owner sign-in, D1-backed budget preferences, payee edits and merges, tags, rules and their execution, budget picker rename/switch/export, and the first-run tour.                                                                                                                                                                                                                                             | None in the single-owner hosted scope; sharing and multi-user management remain under Server-dependent screens.                        |
| Server-dependent screens | Deferred by scope.                                                                                                                                                                                                                                                                                                                                                                                            | Bank sync, sharing, and multi-user parity.                                                                                             |

## Budget automations

The React SPA edits funding goals and cleanup rules as structured JSON through the authenticated D1 API. Use **Import automations from note** to convert legacy `#goal`, `#template`, and `#cleanup` directives once. Import leaves the note intact; later note edits do not change saved rules. The budget month menu applies and overwrites funding templates, checks them, and runs end-of-month cleanup; category and group menus overwrite a single category or group. Funding writes are revision-guarded against concurrent edits.

Rule management lists, creates, edits, validates, and deletes rules (including schedule-linked deletion protection and payee-rule counts/renames). New hosted transactions apply matching rules when saved, and rule actions can be applied to selected transactions from the rule editor. A first-run tour is available from Help on hosted budgets.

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
balances, and sampled expense rows agreed. The mobile layout now puts the
budget before the account sidebar and keeps Budgeted, Spent, and Balance
visible without horizontal scrolling; the spending column uses React's
**Spent** label in both budget modes.

The desktop month picker now follows React's layout: Today, previous/next,
and the centered month range sit above the month columns, while the summary
card and table align to the same 200px category column and 692px single-month
width. Funding goals and cleanup rules are available from the hosted budget
menus.

The comparison did not change screenshot baselines or the default D1 database.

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
