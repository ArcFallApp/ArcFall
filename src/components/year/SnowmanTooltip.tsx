import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useI18n } from "../../hooks/useI18n";
interface SnowmanTooltipProps {
  jumpEnabled?: boolean;              // ⛄ zıplama efekti
  popEnabled?: boolean;               // 🎁 tooltip scale efekti
  messageChangeOnClick?: boolean;     // ✨ tıklayınca mesaj değişimi
  fixedMessage?: string;              // a day's one message (New Year) instead of the random ones
}

export function SnowmanTooltip({
  jumpEnabled = true,
  popEnabled = true,
  messageChangeOnClick = true,
  fixedMessage,
}: SnowmanTooltipProps) {
  const { t } = useI18n();
  const count = Number(t("snowfall.messages.count"));

  const messages = Array.from({ length: count }, (_, i) =>
    t(`snowfall.messages.${i + 1}`)
  );

  const [open, setOpen] = useState(false);

  const [pop, setPop] = useState(false);
  const [popLocked, setPopLocked] = useState(false);

  const [jump, setJump] = useState(false);
  const [jumpLocked, setJumpLocked] = useState(false);

  const [messageIndex, setMessageIndex] = useState<number | null>(null);
  const message = fixedMessage ?? (messageIndex !== null ? messages[messageIndex] ?? null : null);

  // const messages = [
  //   t("snowfall.messages.1"),
  //   t("snowfall.messages.2"),
  //   t("snowfall.messages.3"),
  //   t("snowfall.messages.4"),
  //   t("snowfall.messages.5"),
  //   t("snowfall.messages.6"),
  //   t("snowfall.messages.7"),
  //   t("snowfall.messages.8"),
  //   t("snowfall.messages.9"),
  //   t("snowfall.messages.10"),
  //   t("snowfall.messages.11"),
  //   t("snowfall.messages.12"),
  //   t("snowfall.messages.13"),
  //   t("snowfall.messages.14"),
  //   t("snowfall.messages.15"),
  //   t("snowfall.messages.16"),
  //   t("snowfall.messages.17"),
  //   t("snowfall.messages.18"),
  //   t("snowfall.messages.19"),
  //   t("snowfall.messages.20")
  // ];

  // Yeni mesaj seç
  const updateMessage = () => {
    if (!messageChangeOnClick) return; // 👈 Mesaj değiştirme modu kapalıysa dokunma
    setMessageIndex(Math.floor(Math.random() * messages.length));
  };

  // Tooltip açılınca tek seferlik mesaj seç
  const openTooltip = () => {
    setOpen(true);

    if (messageIndex === null) {
      setMessageIndex(Math.floor(Math.random() * messages.length));
    }
  };

  const closeTooltip = () => {
    setOpen(false);
  };

  // Pop animasyonu
  const triggerPop = () => {
    if (!popEnabled) return; // 👈 Pop kapalıysa çalışmaz
    if (popLocked) return;

    setPopLocked(true);
    setPop(true);

    setTimeout(() => setPop(false), 220);
    setTimeout(() => setPopLocked(false), 260);
  };

  // Zıplama animasyonu
  const triggerJump = () => {
    if (!jumpEnabled) return; // 👈 Zıplama kapalıysa çalışmaz
    if (jumpLocked) return;

    setJumpLocked(true);
    setJump(true);

    setTimeout(() => setJump(false), 350);
    setTimeout(() => setJumpLocked(false), 450);
  };

  return (
    // bottom-10 = the footer's height (FooterStatus h-10): the snowman stands on the footer's top
    // line instead of covering the profile button below it.
    <div
      className="fixed bottom-10 right-6 z-[9999] cursor-pointer select-none"
      onMouseEnter={openTooltip}
      onMouseLeave={closeTooltip}
      onClick={() => {
        triggerJump();
        triggerPop();
        updateMessage();
      }}
    >
      {/* Kardan adam */}
      <motion.div
        animate={{
          rotate: open ? 5 : 0,
          y: jumpEnabled && jump ? -18 : 0,
        }}
        transition={{
          rotate: { type: "spring", stiffness: 150, damping: 10 },
          y: jumpEnabled
            ? { type: "spring", stiffness: 260, damping: 12 }
            : undefined,
        }}
        className="text-5xl"
      >
        ⛄
      </motion.div>

      {/* Tooltip */}
      <AnimatePresence>
        {open && message && (
          <motion.div
            key={messageIndex}
            initial={{ opacity: 0, y: 8, scale: 0.95 }}
            animate={{
              opacity: 1,
              y: 0,
              scale: popEnabled && pop ? 1.15 : 1.0, // 👈 Modüler pop animasyonu
            }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="
              absolute bottom-full mb-3 right-0
              bg-white text-black px-3 py-2 rounded-lg shadow-xl
              text-sm whitespace-nowrap
            "
          >
            {message}

            <div
              className="
                absolute -bottom-2 right-3
                w-0 h-0
                border-l-8 border-r-8 border-t-8 border-transparent
                border-t-white
              "
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
