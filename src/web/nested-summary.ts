/** Text and activity spans match codexhost's ThreadTreeSummaryContent. */
export function paintChildSummary(
  button: HTMLElement,
  count: number,
  running: number,
  waiting: number,
  unread: number,
  chinese: boolean,
): void {
  button.textContent = chinese ? `${count} 个子会话` : `${count} child sessions`;
  for (const [state, number, label] of [
    ["running", running, chinese ? "运行中" : "running"],
    ["pending", waiting, chinese ? "待批准" : "needs approval"],
    ["completed", unread, chinese ? "未读" : "unread"],
  ] as const) {
    if (number === 0) continue;
    const span = button.ownerDocument.createElement("span");
    span.setAttribute("data-thread-tree-activity", state);
    span.textContent = ` · ${number} ${label}`;
    button.append(span);
  }
}
