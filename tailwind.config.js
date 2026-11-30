/** @type {import('tailwindcss').Config} */
// tailwind.css is prebuilt from the classes used in these files (npm run build:css). No Tailwind CDN at run time,
// so the page is styled with no signal and in the store app.
module.exports = {
  content: ['./StewardsApi/wwwroot/StewardsApp.html', './StewardsApi/wwwroot/app.js', './StewardsApi/wwwroot/evo-*.js'],
  theme: { extend: {} },
  plugins: []
};
