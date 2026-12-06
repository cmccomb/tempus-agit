const test = require("node:test");
const assert = require("node:assert/strict");
const Catalog = require("../src/modes.js");

const previewConfig = import("../scripts/preview-config.mjs");

test("preview selection defaults to the catalog and rejects a fully retired filter", async () => {
  const { previewModes } = await previewConfig;
  assert.equal(previewModes("TEMPUS_TEST_MODES", ""), Catalog.MODES);
  assert.deepEqual(
    previewModes("TEMPUS_TEST_MODES", " orbital, magneticfield, waveguide, optics "),
    ["magneticfield", "optics"],
  );
  assert.throws(
    () => previewModes("TEMPUS_TEST_MODES", "orbital,magnetism,waveguide"),
    /TEMPUS_TEST_MODES did not contain a supported simulation mode/,
  );
});

test("preview start and browser time zone agree on the clock display", async () => {
  const { previewClock, previewStart } = await previewConfig;
  const date = new Date(previewStart);
  assert.equal(date.toISOString(), "2026-01-01T17:34:00.000Z");
  assert.equal(previewClock(date), "12:34");
  assert.equal(previewClock(Date.parse("2026-01-01T18:00:00Z") - 1), "12:59");
  assert.equal(previewClock(Date.parse("2026-01-01T18:00:00Z")), "13:00");
});
