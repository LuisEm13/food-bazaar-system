# Date-based bazaar rollout

## What changes

Bazaar creation takes a Manila calendar date and a product setup. The selected lineup is created in the same transaction with zero stock and no expenses. New events get generated labels and independent product rows. The existing active-event index still permits only one active bazaar. The two existing events dated November 30, 2026 keep their IDs and records. New inserts cannot reuse an existing date.

The Product Master List stores reusable configurations and reference costs. Creating or editing a template does not create a purchase or change an existing event product. Event Inventory shows the selected bazaar, purchase and stock history, and completed stock snapshots. Existing shared products and historical sale items keep their IDs, balances, and attribution. Usable shared and completed stock can be transferred explicitly.

The existing pack and ingredient forms enter actual costs. The database records a linked Cash, GCash, or personal advance expense in the same transaction as a purchase. Actual purchase dates may be earlier than the bazaar date. A personal advance affects cash only when paid, and partial payments reduce the original outstanding amount.

Completion requires review of remaining inventory and event totals. Stock can stay available for future use, move to a later event, or be recorded as waste or donation. Transfers preserve the cost and source movement without another purchase or expense. Completion saves the closing stock snapshot and leaves debts payable.

## Financial rules

- **Packs:** multiply packs by units per pack and divide by units per serving, rounding the number of servings down. The full actual cost is allocated across the sellable servings, including the cost of leftover pieces that cannot make a whole serving.
- **Ingredients:** add actual ingredient and additional costs, then divide by the actual yield. Reference costs never enter the computation unless the user enters them as actual costs.
- **Inventory:** new event products use pooled weighted average cost. The remaining pool is tracked in cents. Each sale or write-off takes a rounded share and the final units take the balance. Sale line costs and previous reports keep their original snapshots. Legacy prices and costs are retained as recorded.
- **Corrections:** void and re-enter an unused purchase when the existing inventory reversal rules permit it. For a purchase already used in stock movements or sales, record a signed cost correction linked to the original expense. It changes the totals and any unpaid advance principal without changing stock or sale cost snapshots. A personal advance cannot be reduced below what was paid.
- **Profit:** valid sales minus the allocated cost of sold units make gross profit. Net profit subtracts operating expenses, inventory write-offs, and signed purchase cost corrections. Purchases and reimbursements do not also count as operating expenses. Missing historic costs stay incomplete. Profit-only imports display only their recorded profit.
- **Available funds:** actual Cash and GCash movements are centralized across events. The overall opening balance includes movements through its effective date. Only later movements enter the balance. Historic unallocated ledger amounts without a known payment method remain in that ledger. Event allocations and historic profit allocations are shown separately and are excluded from actual cash totals.

## Migrations and production review

The approved production rollout applied these migrations in order.

1. `20261201110000_date_bazaars_and_catalog.sql` adds date checks, templates, event product references, and stock cost fields.
2. `20261201111000_event_stock_and_accounting.sql` extends the existing purchase, checkout, stock, reporting, and cash functions.
3. `20261201112000_bazaar_closing_and_transfers.sql` adds reviewed closure and paired inventory transfers.
4. `20261201113000_audited_purchase_cost_adjustments.sql` adds signed purchase corrections and adjusts outstanding reimbursement principal.

The live read-only preflight found two event rows, three product rows, 73 units on hand, one imported bazaar, four order rows, ₱190.00 in nonvoided sales, ₱190.00 in net payments, ₱258.00 in nonvoided expenses, one opening balance row, and zero reimbursement payment rows. Take a fresh snapshot before rollout and compare it immediately afterward. Use a quiet window so any legitimate new activity can be distinguished from migration effects.

After the migrations, production reconciliation matched the baseline for every checked group, including accounts, approved emails, customers, events, inventory movements and purchases, sales and sale items, payments, expenses, historical imports, opening funds, and the funds ledger. Production retained all 36 existing RLS policies. The new template table uses administrator-only read, insert, and update policies. The four applied migrations are visible in Supabase migration history. The reviewed frontend is deployed through `main`.

No production account, authentication setting, Gmail setting, or existing financial record is edited by these changes. Historical events and shared stock are not reassigned automatically. A user should set the overall opening balance only after confirming its actual Cash and GCash split and effective date.

## Changed files

| Area | Files |
| --- | --- |
| Pages | `src/pages/BazaarHistory.jsx`, `Dashboard.jsx`, `NewOrder.jsx`, `ProductsInventory.jsx`, `Reports.jsx`, `Settings.jsx` |
| New dialogs | `src/components/CompleteBazaarDialog.jsx`, `ProductSetup.jsx` |
| Shared components | `src/components/AdvanceFields.jsx`, `FinanceLedger.jsx`, `FundsTracker.jsx`, `ProductionFields.jsx`, `PurchaseFields.jsx`, `Reimbursements.jsx`, `Ui.jsx` |
| Data and formatting | `src/services/api.js`, `bazaarService.js`, `expenseService.js`, `fundsService.js`, `inventoryService.js`, `productService.js`, `reportService.js`, and `src/utils/formatDate.js` |
| Database and verification | The four migrations above, this report, `scripts/test-date-bazaars.mjs`, and `scripts/test-bazaar-mobile.mjs` |

## Verification

- `npm run lint` and `npm run build` with `VERCEL=1`.
- `node scripts/test-date-bazaars.mjs` replays the migrations in an isolated PostgreSQL instance via PGlite with local Auth/Storage fixtures. If PGlite was installed outside the repository, set `KKC_PGLITE_MODULE` to its JavaScript module file.
- `node scripts/test-bazaar-mobile.mjs` drives the existing UI in headless Chromium using fixture API responses. Serve Vite at `127.0.0.1:4180` with `VITE_SUPABASE_URL=https://bazaar-test.supabase.co` and a fixture publishable key. Set `KKC_PLAYWRIGHT_MODULE` to the Playwright Core module when installed outside the repository, and `KKC_CHROMIUM` to the local Chromium or Edge executable. Use `KKC_UI_WIDTH=1440` for the desktop run.

The fixtures verify database authorization, writes, cost calculations, and UI interactions without sending email or writing to production. The database harness uses one connection. Simultaneous checkouts across two real sessions and the hosted Auth flow should be smoke-checked in the approved rollout environment with authorized accounts.

ESLint, the production build, schema replay, and browser fixture tests at 390 px and 1440 px passed. The production build reported a Vite chunk-size warning.
