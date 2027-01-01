/** The two projects of the sample plan: prices that another project copies. */
export const PRICES_FILE = "prices.js";
export const COPIED_PRICES_FILE = "lib/prices.js";
export const SHOP_FILE = "shop.js";

const OLD_CALL = "price(amount)";
const NEW_CALL = 'price(amount, "USD")';

const OLD_PRICES = `function price(amount) {
  return \`$\${amount.toFixed(2)}\`;
}

module.exports = { price };
`;

/** The prices after the change with this number. Each one differs from the one before. */
export const pricesAfter = (change: number) =>
  change === 0
    ? OLD_PRICES
    : `/** Version ${change + 1}. A price needs its currency. */
function price(amount, currency) {
${change === 1 ? "" : '  if (amount === 0) return "free";\n'}  return amount.toLocaleString("en-US", { style: "currency", currency });
}

module.exports = { price };
`;

export const changeMessage = (change: number) =>
  change === 1
    ? "A price needs its currency"
    : `Show a price of zero as free, version ${change + 1}`;

export const PRICES_FILES: Readonly<Record<string, string>> = {
  "README.md": `# Prices

Writes an amount as a price. The shop keeps a copy of \`${PRICES_FILE}\`.
`,
  [PRICES_FILE]: pricesAfter(0),
};

export const SHOP_FILES: Readonly<Record<string, string>> = {
  "README.md": `# Shop

\`${COPIED_PRICES_FILE}\` is a copy of \`${PRICES_FILE}\` in the project fox-sample-prices.
`,
  [COPIED_PRICES_FILE]: pricesAfter(0),
  [SHOP_FILE]: `const { price } = require("./lib/prices.js");

const line = (name, amount) => \`\${name}: \${${OLD_CALL}}\`;

module.exports = { line };
`,
  "test/shop.test.js": `const assert = require("node:assert");
const { test } = require("node:test");
const { line } = require("../shop.js");

test("shows the price of a bell", () => {
  assert.equal(line("Bell", 12), "Bell: $12.00");
});
`,
};

/** The shop after it follows a change of the prices. */
export const followPrices = (shop: string) => shop.replace(OLD_CALL, NEW_CALL);

export const NODE_CHECK = "node --test";
/** For a computer without Node.js: the shop gives each price its currency. */
export const GIT_CHECK = `git grep --quiet --fixed-strings USD -- ${SHOP_FILE}`;
