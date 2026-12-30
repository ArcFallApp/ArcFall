// What the user picked on the welcome and options screens.
import { COMPONENT_ORDER, type ComponentKey, type Context } from "./api";

export interface Choices {
  dir: string;
  desktop: boolean;
  startMenu: boolean;
  autostart: boolean;
  /** Selected tools, always in install order. */
  components: ComponentKey[];
}

export function initialChoices(ctx: Context): Choices {
  return {
    dir: ctx.default_dir,
    desktop: true,
    startMenu: true,
    autostart: false,
    components: COMPONENT_ORDER.filter((k) => ctx.missing_components.includes(k)),
  };
}

/** Adds or removes one tool, keeping install order. */
export function withComponent(list: ComponentKey[], key: ComponentKey, on: boolean): ComponentKey[] {
  return COMPONENT_ORDER.filter((k) => (k === key ? on : list.includes(k)));
}

export function missingMb(ctx: Context): number {
  return ctx.missing_components.reduce((sum, k) => sum + (ctx.component_mb[k] ?? 0), 0);
}
