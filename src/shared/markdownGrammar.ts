/**
 * highlight.js's Markdown grammar without its indented-code-block rule. That rule colours
 * any line starting with 4 spaces or a tab as code, through to the next blank line, so a
 * wrapped list item (`- Mark law parameters …\n    lemmas.`) greys out the rest of the
 * paragraph. Fenced code still colours. Registered on the terminal viewer's lowlight and
 * on the web view's.
 */
import { common } from "lowlight";

type LanguageFn = NonNullable<(typeof common)["markdown"]>;
type Mode = { className?: string; variants?: Array<{ begin?: unknown }> };

const INDENTED = "(?=^( {4}|\\t))";

export const markdown: LanguageFn = (hljs) => {
  const lang = common.markdown!(hljs);
  for (const mode of (lang.contains ?? []) as Array<Mode>) {
    if (mode.className === "code" && mode.variants) mode.variants = mode.variants.filter((v) => v.begin !== INDENTED);
  }
  return lang;
};
