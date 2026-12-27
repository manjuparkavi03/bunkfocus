# BunkFocus

Offline-first PWA for Infosys Specialist Programmer / Digital Specialist Engineer prep.
React + Vite + Tailwind CSS 3. No backend, no external APIs. All data stays in localStorage.

Tabs: Focus (countdown, Pomodoro, micro-goal, brown noise + rain) | 14-Day Plan | Java Cheat-Sheet | Quick Drill | Streak

## Run locally

    npm install
    npm run dev          # http://localhost:5173

The service worker only registers in a production build, so test PWA/offline behaviour with:

    npm run build
    npm run preview      # open the printed URL (use your LAN IP on a phone)

## Deploy to Vercel

Option A, dashboard (easiest):
1. Push this folder to a GitHub repo.
2. vercel.com > Add New > Project > import the repo.
3. Framework preset: Vite. Build command: `npm run build`. Output directory: `dist`. Deploy.

Option B, CLI:

    npm i -g vercel
    vercel --prod

`vercel.json` already sends `Cache-Control: no-cache` for `sw.js` so updates reach phones quickly.
After each redeploy, bump `CACHE = 'bunkfocus-v1'` in `public/sw.js` (v2, v3...) so old files are cleared.

## Install on a phone (Add to Home Screen)

Android (Chrome): open your Vercel URL > menu (three dots) > "Install app" or "Add to Home screen".
iPhone/iPad (Safari only): open the URL > Share button > "Add to Home Screen" > Add.

Open it once while online. After that it loads offline.

## PWA files

- `index.html`: viewport-fit=cover, theme-color, apple-mobile-web-app-* meta tags, manifest + icon links
- `public/manifest.webmanifest`: name, standalone display, colours, 192/512/maskable icons
- `public/sw.js`: precaches the app shell and hashed assets, network-first for pages, cache-first for assets
- `public/icons/*`, `public/icon.svg`: app icons
- `src/main.jsx`: registers the service worker in production builds

## Change the dates

Top of `src/App.jsx`:

    const EXAM  = new Date(2027, 0, 10, 0, 0, 0);  // countdown target (month is 0-based)
    const START = new Date(2026, 11, 28);          // day 1 of the plan
    const STREAK_MIN = 25;                         // focus minutes that light a streak day

## Notes

- iOS may pause generated audio when the screen locks. "Keep the screen on" is on by default while the timer runs.
- Clearing site data in the browser erases your progress. There is no cloud backup.
