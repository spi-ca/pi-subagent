import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { safeUiText, truncateUiRow } from "./native-ui.js";

/** Local viewport only. Never focus, attach, send keys or insert screen text into the transcript. */
export async function showScreenPreview(ui: Pick<ExtensionUIContext, "custom">, title: string, initial: string,
  refresh?: () => Promise<string | undefined>) {
  await ui.custom<void>((tui, theme, keys, done) => {
    let lines = safeUiText(initial).trimEnd().split("\n");
    let top = 0, left = 0, height = 1, width = 1;
    let closed = false, loading = false;
    const reload = async () => {
      if (loading || !refresh || closed) return;
      loading = true;
      tui.requestRender();
      const text = await refresh().catch(() => undefined);
      if (closed) return;
      loading = false;
      lines = text === undefined ? ["Screen unavailable · close and select again"] : safeUiText(text).trimEnd().split("\n");
      if (text === undefined) top = left = 0;
      tui.requestRender();
    };
    return {
      invalidate() {},
      dispose() { closed = true; lines = []; },
      render(columns) {
        if (columns < 1) return [];
        width = columns;
        height = Math.max(1, Math.floor(tui.terminal.rows * 0.85) - 2);
        top = Math.min(top, Math.max(0, lines.length - height));
        const page = lines.slice(top, top + height);
        left = Math.min(left, Math.max(0, ...page.map(line => visibleWidth(line) - width)));
        const hint = `Esc back · ${refresh ? loading ? "Refreshing… · " : "r refresh · " : ""}↑↓ scroll · ←→ pan · ${top + 1}–${top + page.length}/${lines.length}`;
        return [theme.fg("accent", truncateUiRow(title, width)),
          ...page.map(line => sliceByColumn(line, left, width, true)),
          theme.fg("dim", truncateUiRow(hint, width))];
      },
      handleInput(data) {
        if (closed) return;
        if (keys.matches(data, "tui.select.cancel")) { closed = true; done(); return; }
        if (matchesKey(data, "r")) { void reload(); return; }
        if (keys.matches(data, "tui.select.up")) top = Math.max(0, top - 1);
        else if (keys.matches(data, "tui.select.down")) top++;
        else if (keys.matches(data, "tui.select.pageUp")) top = Math.max(0, top - height);
        else if (keys.matches(data, "tui.select.pageDown")) top += height;
        else if (matchesKey(data, "left")) left = Math.max(0, left - Math.max(1, Math.floor(width / 2)));
        else if (matchesKey(data, "right")) left += Math.max(1, Math.floor(width / 2));
        else return;
        tui.requestRender();
      },
    };
  }, { overlay: true, overlayOptions: { width: "94%", maxHeight: "90%" } });
}
