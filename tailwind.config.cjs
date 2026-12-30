/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      // Every colour comes from the variables in src/theme.css.
      colors: {
        surface: {
          DEFAULT: "rgb(var(--bg-deep-rgb) / <alpha-value>)",
          raised: "var(--bg-field)",
          sunken: "rgb(var(--bg-deep-rgb) / <alpha-value>)",
        },
        accent: {
          DEFAULT: "rgb(var(--accent-rgb) / <alpha-value>)",
          soft: "var(--accent-text)",
        },
        info: "rgb(var(--info-rgb) / <alpha-value>)",
        success: "rgb(var(--ok-rgb) / <alpha-value>)",
        warn: "rgb(var(--warn-rgb) / <alpha-value>)",
        danger: "rgb(var(--err-text-rgb) / <alpha-value>)",
        gray: {
          100: "rgb(var(--gray-100) / <alpha-value>)",
          200: "rgb(var(--gray-200) / <alpha-value>)",
          300: "rgb(var(--gray-300) / <alpha-value>)",
          400: "rgb(var(--gray-400) / <alpha-value>)",
          500: "rgb(var(--gray-500) / <alpha-value>)",
          600: "rgb(var(--gray-600) / <alpha-value>)",
        },
        zinc: {
          100: "rgb(var(--zinc-100) / <alpha-value>)",
          300: "rgb(var(--zinc-300) / <alpha-value>)",
          400: "rgb(var(--zinc-400) / <alpha-value>)",
          800: "rgb(var(--zinc-800) / <alpha-value>)",
          900: "rgb(var(--zinc-900) / <alpha-value>)",
          950: "rgb(var(--zinc-950) / <alpha-value>)",
        },
      },
      boxShadow: {
        glow: "0 0 0 1px rgb(var(--accent-rgb) / 0.2), 0 20px 60px rgba(0,0,0,0.35)",
      },
      keyframes: {
        arcfallBounce: {
          "0%": { transform: "translateY(0)" },
          "35%": { transform: "translateY(-4px)" },
          "70%": { transform: "translateY(2px)" },
          "100%": { transform: "translateY(0)" },
        },
      },
      animation: {
        arcfallBounce: "arcfallBounce 0.26s cubic-bezier(.32,1.4,.48,1)",
      },
    },
  },
  plugins: [],
};
