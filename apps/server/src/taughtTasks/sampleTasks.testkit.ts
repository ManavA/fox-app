import {
  button,
  type Change,
  field,
  type Part,
  person,
  table,
  type TestApp,
  type TestWindow,
} from "./TestApp.testkit.ts";

type Person = ReturnType<typeof person>;

export interface Sample {
  readonly name: string;
  readonly make: (change: Change) => TestApp;
  readonly show: (person: Person) => void;
  /** The state after a full run. The recording was of three rounds or of one. */
  readonly result: unknown;
  /** How often a person has to agree or fill in a secret. */
  readonly questions: number;
  /** The button that the changed app calls something else. */
  readonly renamed: string;
}

const order = <T>(rows: ReadonlyArray<T>, { reversed }: Change) =>
  reversed === true ? rows.toReversed() : rows;

const around = (parts: ReadonlyArray<Part>, { narrow }: Change): ReadonlyArray<Part> =>
  narrow === true
    ? [
        {
          key: "bar",
          role: "toolbar",
          name: "More",
          parts: [button("more", "Show more", () => {})],
        },
        { key: "wrap", role: "tabs", name: "Pages", parts },
      ]
    : parts;

const people = ["Ada", "Ben", "Cleo", "Dina", "Emil"];

const renameFiles: Sample = {
  name: "rename files by a list",
  make: (change) => {
    const files = people.map((name, at) => ({
      key: `f${at}`,
      name: `scan-${at + 1}.pdf`,
      was: name,
    }));
    let picked = "";
    let draft: string | undefined;
    return {
      result: () => files.map(({ name }) => name).toSorted(),
      windows: (): ReadonlyArray<TestWindow> => [
        {
          key: "w1",
          app: "Files",
          title: "Scans",
          parts: around(
            [
              table(
                "Files",
                order(files, change).map(({ key, name }) => ({
                  key,
                  cells: [name],
                  selected: picked === key,
                  click: () => {
                    picked = key;
                    draft = undefined;
                  },
                })),
              ),
              button("rename", change.renamed ? "Change name" : "Rename", () => {
                draft = "";
              }),
            ],
            change,
          ),
        },
        ...(draft === undefined || change.missing
          ? []
          : [
              {
                key: "w2",
                app: "Files",
                title: "New name",
                parts: [
                  field("name", "Name", draft, (text) => {
                    draft = text;
                  }),
                  button("ok", "OK", () => {
                    const file = files.find(({ key }) => key === picked);
                    if (file) file.name = draft ?? "";
                    draft = undefined;
                  }),
                ],
              },
            ]),
      ],
    };
  },
  show: (person) => {
    for (const [at, name] of ["ada.pdf", "ben.pdf", "cleo.pdf"].entries()) {
      person.click("Scans", `f${at}`);
      person.click("Scans", "rename");
      person.set("New name", "name", name);
      person.click("New name", "ok");
    }
  },
  result: ["ada.pdf", "ben.pdf", "cleo.pdf", "scan-4.pdf", "scan-5.pdf"],
  questions: 0,
  renamed: "Change name",
};

const fillForm: Sample = {
  name: "fill a form from a table",
  make: (change) => {
    const orders = people.map((name, at) => ({
      key: `r${at}`,
      name,
      amount: `${(at + 1) * 1000}`,
    }));
    let [customer, amount, picked] = ["", "", ""];
    const added: Array<string> = [];
    return {
      result: () => added.toSorted(),
      windows: () => [
        {
          key: "w1",
          app: "Sheet",
          title: "Orders",
          parts: around(
            [
              table(
                "Orders",
                order(orders, change).map(({ key, name, amount }) => ({
                  key,
                  cells: [name, amount],
                  selected: picked === key,
                  click: () => {
                    picked = key;
                  },
                })),
              ),
            ],
            change,
          ),
        },
        ...(change.missing
          ? []
          : [
              {
                key: "w2",
                app: "Billing",
                title: `Invoices (${added.length})`,
                parts: [
                  field("c", "Customer", customer, (text) => {
                    customer = text;
                  }),
                  // The app writes numbers its own way.
                  field("a", "Amount", amount, (text) => {
                    amount = Number(text).toLocaleString("en-US");
                  }),
                  button("add", change.renamed ? "Create" : "Add", () => {
                    added.push(`${customer} ${amount}`);
                    [customer, amount] = ["", ""];
                  }),
                ],
              },
            ]),
      ],
    };
  },
  show: (person) => {
    for (const at of [0, 1, 2]) {
      person.click("Orders", `r${at}`);
      person.set("Invoices", "c", people[at] ?? "");
      person.set("Invoices", "a", `${(at + 1) * 1000}`);
      person.click("Invoices", "add");
    }
  },
  result: ["Ada 1,000", "Ben 2,000", "Cleo 3,000", "Dina 4,000", "Emil 5,000"],
  questions: 0,
  renamed: "Create",
};

