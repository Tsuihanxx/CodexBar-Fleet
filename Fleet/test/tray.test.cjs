const { test } = require("node:test");
const assert = require("node:assert/strict");
const { popupBounds, quotaLabels } = require("../tray.cjs");
const bounds = { x: 0, y: 0, width: 2048, height: 1152 };

test("125% display: the auto-hidden 60 px taskbar stays clear across menu and flyout sizes", () => {
  const monitor = { bounds, workArea: bounds };
  const anchor = { x: 1748, y: 1175, height: 49 };
  for (const side of [false, true]) {
    for (const height of [300, 690, 822, 851, 1300]) {
      const { rect } = popupBounds(monitor, anchor, height, side);
      assert.equal(rect.y + rect.height, 1099);
      assert.ok(Math.ceil((rect.y + rect.height) * 1.25) < 1380);
      assert.ok(rect.y >= 0);
    }
  }
});
test("visible taskbar is not counted twice and tray overflow is not mistaken for a huge bar", () => {
  const monitor = { bounds, workArea: { ...bounds, height: 1104 } };
  const anchor = { x: 2010, y: 1128, height: 48 };
  const { rect } = popupBounds(monitor, anchor, 822, false);
  assert.equal(rect.y + rect.height, 1100);
  assert.equal(rect.x + rect.width, 2048);
  const overflow = popupBounds({ bounds, workArea: bounds }, { x: 1800, y: 955, height: 32 }, 822, true);
  assert.equal(overflow.rect.y + overflow.rect.height, 1100);
});
test("negative monitor origins, tall taskbar and top taskbar", () => {
  const other = { x: -1080, y: -400, width: 1080, height: 1920 };
  const monitor = { bounds: other, workArea: other };
  const { rect } = popupBounds(monitor, { x: -42, y: 1530, height: 84 }, 822, true);
  assert.equal(rect.y + rect.height, 1432);
  assert.equal(rect.x + rect.width, 0);
  assert.equal(
    popupBounds({ bounds: other, workArea: { ...other, y: -355, height: 1875 } }, { x: -565, y: -380 }, 950, false).rect
      .y,
    -351,
  );
});
test("weekly only, dual quota, exhausted and missing readings stay distinct", () => {
  const week = { span: 10080, used: 13 };
  assert.deepEqual(quotaLabels([week]), { session: null, weekly: 87, value: 87, tooltip: "S  —\nW  87%" });
  assert.equal(quotaLabels([week, { span: 300, used: 100 }]).tooltip, "S  0%\nW  87%");
  assert.equal(quotaLabels([{ span: 300, used: 0 }]).value, 100);
  assert.equal(quotaLabels().value, null);
});
