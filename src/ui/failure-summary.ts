import { oneLine, safeUiText } from "./native-ui.js";

const CHILD_ERROR_PREFIX = "Subagent error (child-execution). ";
const SINGLE_CHILD_ERROR_HEADING = /^Agent [^\n:]{1,64}:$/;
const MAX_SUMMARY_SOURCE = 4 * 1024;
const MAX_SUMMARY_LINES = 8;

/** The host may restore the existing child-execution error as text with no tool details. */
export function isChildExecutionError(text: string): boolean {
  return text.startsWith(CHILD_ERROR_PREFIX);
}

/** Show one line of retained text. A serialized result may only contain an aggregate summary. */
export function failureSummary(text: string): string | undefined {
  const lines = safeUiText(text.slice(0, MAX_SUMMARY_SOURCE)).split("\n", MAX_SUMMARY_LINES);
  const first = lines.findIndex(line => line.trim().length > 0);
  if (first === -1) return undefined;
  let reason = lines[first]!.trim();
  if (isChildExecutionError(reason)) {
    reason = reason.slice(CHILD_ERROR_PREFIX.length);
    if (SINGLE_CHILD_ERROR_HEADING.test(reason)) {
      reason = lines.slice(first + 1).find(line => line.trim().length > 0) ?? "";
    }
  }
  return oneLine(reason, 120) || undefined;
}