const exportReport: Sample = {
  name: "export a report each month",
  make: (change) => {
    let [month, format, name] = ["", "CSV", ""];
    let saving = false;
    const saved: Array<string> = [];
    return {
      result: () => saved,
      windows: () => [
        {
          key: "w1",
          app: "Reports",
          title: "Sales",
          menu: (path) => {
            saving = path.join() === "File,Export";
          },
          parts: around(
            [
              field("m", "Month", month, (text) => {
                month = text;
              }),
              {
                key: "f",
                role: "choice",
                name: "Format",
                value: format,
                set: (text) => {
                  format = text;
                },
              },
            ],
            change,
          ),
        },
        ...(saving && !change.missing
          ? [
              {
                key: "w2",
                app: "Reports",
                title: "Save",
                parts: [
                  field("n", "Save as", name, (text) => {
                    name = text;
                  }),
                  button("go", change.renamed ? "Save file" : "Save", () => {
                    saved.push(`${name} ${month} ${format}`);
                    saving = false;
                  }),
                ],
              },
            ]
          : []),
      ],
    };
  },
  show: (person) => {
    person.set("Sales", "m", "December 2026");
    person.set("Sales", "f", "PDF");
    person.menu("Sales", "File", "Export");
    person.set("Save", "n", "Sales December 2026.pdf");
    person.click("Save", "go");
  },
  result: ["Sales January 2027.pdf January 2027 PDF"],
  questions: 0,
  renamed: "Save file",
};

const moveCalendar: Sample = {
  name: "move calendar items to Friday",
  make: (change) => {
    const events = people.map((name, at) => ({
      key: `e${at}`,
      name: `Call ${name}`,
      day: "Monday",
    }));
    let isOpen = !change.missing;
    return {
      result: () => events.map(({ day }) => day),
      windows: () => [
        {
          key: "w0",
          app: "Calendar",
          title: "Accounts",
          parts: [
            button("open", "Open", () => {
              isOpen = !change.missing;
            }),
          ],
        },
        ...(isOpen
          ? [
              {
                key: "w1",
                app: "Calendar",
                title: "Week 53",
                parts: around(
                  [
                    table(
                      "Events",
                      order(events, change).map(({ key, name, day }) => ({
                        key,
                        cells: [name, day],
                      })),
                    ),
                    ...["Thursday", change.renamed ? "Fri" : "Friday"].map((day) => ({
                      key: day.slice(0, 3),
                      role: "cell",
                      name: day,
                      drop: (from: string) => {
                        const event = events.find(({ key }) => key === from);
                        if (event) event.day = "Friday";
                      },
                    })),
                  ],
                  change,
                ),
              },
            ]
          : []),
      ],
    };
  },
  show: (person) => {
    for (const at of [0, 1, 2]) person.drag("Week 53", `e${at}`, "Fri");
  },
  result: people.map(() => "Friday"),
  questions: 0,
  renamed: "Fri",
};

const markPaid: Sample = {
  name: "tick every invoice in a list",
  make: (change) => {
    const invoices = people.map((name, at) => ({ key: `i${at}`, name, paid: at === 3 }));
    return {
      result: () => invoices.map(({ paid }) => paid),
      windows: () =>
        change.missing
          ? [
              { key: "w0", app: "Ledger", title: "Welcome", parts: [] },
              { key: "w9", app: "Ledger", title: "Help", parts: [] },
            ]
          : [
              {
                key: "w1",
                app: "Ledger",
                title: "Open invoices",
                parts: around(
                  [
                    table(
                      "Invoices",
                      order(invoices, change).map((invoice) => ({
                        key: invoice.key,
                        cells: [invoice.name],
                        parts: [
                          {
                            key: `${invoice.key} paid`,
                            role: "checkbox",
                            name: change.renamed ? "Settled" : "Paid",
                            checked: invoice.paid,
                            click: () => {
                              invoice.paid = !invoice.paid;
                            },
                          },
                        ],
                      })),
                    ),
                  ],
                  change,
                ),
              },
            ],
    };
  },
  show: (person) => {
    for (const at of [0, 1, 2]) person.click("Open invoices", `i${at} paid`);
  },
  result: people.map(() => true),
  questions: 0,
  renamed: "Settled",
};

