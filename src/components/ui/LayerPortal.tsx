import { PropsWithChildren, useMemo } from "react";
import { createPortal } from "react-dom";

type Props = PropsWithChildren<{
  containerId?: string;
}>;

export function LayerPortal({ children, containerId = "arcfall-portal-root" }: Props) {
  const container = useMemo(() => {
    let el = document.getElementById(containerId);
    if (!el) {
      el = document.createElement("div");
      el.id = containerId;
      document.body.appendChild(el);
    }
    return el;
  }, [containerId]);

  return createPortal(children, container);
}
