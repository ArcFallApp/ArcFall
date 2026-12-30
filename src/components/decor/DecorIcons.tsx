import type { GreetIcon } from "../../features/decor/dayDecor";

/** The small marks beside a greeting, drawn as in the approved trials. */
export function DecorIcon({ icon }: { icon: GreetIcon }) {
  switch (icon) {
    case "moonStar":
      return (
        <svg data-icon="moonStar" width="20" height="17" viewBox="0 0 24 20" style={{ flex: "none" }} aria-hidden="true">
          <circle cx="8" cy="10" r="6.5" fill="#e30a17" />
          <circle cx="10.025" cy="10" r="5.2" fill="var(--bg-root)" />
          <polygon fill="#e30a17" transform="rotate(-18 15.38 10)" points="15.38,6.75 16.10,9.00 18.47,9.00 16.55,10.38 17.29,12.63 15.38,11.23 13.46,12.63 14.20,10.38 12.28,9.00 14.65,9.00" />
        </svg>
      );
    case "ribbon":
      return (
        <svg data-icon="ribbon" width="13" height="19" viewBox="0 0 13 19" style={{ flex: "none" }} aria-hidden="true">
          <path d="M3.2 18 L8.2 7.4 C10 3.4 8.6 1 6.5 1 C4.4 1 3 3.4 4.8 7.4 L9.8 18" fill="none" stroke="#8d8780" strokeWidth="2.3" />
        </svg>
      );
    case "tulip":
      return (
        <svg data-icon="tulip" width="16" height="20" viewBox="0 0 16 20" style={{ flex: "none" }} aria-hidden="true">
          <path d="M8 10 V19" stroke="#6f9a63" strokeWidth="1.4" />
          <path d="M8 16 C5 14.5 3.6 12.5 3.4 10.8 C5.6 11.6 7.2 13.4 8 16Z" fill="#6f9a63" />
          <path d="M3.4 3.2 L5.6 5.6 L8 1.6 L10.4 5.6 L12.6 3.2 C13.4 7.6 11.6 10.8 8 10.8 C4.4 10.8 2.6 7.6 3.4 3.2Z" fill="#d9483b" />
          <path d="M8 1.6 L8 10.6" stroke="#a8302a" strokeWidth=".7" opacity=".6" />
        </svg>
      );
    case "rose":
      return (
        <svg data-icon="rose" width="16" height="20" viewBox="0 0 16 20" style={{ flex: "none" }} aria-hidden="true">
          <path d="M8 10.5 V19.5" stroke="#6f9a63" strokeWidth="1.4" />
          <path d="M8 15.5 C10.4 13.6 12.6 14 13.6 15 C11.6 16.4 9.6 16.4 8 15.5Z" fill="#6f9a63" />
          <path d="M8 1.2 C11.8 2.6 12.6 6.8 8 10.6 C3.4 6.8 4.2 2.6 8 1.2Z" fill="#c9566f" />
          <path d="M8 1.2 C6.4 3.4 6.6 6.4 8.6 8.4 M9.4 2 C10.6 4 10.2 6.4 8.6 8.4" fill="none" stroke="#9c3a52" strokeWidth=".8" />
          <path d="M8 10.6 L4.8 8.4 L6.6 10.8 Z M8 10.6 L11.2 8.4 L9.4 10.8 Z" fill="#6f9a63" />
          <path d="M8 12.6 L4.6 13.6 M8 12.6 L5.6 15.8" stroke="#e30a17" strokeWidth="1.1" strokeLinecap="round" />
        </svg>
      );
    case "spark":
      return (
        <svg data-icon="spark" width="18" height="18" viewBox="0 0 18 18" style={{ flex: "none" }} aria-hidden="true">
          <path d="M9 1 C9.6 6 12 8.4 17 9 C12 9.6 9.6 12 9 17 C8.4 12 6 9.6 1 9 C6 8.4 8.4 6 9 1Z" fill="#e0b85a" />
          <circle cx="15" cy="3.2" r="1.1" fill="#e0b85a" opacity=".7" />
        </svg>
      );
    case "gokturk":
      // "Türük" in Old Turkic letters, right to left, the same in every language.
      return (
        <span
          data-icon="gokturk"
          aria-hidden="true"
          style={{ font: "16px 'Segoe UI Historic'", color: "#c9a55a", letterSpacing: ".06em", direction: "rtl", unicodeBidi: "bidi-override", flex: "none" }}
        >
          𐱅𐰇𐰼𐰰
        </span>
      );
  }
}
