# Actual UI parity in Astro

The existing `packages/desktop-client` UI is the reference. Astro replaces
the browser persistence layer, not the product experience. Keep the original
screens, terminology, keyboard and pointer behavior, responsive layouts, and
light, dark, and midnight themes. Port and compare one workflow at a time.
Keep D1 canonical and do not reintroduce an implicit browser database.

| Surface                  | Astro status                                                                                                                                                                                                                                                                                                                                             | Remaining parity work                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App shell and accounts   | Shared theme CSS, account list and group totals, account creation                                                                                                                                                                                                                                                                                        | Main navigation, budget menu, account organization and close/reopen, mobile navigation, settings and shortcuts                                                                      |
| Account register         | Legacy column order, payment/deposit split, cleared status toggles, search, pagination, inline editing, arrow-key navigation, and page-scoped bulk clearing for ordinary transactions; split creation and line editing; paired transfer creation and account changes; cleared-balance reconciliation; CSV statement import and single-step register undo | Spreadsheet-style field editing, range selection, more bulk actions, sorting and saved filters, payee creation, more statement formats and duplicate matching, multi-step undo/redo |
| Budget                   | Month navigation, editable allocations, envelope moves and cover actions, category and group totals, envelope and tracking summaries                                                                                                                                                                                                                     | Goals                                                                                                                                                                               |
| Reports and schedules    | Not ported                                                                                                                                                                                                                                                                                                                                               | Dashboard, reports and drilldowns, schedule list/create/edit/matching                                                                                                               |
| Management               | Owner sign-in only                                                                                                                                                                                                                                                                                                                                       | Budget picker and file flows, settings, payees, tags, rules, onboarding                                                                                                             |
| Server-dependent screens | Not ported                                                                                                                                                                                                                                                                                                                                               | Bank connection and sync, sharing and server management; track backend dependencies separately                                                                                      |

## Budget grid

The native D1 projection uses
[`envelope.ts`](../loot-core/src/server/budget/envelope.ts) and
[`tracking.ts`](../loot-core/src/server/budget/tracking.ts) as calculation
references. The original Actual demo and the imported D1 copy agree for
January 2017 on the envelope summary, grid totals and sampled category
rows. The D1 and Actual spreadsheet tests verify matching totals in both
modes on an equivalent fixture with a year boundary, overspending with and
without carryover, split activity, and an off-budget transfer. Tracking mode
has not yet been visually compared with the original app.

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
