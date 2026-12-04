import {
  resolveSidebarRowLayout,
  type SidebarRowLayout,
  type SidebarRowToken,
  type StoredSidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";

export * from "@t3tools/client-runtime/thread-row-layout";

const SHARED_TEXT_CLASS_NAME = "min-w-0 max-w-max basis-0 grow-[100]";

/**
 * Text items split a crowded line evenly and give back what they don't need, so a short branch
 * keeps its full width beside a long project name. Spacers get only what the text leaves over.
 */
export function sidebarRowItemFlexClassName(token: SidebarRowToken, titleStretches: boolean) {
  switch (token.id) {
    case "spacer":
      return "min-w-0 flex-1";
    case "title":
      // A crowded line still leaves the title a few characters.
      return titleStretches
        ? "min-w-12 basis-0 grow-[100]"
        : "min-w-12 max-w-max basis-0 grow-[100]";
    case "projectName":
      return SHARED_TEXT_CLASS_NAME;
    case "branch":
    case "environment":
      return token.form === "compact" ? "shrink-0" : SHARED_TEXT_CLASS_NAME;
    default:
      return "shrink-0";
  }
}

const resolvedRowLayouts = new WeakMap<object, SidebarRowLayout>();

/**
 * FORK: {@link resolveSidebarRowLayout}, cached per stored layout object, so one setting value
 * always gives the same layout object. `Sidebar.tsx` builds its rows inside an inline function,
 * where the React Compiler cannot memoize the layout, and a fresh object re-renders every row.
 */
export function sidebarRowLayoutFor(stored: StoredSidebarRowLayout): SidebarRowLayout {
  const cached = resolvedRowLayouts.get(stored);
  if (cached !== undefined) return cached;
  const layout = resolveSidebarRowLayout(stored);
  resolvedRowLayouts.set(stored, layout);
  return layout;
}
