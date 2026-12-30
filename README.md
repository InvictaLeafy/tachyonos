# Tachyon: deploy to Vercel
1. Put your image next to index.html, named `agnes.png` (wallpaper, clicker, rain).
2. Import this folder into Vercel (GitHub repo, or run `npx vercel`). Framework preset: Other.
3. In the Vercel project: Storage / Marketplace, add Upstash Redis and connect it.
4. Settings, Environment Variables: add `OWNER_PASSWORD` (long and private).
5. Redeploy. Then sign up as username `agnes` with that password to become Owner.

The chat needs the deployed API, so opening index.html by itself will not work.
