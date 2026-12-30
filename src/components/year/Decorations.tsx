import { selectApp, useSettingsStore } from "../../features/settings/useSettingsStore";
import { useDayDecor } from "../../features/decor/useDayDecor";
import { Snowfall } from "./Snowfall";
import { SnowmanTooltip } from "./SnowmanTooltip";
import { formatDecorText } from "../decor/decorText";
import { useI18n } from "../../hooks/useI18n";
import { WinterLanders } from "../decor/winter/WinterLanders";

/**
 * Seasonal decorations. "Decorations" off removes them; "reduce motion" (the app's or the system's) stops the falling snow
 * (constant movement) but keeps the still snowman. Nothing is drawn before the settings load, so
 * a user who turned them off never sees them flash on at start. `hideSnowman` takes the snowman
 * away while the profile menu is open: it stands above the footer and would cover the menu's +.
 * Only winter days show them, and only with their own setting on (`decor.snowfall`: December–February,
 * not a "no snow" day).
 */
export function Decorations({ hideSnowman = false }: { hideSnowman?: boolean }) {
  const app = useSettingsStore(selectApp);
  const decor = useDayDecor();
  const { t } = useI18n();
  // Null = settings not loaded or the master switch off; snowfall = a winter day, its setting on.
  if (!app || !decor || !decor.snowfall) return null;
  return (
    <>
      {decor.motion && <Snowfall config={{ wind: -1, speed: 1.5 }} />}
      {decor.motion && <WinterLanders />}
      {!hideSnowman && (
        <SnowmanTooltip
          jumpEnabled={false}
          popEnabled={false}
          fixedMessage={decor.snowman ? formatDecorText(t, decor.snowman) : undefined}
        />
      )}
    </>
  );
}
