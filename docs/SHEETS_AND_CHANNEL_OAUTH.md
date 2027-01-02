# Sheets sync + Viber/TikTok send — manual credential setup (topic 40)

All three integrations are **off by default** and stay honest in the UI
("not enabled / reply in the app") until Bo completes the manual steps
below. No credential belongs in chat or in the repo — env vars only.

## Google Sheets sync (one-way, sheet -> catalog)

Code: `src/lib/google-sheets-api.ts`, `POST /api/catalog/sheets-sync`
(owner-only, upserts by SKU, never deletes). Columns must match the CSV
export: SKU | Name (Burmese) | Name (English) | Category | Price (MMK) |
Stock Quantity | Image URL.

Pick ONE auth method:

1. **Service account (simpler):** Google Cloud console -> create project
   -> enable Google Sheets API -> create service account -> create JSON
   key. Set `GOOGLE_SHEETS_CLIENT_EMAIL` + `GOOGLE_SHEETS_PRIVATE_KEY`
   from the key file. Share each shop's sheet with that email as Viewer.
2. **OAuth:** create an OAuth client, run the consent flow once for the
   `spreadsheets.readonly` scope, store the refresh token in
   `GOOGLE_OAUTH_CLIENT_ID/SECRET/REFRESH_TOKEN`.

Then set `GOOGLE_SHEETS_SYNC_ENABLED=true`, save the shop's Sheet ID,
and use Catalog -> "Sync from Google Sheets". Until then the endpoint
returns 503 with the reason and CSV import/export is the working path.

## Viber send

Register a Viber Bot / Public Account for the shop with Viber, store
the bot authentication token as the shop's Viber channel token in
Settings -> Channels, then set `VIBER_SEND_ENABLED=true`. Customers
must subscribe to the bot before they can receive messages; sends to
unsubscribed users will fail with Viber's error, shown to staff.

## TikTok send

Requires an **approved TikTok partner app** and shop OAuth
authorisation — there is no pasted-token send. When the partner app is
approved: store the shop OAuth access token as the TikTok channel
token, set `TIKTOK_PARTNER_SEND_URL` to the send endpoint from the
partner contract, adjust the payload keys in
`src/lib/channels/send.ts` (`sendTikTokPartner`) to that contract, and
only then set `TIKTOK_SEND_ENABLED=true`. Until then replies happen in
TikTok Seller Center and the UI says so.
