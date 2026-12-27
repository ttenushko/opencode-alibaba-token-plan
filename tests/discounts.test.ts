import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToText, parseDiscounts } from "../src/core/discounts.ts";

const PAGE = `
<p>Some intro</p>
<ul>
  <li><strong>Limited-time night discount</strong>: Between 22:00 and 08:00 (UTC+8), qwen3.8-max and qwen3.8-flash enjoy 60% off.</li>
  <li><strong>Limited-time off-peak discount</strong>: 9:00-12:00 and 14:00-18:00, Monday to Friday (UTC+8), are peak hours; all other times are off-peak hours. Weekends (including makeup workdays) and Chinese public holidays are off-peak all day. Calls to deepseek-v4-pro-0813, deepseek-v4-flash-0731, deepseek-v4.1-flash-1214, deepseek-v4.1-flash-1017, and deepseek-v4.1-flash enjoy 50% off during off-peak hours.</li>
</ul>
<p>Limited-time new-user price is available until 2027.</p>
`;

test("htmlToText keeps one block per line and decodes entities", () => {
  const text = htmlToText("<p>A&nbsp;&amp;&nbsp;B</p><ul><li>one</li><li>two</li></ul>");
  assert.equal(text, "A & B\none\ntwo");
});

test("parses night and off-peak promotions", () => {
  const result = parseDiscounts(PAGE);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.promos.length, 2);

  const night = result.promos[0]!;
  assert.equal(night.promo, "night");
  assert.equal(night.percent, 60);
  assert.deepEqual(night.models, ["qwen3.8-max", "qwen3.8-flash"]);
  assert.equal(night.schedule.utcOffsetMin, 480);
  assert.equal(night.schedule.holidayAware, false);
  assert.deepEqual(night.schedule.windows, [
    { days: [0, 1, 2, 3, 4, 5, 6], startMin: 0, endMin: 480 },
    { days: [0, 1, 2, 3, 4, 5, 6], startMin: 1320, endMin: 1440 },
  ]);

  const offPeak = result.promos[1]!;
  assert.equal(offPeak.promo, "off-peak");
  assert.equal(offPeak.percent, 50);
  assert.deepEqual(offPeak.models, [
    "deepseek-v4-pro-0813",
    "deepseek-v4-flash-0731",
    "deepseek-v4.1-flash-1214",
    "deepseek-v4.1-flash-1017",
    "deepseek-v4.1-flash",
  ]);
  assert.equal(offPeak.schedule.holidayAware, true);
  assert.deepEqual(offPeak.schedule.windows, [
    { days: [1, 2, 3, 4, 5], startMin: 0, endMin: 540 },
    { days: [0, 6], startMin: 0, endMin: 1440 },
    { days: [1, 2, 3, 4, 5], startMin: 720, endMin: 840 },
    { days: [1, 2, 3, 4, 5], startMin: 1080, endMin: 1440 },
  ]);
});

test("fail-closed when the page shape changes", () => {
  const noBlocks = parseDiscounts("<p>No promotions here</p>");
  assert.equal(noBlocks.ok, false);

  const broken = parseDiscounts(
    "<ul><li><strong>Limited-time night discount</strong>: Between 22:00 and 08:00 (UTC+8), qwen3.8-max enjoys 60% off.</li></ul>",
  );
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.match(broken.error, /night/);

  const unknown = parseDiscounts(
    "<ul><li><strong>Limited-time weekend discount</strong>: Every Saturday, qwen3.8-max enjoys 10% off.</li></ul>",
  );
  assert.equal(unknown.ok, false);
});
