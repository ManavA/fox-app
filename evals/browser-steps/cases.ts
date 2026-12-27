/** What the scripted agent wants to act on. It finds the control in the page tree, as a model does. */
export interface Target {
  readonly role: string;
  readonly name: string;
}

export type BrowserStep =
  | { readonly click: Target }
  | { readonly type: string; readonly into: Target }
  | { readonly choose: string; readonly from: Target };

export interface BrowserCase {
  readonly id: string;
  readonly source: string;
  /** A path on the practice pages, or a public address. */
  readonly start: string;
  readonly steps: ReadonlyArray<BrowserStep>;
  /** JavaScript that is true once the task is done. */
  readonly done: string;
}

const link = (name: string): BrowserStep => ({ click: { role: "link", name } });
const button = (name: string): BrowserStep => ({ click: { role: "button", name } });
const field = (name: string, text: string): BrowserStep => ({
  type: text,
  into: { role: "textbox", name },
});

export const localCases: ReadonlyArray<BrowserCase> = [
  {
    id: "fill-form",
    source: "A form on one page took a call and a snapshot for each field.",
    start: "/form",
    steps: [
      field("Name", "Ada"),
      field("Street", "Main Street 1"),
      field("City", "Oslo"),
      { choose: "Large", from: { role: "combobox", name: "Size" } },
      { click: { role: "checkbox", name: "Gift wrap" } },
      button("Save order"),
    ],
    done: `document.getElementById("result").textContent === "Saved for Ada, Large, gift"`,
  },
  {
    id: "page-with-stalled-image",
    source: "One image that never arrived held back a page that could already be read.",
    start: "/slow-image",
    steps: [link("Read the full story")],
    done: `location.pathname === "/story"`,
  },
  {
    id: "app-that-loads-its-page",
    source: "An app that changes its address without a new page made every known element stale.",
    start: "/app",
    steps: [link("New note"), field("Title", "Milk"), button("Save note")],
    done: `document.getElementById("saved").textContent === "Saved Milk"`,
  },
  {
    id: "delete-from-long-list",
    source: "Deleting rows from a long list sent the whole list back after each one.",
    start: "/list",
    steps: [button("Delete task 3"), button("Delete task 17"), button("Delete task 30")],
    done: `document.querySelectorAll("li").length === 37 && !document.body.innerText.includes("Task 17")`,
  },
  {
    id: "three-pages-in-a-row",
    source: "Next on page after page: each one makes the elements of the page before it stale.",
    start: "/wizard/1",
    steps: [link("Next"), link("Next"), link("Finish")],
    done: `location.pathname === "/wizard/done"`,
  },
];

/** Sites made for practice. Nothing there buys, sends or signs in. They can change or be down. */
export const publicCases: ReadonlyArray<BrowserCase> = [
  {
    id: "public-category",
    source: "Open a category, then another one from there.",
    start: "https://books.toscrape.com/",
    steps: [link("Travel"), link("Music")],
    done: `location.pathname.includes("music_14")`,
  },
  {
    id: "public-page-three",
    source: "Go to the third page of a list.",
    start: "https://quotes.toscrape.com/",
    steps: [link("Next"), link("Next")],
    done: `location.pathname === "/page/3/"`,
  },
  {
    id: "public-form",
    source: "Fill and send a demo form.",
    start: "https://www.selenium.dev/selenium/web/web-form.html",
    steps: [field("Text input", "Ada"), field("Textarea", "Hello"), button("Submit")],
    done: `document.body.innerText.includes("Form submitted")`,
  },
];
