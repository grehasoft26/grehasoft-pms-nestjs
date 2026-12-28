"""Template content extensions in the proposal PDF generator (scripts/generate_proposal_pdf.py): structured rich text
with lists, the display-only TABLE block, pricing display options, heading styles and the template cover design.

- Validator parity: the cases in fixtures/template_extension_cases.json are shared with the TypeScript validator
  (src/modules/proposal-templates/template-content.extensions.spec.ts); both must give the same result.
- Rendering: each new feature renders the expected text; saved totals are printed, never recomputed.
- Unchanged output: configs that do not use the new fields render exactly as with the generator before these
  extensions (fixtures/template_v1_generate_proposal_pdf.py, a frozen copy): same page text and content streams.

Run: python -m unittest discover -s test/python -p "test_*.py"   (from the backend root)
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

from pypdf import PdfReader

sys.dont_write_bytecode = True  # no scripts/__pycache__ (nest build copies scripts/ into dist)

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "generate_proposal_pdf.py")
FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")
BASELINE_SCRIPT = os.path.join(FIXTURES, "template_v1_generate_proposal_pdf.py")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


gen = load("generate_proposal_pdf_extensions", SCRIPT)
baseline = load("generate_proposal_pdf_template_v1", BASELINE_SCRIPT)
# The frozen copy looks for fonts and images relative to its own folder; give it the real ones
baseline.setup_poppins_fonts = gen.setup_poppins_fonts
baseline.find_asset = gen.find_asset

with open(os.path.join(FIXTURES, "template_extension_cases.json"), encoding="utf-8") as f:
    CASES = json.load(f)


def proposal(items=None, discount=0, amount=None):
    items = items if items is not None else [{"service": "Business Website", "description": "Five pages", "cost": 30000}]
    sub = sum(float(i["cost"]) for i in items)
    return {"id": 7, "title": "Acme Website", "leadName": "Jane Cooper", "items": items,
            "subtotal": sub, "discount": discount, "amount": amount if amount is not None else sub - discount}


def generate(module, proposal_data, builder_config):
    path = module.ProposalPDFGenerator(module.ProposalMock(proposal_data), builder_config, media_root="").generate_pdf()
    try:
        reader = PdfReader(path)
        texts = [" ".join((page.extract_text() or "").split()) for page in reader.pages]
        streams = [page.get_contents().get_data() if page.get_contents() is not None else b"" for page in reader.pages]
        return texts, streams
    finally:
        os.remove(path)


def render_pages(proposal_data, builder_config):
    return generate(gen, proposal_data, builder_config)[0]


def blocks_config(blocks, **extra):
    config = {"content_schema": 1, "blocks": blocks, "sections": list(blocks),
              "cover_page": {"proposalDate": "01-02-2027", "preparedForName": "Jane Cooper"}}
    config.update(extra)
    return config


def block(block_type, data, title="Block Title", **envelope):
    b = {"type": block_type, "title": title, "data": data}
    b.update(envelope)
    return b


# --------------------------------------------------------------------------------------------------------------
# Validator parity (shared cases)
# --------------------------------------------------------------------------------------------------------------

class SharedValidatorCasesTest(unittest.TestCase):
    def test_structured_markup(self):
        for case in CASES["structured_markup"]:
            with self.subTest(text=case["text"], kind=case["kind"]):
                self.assertEqual(gen.structured_markup_problem(case["text"], case["kind"]), case["problem"])

    def assert_path(self, call, expected_path):
        if expected_path is None:
            call()
            return
        with self.assertRaises(gen.BlockRenderError) as ctx:
            call()
        self.assertEqual(ctx.exception.path, expected_path)

    def test_blocks(self):
        for case in CASES["blocks"]:
            with self.subTest(case["name"]):
                self.assert_path(lambda: gen.validate_block("b_x", case["block"]), case["path"])

    def test_cover_designs(self):
        for case in CASES["cover_designs"]:
            with self.subTest(case["name"]):
                self.assert_path(lambda: gen.validate_cover_design(case["design"]), case["path"])

    def test_heading_styles(self):
        for case in CASES["heading_styles"]:
            with self.subTest(value=case["value"]):
                self.assert_path(lambda: gen.validate_heading_style(case["value"]), case["path"])


# --------------------------------------------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------------------------------------------

class StructuredRichTextTest(unittest.TestCase):
    def test_nested_lists_paragraphs_and_headings(self):
        html = ("<p>Intro <b>bold</b> text</p><h3>Scope</h3>"
                "<ul><li>Top one<ul><li>Second level<ul><li>Third level</li></ul></li></ul></li><li>Top two</li></ul>"
                "<ol><li>First<ol><li>Sub a</li><li>Sub b</li></ol></li><li>Second</li></ol>")
        text = " ".join(render_pages(proposal(), blocks_config(
            {"b_r": block("RICH_TEXT", {"html": html, "format": "structured"}, title="Overview")})))
        for expected in ["Overview", "Intro bold text", "Scope", "• Top one", "o Second level", "– Third level",
                         "• Top two", "1. First", "a. Sub a", "b. Sub b", "2. Second"]:
            self.assertIn(expected, text)

    def test_bold_uses_the_poppins_bold_font(self):
        html = "<p>Normal <b>Strong words</b></p>"
        path = gen.ProposalPDFGenerator(gen.ProposalMock(proposal()), blocks_config(
            {"b_r": block("RICH_TEXT", {"html": html, "format": "structured"})}), media_root="").generate_pdf()
        try:
            fonts = set()
            for page in PdfReader(path).pages:
                resources = page.get("/Resources") or {}
                for font in (resources.get("/Font") or {}).values():
                    fonts.add(str(font.get_object().get("/BaseFont")))
        finally:
            os.remove(path)
        self.assertTrue(any("Poppins-Bold" in name for name in fonts), fonts)

    def test_glyph_fallbacks_keep_the_text(self):
        html = "<p>Traffic \u2191 30% and non\u2011breaking</p>"
        text = " ".join(render_pages(proposal(), blocks_config(
            {"b_r": block("RICH_TEXT", {"html": html, "format": "structured"})})))
        self.assertIn("\u2191", text)
        self.assertIn("non-breaking", text)

    def test_structured_terms_with_titled_and_untitled_clauses(self):
        data = {"format": "structured", "numbered": True, "clauses": [
            {"title": "Payment", "body": "<ul><li>50% advance</li><li>50% on delivery</li></ul>"},
            {"body": "<p>Untitled clause text</p>"},
        ], "closing": {"show_place": True, "show_date": True}}
        text = " ".join(render_pages(proposal(), blocks_config({"b_t": block("TERMS_LIST", data, title="Terms")})))
        # A titled clause's body is indented one level, so its bullets are second-level bullets (as in the originals)
        for expected in ["1. Payment", "o 50% advance", "o 50% on delivery", "2. Untitled clause text"]:
            self.assertIn(expected, text)


class TableBlockTest(unittest.TestCase):
    def test_header_cells_spanning_and_total_rows(self):
        data = {"columns": [{"label": "Item", "width": 50}, {"label": "Qty", "width": 20, "align": "center"},
                            {"label": "Price", "width": 30, "align": "right"}],
                "rows": [{"cells": ["<b>Logo</b> design", "1", "₹5,000"]},
                         {"cells": ["<ul><li>Bullet in cell</li></ul>", "2", "₹2,000"]},
                         {"cells": ["Total (display only)", "₹9,000"], "span": 2, "total": True}],
                "border": "double"}
        text = " ".join(render_pages(proposal(), blocks_config({"b_tab": block("TABLE", data, title="Rates")})))
        for expected in ["Rates", "Item Qty Price", "Logo design 1 ₹5,000", "• Bullet in cell", "Total (display only) ₹9,000"]:
            self.assertIn(expected, text)

    def test_long_table_repeats_the_header_and_splits_rows(self):
        long_cell = "<p>" + " ".join(f"word{n}" for n in range(250)) + "</p>"
        rows = [{"cells": [f"Row {n}", f"Value {n}"]} for n in range(1, 56)] + [{"cells": ["Big", long_cell]}]
        data = {"columns": [{"label": "Name Header"}, {"label": "Value Header"}], "rows": rows, "border": "pink"}
        pages = render_pages(proposal(), blocks_config({"b_tab": block("TABLE", data)}))
        table_pages = [t for t in pages if "Row 1 " in t or "Row 55" in t or "word249" in t or "word0" in t]
        self.assertGreaterEqual(len(table_pages), 2)
        for page in table_pages:
            self.assertIn("Name Header Value Header", page)
        joined = " ".join(pages)
        self.assertIn("Row 55 Value 55", joined)
        self.assertIn("word0", joined)
        self.assertIn("word249", joined)

    def test_invalid_table_is_a_controlled_error(self):
        bad = blocks_config({"b_tab": block("TABLE", {"columns": [{"label": "A"}], "rows": [{"cells": ["x", "y"]}]})})
        with self.assertRaises(gen.BlockRenderError) as ctx:
            render_pages(proposal(), bad)
        self.assertTrue(ctx.exception.path.startswith("blocks.b_tab.data.rows[0]"), ctx.exception.path)


class PricingDisplayOptionsTest(unittest.TestCase):
    ITEMS = [{"service": "Home Page", "description": "Design", "cost": 7500},
             {"service": "Sub Pages", "description": "", "cost": 6250}]

    def test_labels_currency_and_saved_totals(self):
        data = {"show_line_detail": True, "show_tax_column": False, "labels": {"service": "Service", "description": "Description", "cost": "Cost (INR)",
                           "subtotal": "Total Estimated Cost", "grand_total": "Grand Total"},
                "currency": "₹", "amount_format": "plain", "table_style": "document",
                "hide_zero_discount": True, "span_empty_description": True}
        # Saved totals deliberately differ from the item sum: the renderer must print them, not recompute
        text = " ".join(render_pages(proposal(self.ITEMS, amount=99999) | {"subtotal": 88888},
                                     blocks_config({"b_p": block("PRICING_TABLE", data, title="Pricing")})))
        self.assertIn("Service Description Cost (INR)", text)
        self.assertIn("Home Page Design ₹7500", text)
        self.assertIn("Sub Pages ₹6250", text)
        self.assertIn("Total Estimated Cost ₹88888", text)
        self.assertIn("Grand Total ₹99999", text)
        self.assertNotIn("Discount", text)

    def test_discount_is_shown_when_not_zero(self):
        data = {"show_line_detail": True, "show_tax_column": False, "currency": "Rs", "hide_zero_discount": True, "labels": {"discount": "Less"}}
        text = " ".join(render_pages(proposal(self.ITEMS, discount=750),
                                     blocks_config({"b_p": block("PRICING_TABLE", data)})))
        self.assertIn("Less", text)
        self.assertIn("750.00", text)


class HeadingAndCoverTest(unittest.TestCase):
    def test_heading_style_renders_the_title(self):
        config = blocks_config({"b_a": block("TEXT", {"text": "Body"}, title="Styled Title", title_color="#FF0000",
                                             title_underline=True, title_level=2)},
                               heading_style={"color": "#0450F4", "underline": True})
        self.assertIn("Styled Title Body", " ".join(render_pages(proposal(), config)))

    def test_template_cover_design(self):
        design = {"title": "Website Development\nProposal for Acme", "prepared_for": [
            {"text": "<b>Acme Ltd</b>", "size": "large"}, {"text": "Dubai", "size": "small"}],
            "prepared_by": [{"text": "Grehasoft", "size": "medium"}], "date_format": "DD-MM-YYYY"}
        config = blocks_config({"b_a": block("TEXT", {"text": "Body"})})
        config["sections"] = ["cover", "b_a"]
        config["cover_page"] = {"proposalDate": "24-12-2026", "design": design}
        cover = render_pages(proposal(), config)[0]
        for expected in ["Website Development", "Proposal for Acme", "Prepared For", "Acme Ltd", "Dubai",
                         "Prepared By", "Grehasoft", "24-12-2026"]:
            self.assertIn(expected, cover)

    def test_invalid_cover_design_exits_with_the_block_error(self):
        config = blocks_config({"b_a": block("TEXT", {"text": "Body"})})
        config["sections"] = ["cover", "b_a"]
        config["cover_page"] = {"proposalDate": "x", "design": {"title": "T", "prepared_for": [{"text": "Acme", "size": "huge"}],
                                                                "prepared_by": [{"text": "G"}]}}
        with tempfile.TemporaryDirectory() as tmp:
            source = os.path.join(tmp, "in.json")
            with open(source, "w", encoding="utf-8") as f:
                json.dump({"proposal": proposal(), "builder_config": config}, f)
            out = os.path.join(tmp, "out.pdf")
            result = subprocess.run([sys.executable, "-B", SCRIPT, source, out], capture_output=True, text=True,
                                    encoding="utf-8", env={**os.environ, "PYTHONIOENCODING": "utf-8"}, cwd=ROOT)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertIn(gen.BLOCK_ERROR_MARKER, result.stderr)
            self.assertIn("cover_page.design.prepared_for[0].size", result.stderr)
            self.assertFalse(os.path.exists(out))


# --------------------------------------------------------------------------------------------------------------
# Unchanged output for configs without the new fields
# --------------------------------------------------------------------------------------------------------------

UNCHANGED_CONFIGS = {
    "legacy empty config": {},
    "legacy builder config with a stray heading_style": {
        "sections": ["cover", "cover_letter", "pricing", "terms_conditions"], "heading_style": {"color": "#FF0000"},
        "cover_page": {"title": "Acme Website Proposal", "preparedForName": "Jane", "proposalDate": "December 23, 2026"},
        "cover_letter": "<p>Dear {client_name},</p><ul><li>One</li></ul>"},
    "template blocks without new fields": blocks_config({
        "b_text": block("TEXT", {"text": "Plain text"}),
        "b_rich": block("RICH_TEXT", {"html": "<p>Rich <b>text</b></p><ul><li>Item</li></ul>"}),
        "b_price": block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": True, "note": "Note"}),
        "b_terms": block("TERMS_LIST", {"numbered": True, "clauses": [{"title": "Payment", "body": "Advance"}]}),
    }),
}


class UnchangedOutputTest(unittest.TestCase):
    def test_same_text_and_page_content_as_before_the_extensions(self):
        for name, config in UNCHANGED_CONFIGS.items():
            with self.subTest(name):
                before = generate(baseline, proposal(), json.loads(json.dumps(config)))
                after = generate(gen, proposal(), json.loads(json.dumps(config)))
                self.assertEqual(after[0], before[0])
                self.assertEqual(after[1], before[1])


if __name__ == "__main__":
    unittest.main()
