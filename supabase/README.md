# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## Booking notifications in LINE

The website can send a booking confirmation from the LINE Official Account to the
customer's LINE chat after the customer links a LINE account. The same booking
notification is also pushed to the configured admin LINE account.

1. In LINE Developers, create a LINE Login channel under the same provider as
   the Messaging API channel used by the Official Account, link the Official
   Account as its bot, and enable the add-friend option. Add a LIFF app with the
   `openid` and `profile` scopes and configure its endpoint URL to the deployed
   website.
2. Set the LIFF app ID in `LINE_LIFF_ID` in `index.html`.
3. Configure the Supabase Edge Function secret `LINE_LOGIN_CHANNEL_ID` with the
   LINE Login channel ID, apply the schema changes in `supabase-schema.sql`, and
   deploy the updated `line-webhook` function.
4. Enable one-to-one Chat in LINE Official Account Manager. Customers must add
   the Official Account as a friend and link LINE while signed in to the
   website. After booking, the Official Account sends the confirmation to that
   customer's LINE chat; staff can continue the conversation from OA Manager.

Inbound messages are stored for admin review but do not trigger LINE push
notifications. The automatic reply is sent only to direct LINE chats linked to
a member who has a website booking.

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
