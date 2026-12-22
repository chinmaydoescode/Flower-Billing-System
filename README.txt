FLOWER BILLING SYSTEM (demo)

WHAT IT IS
  A billing and booking app for a small flower shop: bills, split payments (cash / UPI / pending),
  bookings with advances, expenses, daily money, reports, and a "buy 6 bouquets, get the 7th free" card.
  This is a cleaned demo copy of an app made for a real shop, shared with the shop's agreement.
  It has no real customers, keys, payment details or contact details.

  THIS COPY CONTAINS DELIBERATE BUGS. It is used to test code-understanding tools.
  Do not use it to run a real shop.

WHAT IS WHERE
  app/                  the website. Customer page at /, shop page at /admin/
  app/admin/admin.js    the shop screens: bills, bookings, money, reports
  app/admin/pdf.js      the invoice and receipt PDFs
  app/customer.js       the customer's loyalty card
  app/config.js         settings (blank in this copy)
  app/i18n/             English, Hindi and Marathi text
  supabase/setup.sql    the database: tables, rules and all money calculations
  supabase/tests.sql    rule tests (changes nothing)
  supabase/migrations/  upgrades for older databases

HOW TO RUN IT
  1. Make a free project on supabase.com.
  2. In its SQL Editor, run supabase/setup.sql, then supabase/tests.sql.
  3. Add two users (admin@shop.local and boss@shop.local) with strong passwords,
     then run supabase/make-owner.sql.
  4. Put the project's URL and publishable key in app/config.js, and replace
     YOUR-PROJECT in app/_headers.
  5. Host the app/ folder on any static host, such as Cloudflare.

HOW TO REMOVE IT
  Delete the hosting project, the Supabase project and this folder.
