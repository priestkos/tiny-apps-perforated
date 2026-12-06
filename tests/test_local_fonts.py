import unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
class LocalFontTest(unittest.TestCase):
    def test_template_and_generated_index_use_local_fonts(self):
        for path in (ROOT/'src/template.html', ROOT/'index.html'):
            with self.subTest(path=path):
                content=path.read_text()
                self.assertFalse(any(host in content for host in ('fonts.'+'googleapis.com','fonts.'+'gstatic.com')))
                self.assertIn('href="assets/fonts/fonts.css"',content)
