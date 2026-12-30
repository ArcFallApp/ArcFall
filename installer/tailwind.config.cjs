// The app's theme, scanned over the installer UI and the shared brand components.
const path = require("node:path");
const base = require("../tailwind.config.cjs");

module.exports = {
  ...base,
  content: [
    path.join(__dirname, "ui/**/*.{ts,tsx,html}"),
    path.join(__dirname, "../src/components/brand/**/*.tsx"),
  ],
};
