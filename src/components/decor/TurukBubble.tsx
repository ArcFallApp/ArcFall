/** The bubble over Türük on a special day: the day's name, under it a small grey line. Takes no clicks.
 * `id` lets the image point at it with aria-describedby, so screen readers hear the day. */
export function TurukBubble({ id, name, sub, open, extra }: { id: string; name: string; sub: string; open: boolean; extra?: string }) {
  return (
    <div
      id={id}
      data-turuk-bubble
      data-open={open}
      role="tooltip"
      aria-hidden={!open}
      className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-center pointer-events-none z-10"
      style={{
        bottom: "calc(100% + 6px)",
        background: "#f4f2ee",
        color: "#111",
        font: "12px/1.3 system-ui, sans-serif",
        padding: "6px 10px",
        borderRadius: 8,
        boxShadow: "0 6px 18px rgba(0,0,0,.4)",
        opacity: open ? 1 : 0,
        transition: "opacity .18s ease"
      }}
    >
      <div>{name}</div>
      <div style={{ color: "#6b6660", fontSize: 11, marginTop: 2, letterSpacing: ".03em" }}>{sub}</div>
      {extra && (
        <div
          style={{
            marginTop: 6,
            paddingTop: 5,
            borderTop: "1px solid #dcd7d0",
            color: "#1a7d93",
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: ".02em"
          }}
        >
          {extra}
        </div>
      )}
    </div>
  );
}
