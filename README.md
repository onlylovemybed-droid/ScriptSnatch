# ScriptSnatch

Turn YouTube videos into SEO-optimized articles. Paste a YouTube link, and the app fetches the
video's transcript and has Google Gemini rewrite it as a structured article.

**Stack:** Next.js 14 (App Router) · Supabase Postgres via Prisma · Kinde (login) · Google Gemini ·
Stripe (optional, off by default)

## How it works

- `app/api/article/route.ts`: fetches the transcript (`youtube-transcript`) and calls Gemini
  (`gemini-flash-lite-latest`, with Lite fallbacks) to write the article.
- `app/components/CreateArticle.tsx`: saves the article to the database for the signed-in user.
- `prisma/schema.prisma`: `User`, `Article` and `Subscription` tables.
- Stripe is skipped when `STRIPE_SECRET_KEY` is empty: the billing page shows "Billing disabled"
  and each user can create up to 50 articles.

## Run locally

1. Copy `.env.example` to `.env` and fill it in. The file explains where each value comes from:
   - **Supabase:** project → **Connect** → **ORMs** → **Prisma** (`DATABASE_URL`, `DIRECT_URL`)
   - **Kinde:** Settings → Applications → your app → **Details** (client ID, secret, domain)
   - **Gemini:** https://aistudio.google.com/apikey
2. In Kinde, under your app's **Callback URLs**, add:
   - Allowed callback URL: `http://localhost:3000/api/auth/kinde_callback`
   - Allowed logout redirect URL: `http://localhost:3000`
3. Install, create the tables, and start the app:

   ```bash
   npm install
   npx prisma db push
   npm run dev
   ```

4. Open http://localhost:3000.

## Deploy to Vercel

1. On https://vercel.com/new, import this GitHub repo. The framework is detected as Next.js; keep
   the default build settings.
2. Before clicking **Deploy**, open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | same as `.env` |
   | `DIRECT_URL` | same as `.env` |
   | `KINDE_CLIENT_ID` | same as `.env` |
   | `KINDE_CLIENT_SECRET` | same as `.env` |
   | `KINDE_ISSUER_URL` | same as `.env` |
   | `KINDE_SITE_URL` | `https://YOUR-APP.vercel.app` |
   | `KINDE_POST_LOGOUT_REDIRECT_URL` | `https://YOUR-APP.vercel.app` |
   | `KINDE_POST_LOGIN_REDIRECT_URL` | `https://YOUR-APP.vercel.app/dashboard` |
   | `GEMINI_API_KEY` | same as `.env` |

   Leave the Stripe variables out. If you don't know the final URL yet, deploy once, copy the
   domain Vercel gives you, update the three `KINDE_*_URL` values, and redeploy
   (Deployments → ⋯ → Redeploy).
3. In Kinde, add the production URLs next to the localhost ones:
   - Allowed callback URL: `https://YOUR-APP.vercel.app/api/auth/kinde_callback`
   - Allowed logout redirect URL: `https://YOUR-APP.vercel.app`
4. Open the site, sign in, and generate an article.

The database tables only need to be created once (`npx prisma db push`). Vercel runs
`prisma generate` automatically during the build.

## Notes

- Free-tier Supabase projects pause after about a week without traffic. If the site errors after
  a break, open the Supabase dashboard and click **Restore**.
- YouTube sometimes blocks transcript requests from cloud servers. If articles work locally but
  fail on Vercel with "transcript not available", that is the cause.
