import { getSelectListTheme, keyHint, rawKeyHint, type ExtensionUIContext, type Theme } from "@earendil-works/pi-coding-agent";
import { SelectList, matchesKey, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { safeUiText, truncateUiRow } from "./native-ui.js";

// Pi overlays replace only the cells they render. Pad by display cells, not JS length.
const innerWidth = (columns: number) => Math.max(1, columns - 4);
function frame(theme: Theme, columns: number, title: string, lines: string[], hint: string) {
  if (columns < 1) return [];
  if (columns < 6) return lines.map(line => truncateUiRow(line, columns));
  const width = innerWidth(columns);
  const border = (value: string) => theme.fg("border", value);
  const rule = (left: string, text: string, right: string) => {
    const label = truncateUiRow(text, width);
    return border(left) + " " + label + " " + border("─".repeat(width - visibleWidth(label)) + right);
  };
  return [rule("╭", theme.fg("accent", theme.bold(title)), "╮"), ...lines.map(line => {
    const clipped = truncateUiRow(line, width);
    return border("│") + " " + clipped + " ".repeat(width - visibleWidth(clipped) + 1) + border("│");
  }), rule("╰", hint, "╯")];
}

export function selectSubagent(ui: Pick<ExtensionUIContext, "custom" | "select" | "getToolsExpanded" | "setToolsExpanded">, title: string, labels: string[]) {
  if (typeof ui.custom !== "function" || !labels.length) return ui.select(title, labels);
  return ui.custom<string | undefined>((tui, theme, keys, done) => {
    const items = labels.map((label, index) => ({ label, value: String(index) }));
    let list: SelectList, capacity = 0;
    function resize() {
      const rows = Math.max(1, Math.min(10, Math.floor(tui.terminal.rows * 0.85) - 3));
      if (capacity === rows) return;
      capacity = rows;
      const selected = list?.getSelectedItem();
      list = new SelectList(items, rows, getSelectListTheme());
      if (selected) list.setSelectedIndex(Number(selected.value));
      list.onSelect = item => done(labels[Number(item.value)]);
      list.onCancel = () => done(undefined);
    }
    resize();
    return {
      invalidate() { list.invalidate(); },
      handleInput(data) {
        if (keys.matches(data, "app.tools.expand")) {
          ui.setToolsExpanded(!ui.getToolsExpanded());
        } else if (data === "j" || data === "k") {
          list.setSelectedIndex(Number(list.getSelectedItem()?.value ?? 0) + (data === "j" ? 1 : -1));
        } else list.handleInput(data);
        tui.requestRender();
      },
      handleMouse(event) {
        if (event.y < 1 || event.y >= event.height - 1 || event.x < 2 || event.x >= event.width - 2) return;
        return list.handleMouse?.({ ...event, x: event.x - 2, y: event.y - 1, width: innerWidth(event.width), height: event.height - 2 });
      },
      render(columns) {
        resize();
        const hint = [rawKeyHint("↑↓", "navigate"), keyHint("tui.select.confirm", "select"), keyHint("tui.select.cancel", "cancel")].join("  ");
        return frame(theme, columns, title, list.render(Math.max(6, innerWidth(columns))), hint);
      },
    };
  }, {
    overlay: true, blocked: { kind: "question", message: title },
    overlayOptions: {
      width: Math.min(100, Math.max(56, visibleWidth(title) + 6, ...labels.map(label => visibleWidth(label) + 8))),
      margin: { left: 2, right: 2 }, maxHeight: "90%",
    },
  });
}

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
        width = innerWidth(columns);
        height = Math.max(1, Math.floor(tui.terminal.rows * 0.85) - 2);
        top = Math.min(top, Math.max(0, lines.length - height));
        const page = lines.slice(top, top + height);
        left = Math.min(left, Math.max(0, ...page.map(line => visibleWidth(line) - width)));
        const hint = [keyHint("tui.select.cancel", "back"),
          ...(refresh ? [loading ? theme.fg("muted", "Refreshing…") : rawKeyHint("r", "refresh")] : []),
          rawKeyHint("↑↓", "scroll"), rawKeyHint("←→", "pan"),
          theme.fg("dim", `${top + 1}–${top + page.length}/${lines.length}`)].join("  ");
        return frame(theme, columns, title, page.map(line => sliceByColumn(line, left, width, true)), hint);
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
