import { AUTHOR_NAME, PROJECT_LINKS } from "../../config/projectLinks";
import { useI18n } from "../../hooks/useI18n";

/** "Made with ❤️ in Türkiye by mergenworks", the name linking to the author's GitHub profile. */
export function Credit({ className, linkClassName }: { className?: string; linkClassName?: string }) {
  const { t } = useI18n();
  const [before, after = ""] = t("credit.madeBy").split("{name}");
  return (
    <div className={className}>
      {before}
      <a href={PROJECT_LINKS.author} target="_blank" rel="noreferrer" className={linkClassName}>
        {AUTHOR_NAME}
      </a>
      {after}
    </div>
  );
}
