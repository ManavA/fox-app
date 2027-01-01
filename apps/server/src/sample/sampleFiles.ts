export const TOTALS_FILE = "src/totals.js";
export const TOTALS_ERROR = `  return sum(invoices);`;
export const TOTALS_FIX = `  return sum(invoices.filter((invoice) => !invoice.paid));`;

const README = `# Invoices

A small page for the invoices of a made-up company, Maple Street Bikes.

- Open \`index.html\` in a browser to see it.
- \`src/invoices.js\` has the invoices and \`src/totals.js\` adds them up.
- \`npm test\` runs the tests. It needs Node.js. The page does not.

One test fails: the open amount on the page is too high.
`;

const PACKAGE = `{
  "name": "fox-sample",
  "private": true,
  "scripts": {
    "test": "node --test"
  }
}
`;

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Maple Street Bikes: invoices</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <main>
      <h1>Invoices</h1>
      <p>Open: <strong id="open"></strong></p>
      <table>
        <thead>
          <tr>
            <th>Number</th>
            <th>Customer</th>
            <th>Amount</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
    </main>
    <script src="src/invoices.js"></script>
    <script src="src/totals.js"></script>
    <script src="src/page.js"></script>
  </body>
</html>
`;

const STYLE = `body {
  margin: 0;
  background: #f6f5f2;
  color: #26241f;
  font: 16px/1.5 system-ui, sans-serif;
}

main {
  max-width: 44rem;
  margin: 3rem auto;
  padding: 0 1rem;
}

table {
  width: 100%;
  border-collapse: collapse;
}

th,
td {
  padding: 0.5rem;
  text-align: left;
}

tbody tr:nth-child(odd) {
  background: #ffffff;
}
`;

const OPEN_CHANGE = `
.paid {
  color: #4d7c43;
}
`;

const INVOICES = `const invoices = [
  { number: "2041", customer: "Harbor Cafe", amount: 480, paid: true },
  { number: "2042", customer: "Lindgren Bakery", amount: 1250, paid: false },
  { number: "2043", customer: "City Library", amount: 320, paid: true },
  { number: "2044", customer: "Oak Hill School", amount: 900, paid: false },
];

if (typeof module !== "undefined") module.exports = { invoices };
`;

const TOTALS = `function sum(invoices) {
  return invoices.reduce((total, invoice) => total + invoice.amount, 0);
}

/** What customers still have to pay. */
function openAmount(invoices) {
${TOTALS_ERROR}
}

if (typeof module !== "undefined") module.exports = { sum, openAmount };
`;

const PAGE_SCRIPT = `document.querySelector("#open").textContent = \`$\${openAmount(invoices)}\`;

for (const invoice of invoices) {
  const row = document.querySelector("#rows").insertRow();
  row.className = invoice.paid ? "paid" : "open";
  const cells = [invoice.number, invoice.customer, \`$\${invoice.amount}\`, row.className];
  for (const text of cells) row.insertCell().textContent = text;
}
`;

const TEST = `const assert = require("node:assert");
const { test } = require("node:test");
const { invoices } = require("../src/invoices.js");
const { openAmount, sum } = require("../src/totals.js");

test("adds up all invoices", () => {
  assert.equal(sum(invoices), 2950);
});

test("counts only unpaid invoices as open", () => {
  assert.equal(openAmount(invoices), 2150);
});
`;

/** The first commit of the sample. */
export const SAMPLE_FILES: Readonly<Record<string, string>> = {
  "README.md": README,
  "index.html": PAGE,
  "package.json": PACKAGE,
  "src/invoices.js": INVOICES,
  "src/page.js": PAGE_SCRIPT,
  [TOTALS_FILE]: TOTALS,
  "style.css": STYLE,
  "test/totals.test.js": TEST,
};

/** Written after the commit, so that Git shows one open change. */
export const SAMPLE_OPEN_CHANGE = { file: "style.css", text: STYLE + OPEN_CHANGE } as const;
