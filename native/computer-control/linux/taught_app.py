"""The windows of eight small tasks. argv: task, file for the results, changes as JSON."""
import json
import sys

import gi

gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gio, GObject, Gtk  # noqa: E402

task, results, change = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
ORDERS = [("Ada", "Bolts", "12"), ("Grace", "Nuts", "7"), ("Edsger", "Gears", "3"), ("Alan", "Belts", "9"), ("Barbara", "Pins", "40")]
if change.get("reversed"):
    ORDERS.reverse()


def log(text):
    with open(results, "a") as out:
        out.write(text + "\n")


def renamed(name, other):
    return other if change.get("renamed") else name


def button(label, act):
    made = Gtk.Button(label=label)
    made.connect("clicked", lambda _: act())
    return made


def field(label, text=""):
    entry = Gtk.Entry(text=text)
    entry.update_property([Gtk.AccessibleProperty.LABEL], [label])
    return entry


class Order(GObject.Object):
    def __init__(self, cells):
        super().__init__()
        self.cells = cells


class Windows:
    def __init__(self, app):
        self.app = app
        self.boxes = {}

    def show(self, title, widgets, main=False):
        def present():
            size = (380, 420) if change.get("narrow") else (760, 520)
            window = Gtk.ApplicationWindow(application=self.app, title=title)
            window.set_default_size(*size)
            box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
            if change.get("narrow"):
                bar = Gtk.Box(spacing=4)
                for name in ("Back", "Help"):
                    bar.append(button(name, lambda: None))
                box.append(bar)
            for widget in widgets:
                box.append(widget)
            window.set_child(box)
            window.present()
            return False

        if main:
            present()
        elif not change.get("missing"):
            GLib.timeout_add(change.get("slow", 0), present)

    def close(self, title):
        for window in self.app.get_windows():
            if window.get_title() == title:
                window.close()


def table(rows, headers, act=None):
    store = Gio.ListStore(item_type=Order)
    for row in rows:
        store.append(Order(row))
    view = Gtk.ColumnView(model=Gtk.NoSelection(model=store))
    for at, header in enumerate(headers):
        factory = Gtk.SignalListItemFactory()
        factory.connect("setup", lambda _, item: item.set_child(Gtk.Label(xalign=0)))
        factory.connect("bind", lambda _, item, at=at: item.get_child().set_label(item.get_item().cells[at]))
        view.append_column(Gtk.ColumnViewColumn(title=header, factory=factory, expand=True))
    if act:
        label, run = act
        factory = Gtk.SignalListItemFactory()
        factory.connect("setup", lambda _, item: item.set_child(button(label, lambda: run(item.get_item().cells))))
        view.append_column(Gtk.ColumnViewColumn(title="", factory=factory))
    view.update_property([Gtk.AccessibleProperty.LABEL], ["Orders"])
    view.set_vexpand(True)
    return view


def activate(app):
    windows = Windows(app)
    main = lambda title, *widgets: windows.show(title, widgets, main=True)  # noqa: E731

    if task == "note":
        title, body = field("Title"), field("Text")
        main("Notes", title, body, button(renamed("Keep", "Store"), lambda: log(f"{title.get_text()}: {body.get_text()}")))
    elif task == "export":
        month, name = field("Month"), field("File name")

        def write():
            log(f"{month.get_text()} -> {name.get_text()}")
            windows.close("Export")

        main("Ledger", button("Export", lambda: windows.show("Export", [month, name, button(renamed("Write file", "Create file"), write)])))
    elif task == "orders":
        main("Orders", table(ORDERS, ["Name", "Part", "Count"], (renamed("Mark", "Tick"), lambda cells: log(f"marked {cells[0]}"))))
    elif task == "form":
        name, part = field("Customer"), field("Part")

        def add():
            log(f"{name.get_text()}, {part.get_text()}")
            name.set_text("")
            part.set_text("")

        main("Orders", table(ORDERS, ["Name", "Part", "Count"]))
        windows.show("New order", [name, part, button(renamed("Add", "Create"), add)], main=not change.get("missing"))
    elif task == "options":
        checks = [Gtk.ToggleButton(label=name) for name in ("Weekly summary", "Sounds", "Beta features")]
        checks[1].set_active(True)
        panel = [*checks, button(renamed("Apply", "Use these"), lambda: log(" ".join(str(check.get_active()) for check in checks)))]
        main("Reader", button("Options", lambda: windows.show("Options", panel)))
    elif task == "steps":
        place = field("Place")
        last = [button(renamed("Finish", "Complete"), lambda: log(place.get_text()))]
        second = [place, button("Next", lambda: windows.show("Setup 2", last))]
        main("Setup", button("Begin", lambda: windows.show("Setup 1", second)))
    elif task == "reminder":
        to, subject = field("To"), field("Subject")
        main("Contact", Gtk.Label(label=change.get("address", "ada@example.com"), selectable=True), button("Write", lambda: windows.show("Message", [to, subject, button(renamed("Send", "Send now"), lambda: log(f"{to.get_text()}: {subject.get_text()}"))])))
    elif task == "account":
        user = field("User")
        password = Gtk.PasswordEntry()
        password.set_text("made-up-secret")
        password.update_property([Gtk.AccessibleProperty.LABEL], ["Password"])
        statement = [button(renamed("Download", "Get file"), lambda: log(f"{user.get_text()} statement"))]
        main("Bank", user, password, button("Enter", lambda: windows.show("Account", statement)))


app = Gtk.Application(application_id="com.example.FoxTaught", flags=Gio.ApplicationFlags.NON_UNIQUE)
app.connect("activate", activate)
app.run([])
