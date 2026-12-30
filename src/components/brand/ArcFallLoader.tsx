// ArcFall glyph (Prizma A: an A with a cut-out inner triangle) used as a loading indicator: a faded
// A that fills with the accent colour from left to right. Same geometry as assets/brand/arcfall-glyph.svg.
export const ARCFALL_GLYPH_PATH =
  "M256 64L432 432H334L298 352H214L178 432H80L256 64ZM256 296L216 206H296L256 296Z";

function Glyph({ size, className }: { size: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      aria-hidden="true"
      className={`absolute inset-0 ${className ?? ""}`}
    >
      <path
        fillRule="evenodd"
        d={ARCFALL_GLYPH_PATH}
        fill="currentColor"
      />
    </svg>
  );
}

// The glyph alone, without the tile of assets/brand/arcfall-logo.svg (used in the header).
export function ArcFallGlyph({ size = 18, label, className }: { size?: number; label?: string; className?: string }) {
  return (
    <span
      className={`relative inline-block shrink-0 ${className ?? ""}`}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
    >
      <Glyph size={size} />
    </span>
  );
}

interface ArcFallLoaderProps {
  size?: number;
  label?: string;
}

export function ArcFallLoader({ size = 30, label }: ArcFallLoaderProps) {
  return (
    <span
      className="relative inline-block shrink-0"
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
    >
      <Glyph size={size} className="text-[var(--line-strong)]" />
      <Glyph size={size} className="arcfall-loader-fill text-[var(--accent)]" />
    </span>
  );
}