const sendReminder: Sample = {
  name: "send a reminder with a copied address",
  make: (change) => {
    let [to, subject] = ["", ""];
    let writing = false;
    const sent: Array<string> = [];
    return {
      result: () => sent,
      windows: () => [
        {
          key: "w1",
          app: "Clients",
          title: "Ada Ltd",
          parts: around([{ key: "mail", role: "text", name: "ada@example.com" }], change),
        },
        {
          key: "w2",
          app: "Post",
          title: "Inbox",
          parts: [
            button("new", "New message", () => {
              writing = true;
            }),
          ],
        },
        ...(writing && !change.missing
          ? [
              {
                key: "w3",
                app: "Post",
                title: "Untitled message",
                parts: [
                  field("to", "To", to, (text) => {
                    to = text;
                  }),
                  field("s", "Subject", subject, (text) => {
                    subject = text;
                  }),
                  button("send", change.renamed ? "Deliver" : "Send", () => {
                    sent.push(`${to}: ${subject}`);
                    writing = false;
                  }),
                ],
              },
            ]
          : []),
      ],
    };
  },
  show: (person) => {
    const mail = person.copy("Ada Ltd", "mail");
    person.click("Inbox", "new");
    person.set("Untitled message", "to", mail);
    person.set("Untitled message", "s", "Reminder");
    person.click("Untitled message", "send");
  },
  result: ["ada@example.com: Reminder"],
  questions: 1,
  renamed: "Deliver",
};

const importFiles: Sample = {
  name: "import the files of a folder",
  make: (change) => {
    let path = "";
    const imported: Array<string> = [];
    return {
      result: () => imported.toSorted(),
      windows: () => [
        ...(change.missing
          ? [
              { key: "w0", app: "Import", title: "Help", parts: [] },
              { key: "w9", app: "Import", title: "News", parts: [] },
            ]
          : [
              {
                key: "w1",
                app: "Import",
                title: "Bank data",
                parts: around(
                  [
                    field("p", "File", path, (text) => {
                      path = text;
                    }),
                    button("go", change.renamed ? "Load" : "Import", () => {
                      imported.push(path);
                      path = "";
                    }),
                  ],
                  change,
                ),
              },
            ]),
      ],
    };
  },
  show: (person) => {
    for (const name of ["march", "april", "may"]) {
      person.set("Bank data", "p", `/data/bank/${name}.csv`);
      person.click("Bank data", "go");
    }
  },
  result: ["/data/bank/april.csv", "/data/bank/march.csv", "/data/bank/may.csv"],
  questions: 0,
  renamed: "Load",
};

const signIn: Sample = {
  name: "sign in and download a statement",
  make: (change) => {
    let [user, secret] = ["", ""];
    let inside = false;
    let loads = 0;
    return {
      result: () => loads,
      windows: () => [
        inside && !change.missing
          ? {
              key: "w2",
              app: "Bank",
              title: "Your account",
              parts: around(
                [
                  button("get", change.renamed ? "Get statement" : "Download statement", () => {
                    loads++;
                  }),
                  { key: "n", role: "text", name: `${loads} downloads` },
                ],
                change,
              ),
            }
          : {
              key: "w1",
              app: "Bank",
              title: "Welcome",
              parts: [
                field("u", "User name", user, (text) => {
                  user = text;
                }),
                {
                  ...field("p", "Password", secret, (text) => {
                    secret = text;
                  }),
                  secure: true,
                },
                button("in", "Log in", () => {
                  inside = true;
                }),
              ],
            },
      ],
    };
  },
  show: (person) => {
    person.set("Welcome", "u", "ada");
    person.set("Welcome", "p", "hunter2");
    person.click("Welcome", "in");
    person.click("Your account", "get");
  },
  result: 1,
  questions: 1,
  renamed: "Get statement",
};

export const samples = [
  renameFiles,
  fillForm,
  exportReport,
  moveCalendar,
  markPaid,
  sendReminder,
  importFiles,
  signIn,
];
