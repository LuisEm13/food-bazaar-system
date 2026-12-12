# Database performance and draft preservation

Production inspection was read-only through the connected Supabase project on December 13, 2026. Deployment and both migrations were approved after the local checks. The workspace contained existing edits. This work kept them in place.

## Findings and measurements

The repeatable browser failure occurred after reconnect while Add Product was open. The event list was replaced with a new array, so Products & Inventory created a new loader. The data hook treated that loader as a new page and dropped the current data while fetching. The form inside that data boundary unmounted, including its controlled ingredient rows. New Order and bazaar completion also detached their editing interfaces when an event or data refresh failed. Short visibility changes triggered a full set of refreshes. Same-user token renewal did not change the account identity in the reproduced failure.

| Measurement | Before | Updated | Method |
| --- | ---: | ---: | --- |
| Requests after reconnect | 20 | 11 | Same Playwright fixture, from the synthetic online event through the 500 ms settling window |
| Product form remounts and resets | 1 remount, 1 reset | 0 remounts, 0 resets | Same scenario, using DOM node identity and the edited product name |
| Initial inventory page load | 3,093 ms | 2,960 ms | One paired local development run, navigation to visible product. Includes dev-server and browser startup effects |
| Dashboard and inventory navigation round trip | 648 ms | 387 ms | One paired fixture run, dashboard link followed by inventory link until the product was visible |
| Customer list API requests | 6 | 1 | Normal list entry after the migrations. The prior path loaded sales, payments, customers, recorders, imported balances and collections. Details now load on demand |
| Customer directory response | 192,582 bytes | About 30,450 bytes | Read-only serialization of production data. Before excludes the recorder response. Updated includes the summary envelope. Values exclude transport and compression |
| Customer directory SQL execution | 16.846 ms | 2.885 ms | One read-only SQL editor sample for each response shape. The baseline approximates the separate requests in one statement and excludes recorders |
| Categories response | 2,168 bytes | 1,641 bytes | Read-only serialization of the same production rows with the previous and current projections |
| Inventory purchase batches | 17 rows, 12,056 bytes | 7 rows, 5,051 bytes | Read-only serialization for the event with the most purchase batches in the sample |
| Realtime channel configuration | 1 member topic, plus 1 admin topic for admins | Same topic count | Existing private broadcast topology, with fewer same-session wake refreshes |

Production query statistics accumulated since November 29, 2026 UTC. The largest app entries by cumulative SQL time included financial summary at 2,170 calls and 34.518 ms mean, recorders at 4,074 calls and 10.531 ms mean, available funds at 4,515 calls and 6.168 ms mean, and product-share summary at 274 calls and 86.635 ms mean. Categories made 3,361 calls at 4.052 ms mean. The customer list recorded 2,631 full-row ordered reads at 5.302 ms mean.

Read-only plans covered the ordered customer query, event-filtered sales, and the proposed customer aggregation body. The customer lookup sorted 86 rows from one cached heap block. Both directory samples read zero shared blocks from disk and ran under the inspection role. The production REST mean above comes from a different execution path. The plans and live relation sizes did not justify a new index.

The application schemas contain 40 tables, 171 functions, 80 foreign keys, and 115 indexes. Twenty-two indexes had zero recorded scans in the observed window. The public application tables all had RLS enabled. The audit reviewed policy expressions and found existing scalar authorization subqueries, including on finance and audit tables. The authenticated Realtime providers use private broadcasts. PostgreSQL publication inspection found the Realtime messages publication. Application data and indexes occupy about 4.60 MB across the public and private schemas, including about 1.85 MB of indexes. Storage metadata listed 17 objects totaling 7,144,826 bytes. The audit reviewed profile, sales, payments, inventory, categories, templates, cash, budget, reimbursement, and reporting consumers against these catalogs. The largest application heap observed was audit logs at 1,753,088 bytes.

Project-wide database egress, Storage egress, Realtime message billing, and post-deployment production latency were unavailable through this inspection. The byte measurements are response-shape comparisons. They do not represent Supabase billing.

## Changes

- Products & Inventory keeps its server snapshot during refresh of the same bazaar. Identical event lists retain their reference, so event refreshes no longer restart the entire inventory load. Purchase batches are scoped through their movement foreign key and explicitly projected. History pages request the selected event's sales and finance data.
- Categories share concurrent reads and reuse a 30-second cache. Category writes and relevant Realtime refreshes invalidate it. Recorder requests share an in-flight read. Customer list reads use explicit projections and the new directory query when available.
- The customer directory computes centavo-accurate totals from the existing tables and RLS-protected views. It includes archived customers and preserves original event attribution. Expanded history fetches only the selected customer's sales, receipts, and imported debt. Existing payments and settlement RPCs still enforce transactional balance checks and idempotency.
- The all-bazaar profit-share aggregate reads finalized payables, including recorded adjustments. An event with unfinalized agreements uses the existing live report as a whole, so its finalized portions are counted once. Product reconciliation retains its live data because the screen compares it with the finalized agreement.
- Same-user token renewal preserves the authenticated layout. Profile checks are limited on wake, with immediate recovery on reconnect. Live broadcast updates and long gaps still refresh relevant data. Loading, refresh failure, and saving remain separate from form state.

