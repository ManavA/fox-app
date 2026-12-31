import runpy
import unittest
from pathlib import Path

entries = runpy.run_path(str(Path(__file__).resolve().parent / "theme-licenses.py"))["entries"]


class ThemeLicensesTest(unittest.TestCase):
    def test_each_theme_names_its_holder_and_license(self):
        found = {entry["name"]: entry["noticeText"] for entry in entries()}
        self.assertIn("Copyright (c) 2021 Catppuccin", found["Catppuccin color theme"])
        self.assertIn("Permission is hereby granted", found["Catppuccin color theme"])
        self.assertIn("Apache License", found["Tokyo Night color theme"])
        for name, text in found.items():
            self.assertNotIn("<copyright holders>", text, name)


if __name__ == "__main__":
    unittest.main()
