import { useI18n } from "../../hooks/useI18n";
import type { PauseChoice } from "../../features/follow/types";
import { DropdownMenu } from "../ui/DropdownMenu";

const CHOICES: Array<{ key: string; choice: PauseChoice }> = [
  { key: "d1", choice: { days: 1 } },
  { key: "d3", choice: { days: 3 } },
  { key: "w1", choice: { days: 7 } },
  { key: "d10", choice: { days: 10 } },
  { key: "untilResumed", choice: "untilResumed" }
];

interface Props {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement>;
  onClose: () => void;
  onPick: (choice: PauseChoice) => void;
}

/** How long to pause a channel: 1 day / 3 days / 1 week / 10 days / until resumed. */
export function PauseMenu({ open, anchorRef, onClose, onPick }: Props) {
  const { t } = useI18n();
  return (
    <DropdownMenu
      open={open}
      anchorRef={anchorRef}
      onClose={onClose}
      items={CHOICES.map(({ key, choice }) => ({ key, label: t(`follow.pauseFor.${key}`), onSelect: () => onPick(choice) }))}
    />
  );
}
