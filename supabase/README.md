# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## Booking notifications in LINE

The website can send a booking confirmation from the LINE Official Account to the
customer's LINE chat after the customer links a LINE account. The same booking
notification is also pushed to the configured admin LINE account. Customers who
use a regular browser can still book without linking LINE; they can open the OA
chat after booking to send their queue number to the admin.

The login dialog includes LINE sign-in. Opening the site from LINE starts LIFF
sign-in automatically; the first LINE sign-in creates a member account. If a
customer already has a website account, they should sign in to that account and
link LINE first to keep their existing booking history and profile.

1. In LINE Developers, create a LINE Login channel under the same provider as
   the Messaging API channel used by the Official Account, link the Official
   Account as its bot, and enable the add-friend option. Add a LIFF app with the
   `openid` and `profile` scopes and configure its endpoint URL to the deployed
   website.
2. Set the LIFF app ID in `LINE_LIFF_ID` in `index.html`.
3. Configure these Edge Function secrets:
   - `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN` from the Messaging
     API channel. The access token is used for customer booking confirmations.
   - `DISCORD_WEBHOOK_URL` as the Discord channel webhook that should receive
     website booking notifications.
   - `LINE_LOGIN_CHANNEL_ID` as the LINE Login channel ID (not the LIFF app ID).
   Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to hosted
   Edge Functions automatically.
4. Apply the schema changes in `supabase-schema.sql`. Deploy the function
   without platform JWT verification so LINE can call its webhook; the handler
   verifies LINE signatures and authenticates website actions itself:
   `supabase functions deploy line-webhook --no-verify-jwt`
5. Set the LINE Messaging API webhook URL to
   `https://<project-ref>.supabase.co/functions/v1/line-webhook` and enable
   webhooks in LINE Developers. Enable one-to-one Chat in LINE Official Account
   Manager.

Inbound LINE messages are stored in `line_inbound_messages` without automatic
replies. New website bookings are sent to the configured Discord channel.

The `line_user_links` table is server-only; browser clients cannot read LINE
user IDs. LINE ID tokens are verified with LINE before a link is stored.

## Queue administration

The admin controls on `2.html` show counts for every visible booking status and
allow admins to delete queues or mark all non-completed queues as completed.
Completed bookings older than 24 hours are hidden from the admin list and counts
but retained in the database and customer history. Access is restricted by the
`app_metadata.role = 'admin'` check in the page and matching row-level security
policies. Reapply `supabase-schema.sql` to enable admin queue access and
admin-only delete permission.

## Payment slip uploads

New bookings require a payment slip. Applying `supabase-schema.sql` adds the
`payment_slip_path` booking field and creates the private `payment-slips`
Storage bucket, limited to JPG, PNG, WebP, or PDF files up to 5 MB. Members can
upload only into their own user-ID folder; admins can open slips from `2.html`
through short-lived signed URLs.

Place the shop's real payment QR image at the website root as `QR.png`, alongside
`index.html`. The page shows a contact note if that file is missing. Confirm the
QR image points to the intended account before publishing. The booking page
also lists KBank account `1001452335` and TrueMoney Wallet `0821567230`.

## Cart and priority queues

The website stores the cart and checkout draft in the visitor's browser
(`novana_cart_items` and `novana_checkout_draft`). Applying the updated
`supabase-schema.sql` adds `bookings.queue_type` (`normal` by default, or
`urgent`), exposes the type on the public queue board, and generates new queue
numbers in Bangkok time as `Q-YYMM-NNN`, resetting the counter each month.
Existing queue numbers are left unchanged. Urgent fees are calculated as 50%
of service prices only; the fee is not compounded.

Deploy the updated `line-webhook` Edge Function after applying the schema so
new queue IDs are recognized in inbound LINE messages and urgent bookings are
highlighted in Discord notifications.

## Customer reviews

The `reviews` table allows public submissions and exposes only visible reviews
to visitors. Admins can view all reviews, hide or show them, and delete them
from `2.html`. Reapply `supabase-schema.sql` to create the table and policies.
