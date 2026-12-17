const menuWidth = 310;
const gap = 4;

// Electron reports both the tray and the work area in device-independent pixels.
// Explorer returns the entire monitor when the taskbar automatically hides.
function popupBounds(display, anchor, height, side) {
  const { bounds, workArea } = display;
  const bottom = bounds.y + bounds.height;
  const workBottom = workArea.y + workArea.height;
  const above = anchor.y >= bounds.y + bounds.height / 2;
  let top = workArea.y;
  let end = workBottom;
  if (above && bottom - workBottom < 8) {
    // A standard Win11 bar is 48 DIP (60 physical px at 125%). Use the
    // icon centre for taller bars, but don't mistake the overflow flyout for a bar.
    const inset = bottom - anchor.y;
    const tile = anchor.height <= 96 ? anchor.height : 0;
    const reserved = Math.max(48, tile, inset > 0 && inset <= 48 ? 2 * inset : 0);
    end = bottom - reserved;
  } else if (!above && top - bounds.y < 8) {
    top = bounds.y + 48;
  }
  const popupHeight = Math.min(Math.ceil(height), end - top - 2 * gap);
  const width = Math.min(workArea.width, side ? 2 * menuWidth + 1 : menuWidth);
  const left = anchor.x - workArea.x > workArea.width / 2;
  const preferredX = Math.round(anchor.x - menuWidth / 2) - (side && left ? menuWidth + 1 : 0);
  const x = Math.max(workArea.x, Math.min(workArea.x + workArea.width - width, preferredX));
  const y = above ? end - gap - popupHeight : top + gap;
  return { rect: { x, y, width, height: popupHeight }, left };
}

function quotaLabels(limits = []) {
  const remaining = (w) => (Number.isFinite(w?.used) ? Math.round(Math.min(100, Math.max(0, 100 - w.used))) : null);
  const scoped = limits.filter((w) => Number.isFinite(w.used));
  const session = remaining(scoped.find((w) => w.span === 300));
  const weekly = remaining(scoped.find((w) => w.span === 10080));
  const value = weekly ?? session ?? remaining(scoped[0]);
  const percent = (n) => (n === null ? "—" : n + "%");
  return { session, weekly, value, tooltip: "S  " + percent(session) + "\nW  " + percent(weekly) };
}

module.exports = { popupBounds, quotaLabels };
