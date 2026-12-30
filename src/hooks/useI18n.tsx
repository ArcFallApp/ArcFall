import { useMemo, ReactNode } from "react";
import { translations, Language } from "../i18n/translations";
import { useMenuStore } from "../store/useMenu";

export type TFunction = (key: string, fallback?: string) => string;
type RichOptions = { values?: Record<string, string | number>; fallback?: string };
type RichFn = (key: string, options?: RichOptions) => string;
type RichReactFn = (key: string, options?: RichOptions) => ReactNode;

const interpolate = (template: string, values: Record<string, string | number> = {}) =>
  template.replace(/\{([^}]+)\}/g, (_, k) => (values[k] != null ? String(values[k]) : `{${k}}`));

type Node = { tag?: string; children: Array<Node | string> };
const allowedTags = new Set(["accent", "strong", "code", "br"]);

const renderTag = (tag: string, children: ReactNode[]) => {
  switch (tag) {
    case "accent":
      return <span className="text-[var(--accent)]">{children}</span>;
    case "strong":
      return <strong className="font-semibold text-white">{children}</strong>;
    case "code":
      return <code className="px-1.5 py-[1px] rounded bg-white/10 text-[12px]">{children}</code>;
    case "br":
      return <br />
    default:
      return <>{children}</>;
  }
};

const parseRichText = (input: string): ReactNode[] => {
  const root: Node = { children: [] };
  const stack: Node[] = [root];
  // const regex = /<\/?([a-zA-Z]+)>/g;
  const regex = /<\/?([a-zA-Z]+)(\s*\/?)>/g;
  let lastIndex = 0;

  const pushText = (text: string) => {
    if (text) stack[stack.length - 1].children.push(text);
  };

  let match: RegExpExecArray | null;
  // while ((match = regex.exec(input)) !== null) {
  //   const [full, tag] = match;
  //   const isClosing = full.startsWith("</");
  //   const textBefore = input.slice(lastIndex, match.index);
  //   pushText(textBefore);
  //   lastIndex = match.index + full.length;

  //   if (!allowedTags.has(tag)) {
  //     pushText(full);
  //     continue;
  //   }

  //   if (!isClosing) {
  //     const node: Node = { tag, children: [] };
  //     stack[stack.length - 1].children.push(node);
  //     stack.push(node);
  //   } else {
  //     if (stack.length > 1 && stack[stack.length - 1].tag === tag) {
  //       stack.pop();
  //     } else {
  //       pushText(full);
  //     }
  //   }
  // }
  while ((match = regex.exec(input)) !== null) {
    const [full, tag, selfClosing] = match;
    const isClosing = full.startsWith("</");
    const isSelfClosing = tag === "br" || selfClosing?.includes("/");

    const textBefore = input.slice(lastIndex, match.index);
    pushText(textBefore);
    lastIndex = match.index + full.length;

    if (!allowedTags.has(tag)) {
      pushText(full);
      continue;
    }

    // ✅ SELF-CLOSING TAG
    if (isSelfClosing) {
      stack[stack.length - 1].children.push({
        tag,
        children: []
      });
      continue;
    }

    // ✅ OPEN TAG
    if (!isClosing) {
      const node: Node = { tag, children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    }
    // ✅ CLOSE TAG
    else {
      if (stack.length > 1 && stack[stack.length - 1].tag === tag) {
        stack.pop();
      } else {
        pushText(full);
      }
    }
  }

  pushText(input.slice(lastIndex));

  const renderNode = (node: Node | string): ReactNode => {
    if (typeof node === "string") return node;
    const children = node.children.map(renderNode);
    if (!node.tag) return <>{children}</>;
    return renderTag(node.tag, Array.isArray(children) ? children : [children]);
  };

  // return root.children.map(renderNode);
  return root.children.map((node, i) => (
    <span key={i}>{renderNode(node)}</span>
  ));

};

type TranslationWithRich = TFunction & { rich?: RichReactFn };

export function useI18n(): { t: TranslationWithRich; rich: RichFn; tRich: RichReactFn; lang: Language } {
  const lang = useMenuStore(state => state.language as Language);

  const t = useMemo<TFunction>(
    () => (key: string, fallback?: string) => {
      const dict = translations[lang] || translations.english;
      return dict[key] ?? fallback ?? key;
    },
    [lang]
  );

  const rich = useMemo<RichFn>(
    () => (key: string, options?: RichOptions) => {
      const { values = {}, fallback } = options || {};
      const raw = t(key, fallback);
      return interpolate(raw, values);
    },
    [t]
  );

  const tRich = useMemo<RichReactFn>(
    () => (key: string, options?: RichOptions) => {
      const { values = {}, fallback } = options || {};
      const raw = t(key, fallback);
      const interpolated = interpolate(raw, values);
      const nodes = parseRichText(interpolated);
      return nodes.length === 1 ? nodes[0] : nodes;
    },
    [t]
  );

  const tWithRich = useMemo(() => {
    const fn = t as TranslationWithRich;
    fn.rich = tRich;
    return fn;
  }, [t, tRich]);

  return { t: tWithRich, rich, tRich, lang };
}
