"""A small window to test against. Writes what happened to it to the file in argv[1]."""
import sys

import gi

gi.require_version("Gtk", "4.0")
from gi.repository import Gtk  # noqa: E402


def activate(app):
    log = open(sys.argv[1], "a", buffering=1)
    window = Gtk.ApplicationWindow(application=app, title="Fox test window")
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
    field = Gtk.Entry(placeholder_text="Name")
    password = Gtk.PasswordEntry()
    password.set_text("hunter2-secret")
    check = Gtk.ToggleButton(label="Bold")
    result = Gtk.Label(label="Nothing saved")
    save = Gtk.Button(label="Save")

    def saved(_):
        result.set_label(f"Saved {field.get_text()} {check.get_active()}")
        log.write(result.get_label() + "\n")

    save.connect("clicked", saved)
    for widget in (field, password, check, save, result):
        box.append(widget)
    window.set_child(box)
    window.present()


app = Gtk.Application(application_id="com.example.FoxTest")
app.connect("activate", activate)
app.run([])