## Drafts

Drafts are isolated by user, bazaar, form, and record. Dynamic ingredients, bundle rows, stock and cost inputs, payment fields, and the cart keep their React state in memory across navigation. Named uncontrolled fields are captured separately. Eligible Add Product metadata and Create Bazaar date and source can survive refresh through debounced session storage. Costs, payment and customer data, uploaded files, and credentials are excluded from session storage. Forms that lost a selected file show a recovery message. The app clears drafts after a successful write or explicit discard. A draft expires after eight hours of inactivity. Signing out, changing accounts, or losing an approved role clears the affected user's drafts. A failed save leaves inputs available for retry.

The wired forms include product add and edit, pack and ingredient entry, quick and detailed restocking, bundles, funding corrections, manual selling price, template and lineup editing, New Order and cart, customer add and edit, capital and expenses, Add Funds, personal advances, contributor share adjustment, imported balances, previous bazaar totals, order and consolidated payments, reimbursements, Create Bazaar, completion review, categories, and general settings. Payment amounts entered manually are preserved and checked against current balances. Pay All is derived from current eligible debt. For edited product and customer records, changed revisions are surfaced before saving. Customer writes also check the revision in the update query.

This checkout and the production column inventory had no dedicated variant or flavor model. The draft changes cover the existing pack, ingredient, drink, Tusok-tusok and bundle flows. The code contains an opening-funds service but no editable opening-funds form was found. Rebuilding either feature would require separate product scope.

## Files and migration rollback

The two read-only functions are in [20261213100000_customer_directory_summary.sql](migrations/20261213100000_customer_directory_summary.sql) and [20261213101000_finalized_profit_share_totals.sql](migrations/20261213101000_finalized_profit_share_totals.sql). Neither changes tables, indexes, policies, or stored rows. Apply them only after approval. To roll them back, restore the prior frontend or let its fallback reads handle missing RPCs, then drop `public.bazaar_customer_directory(uuid)` and `public.bazaar_profit_share_totals()` and notify PostgREST to reload its schema.

| Area | Modified files |
| --- | --- |
| Drafts, auth, and refresh | `src/hooks/useDraft.js`, `useDraftFields.js`, `AuthProvider.jsx`, `BazaarProvider.jsx`, `RealtimeProvider.jsx`, `useData.js` |
| Financial and catalog reads | `src/services/api.js`, `customerService.js`, `inventoryService.js`, `paymentService.js`, `previousBalanceService.js`, `productService.js`, `reportService.js`, `salesService.js` |
| Pages and shared form UI | `src/pages/BazaarHistory.jsx`, `Customers.jsx`, `NewOrder.jsx`, `ProductsInventory.jsx`, `Settings.jsx`, `src/components/Ui.jsx`, `src/index.css`, `src/localization/fil.js` |
| Form fields and dialogs | `src/components/AdvanceFields.jsx`, `BundlePricing.jsx`, `CategoryManager.jsx`, `CompleteBazaarDialog.jsx`, `CustomerDebtPayment.jsx`, `CustomerName.jsx`, `FinanceLedger.jsx`, `OrderDetails.jsx`, `PaymentDialog.jsx`, `PreviousBalance.jsx`, `PreviousBazaar.jsx`, `ProductSetup.jsx`, `ProductionFields.jsx`, `ProfitSharing.jsx`, `PurchaseFields.jsx`, `PurchaseFundingFields.jsx`, `Reimbursements.jsx`, `SellingPriceDialog.jsx`, `StockAdditionDialog.jsx` |
| Verification | `scripts/test-bazaar-mobile.mjs`, `scripts/test-date-bazaars.mjs`, `scripts/test-navigation-recovery.mjs`, `scripts/test-previous-bazaar-balances-ui.mjs`, `scripts/test-realtime-ui.mjs` |

## Verification limits

ESLint, the Vite production build, inventory estimates, the mobile browser suite, navigation recovery, customer and payment fixtures, multi-session Realtime, and the database regression suite passed locally. The database suite exercises sales and stock, order cost snapshots, bundle pricing, imported balances, reimbursements and contributor share calculations, role enforcement, and payment retries. It compares directory totals with the original transaction data and checks anonymous access denial for the new functions. No production financial transactions were used for testing.

The draft fixture exercises tab switching, reconnect, Supabase token refresh, failed save, retained ingredient rows across app navigation, refresh recovery of eligible fields, bazaar separation, explicit discard, cart recovery, and logout cleanup. A frozen local fixture passed with a two-minute interval on another tab. The full browser matrix for every form, physical OS suspend and mobile backgrounding, live production timing, and true parallel production transactions remain outside the measured coverage. All-bazaar Payments still needs a separate scalable ledger query for its cross-bazaar views. The payout and closure reconciliation functions still recompute when they need current authoritative data.
