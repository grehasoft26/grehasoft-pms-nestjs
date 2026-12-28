"""The fixed document design "logo_branding" (Logo & Branding Proposal, recreated from the Meral Exports PDF) and the
PACKAGE block in the proposal PDF generator (scripts/generate_proposal_pdf.py).

- document_design is validated (unknown values fail clearly) and only used for typed template content;
- the design draws its own pages: the original cover logo, header and watermark images, Poppins Light / SemiBold
  and Carlito, Word's synthetic bold in the closing;
- package fields (price, working days, deliverables) are content: editing them changes the text, never the design;
- the builder's colours / theme do not change a designed document;
- PACKAGE also renders in the classic look (templates without a design).
The page-by-page comparison with the original PDF is in src/modules/proposal-templates/document-starters.python.spec.ts
(text) and the scratch fidelity checks reported with the change.

Run: python -m unittest discover -s test/python -p "test_*.py"   (from the backend root)
"""
import copy
import importlib.util
import os
import re
import sys
import unittest

from pypdf import PdfReader

sys.dont_write_bytecode = True  # no scripts/__pycache__ (nest build copies scripts/ into dist)

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "generate_proposal_pdf.py")

spec = importlib.util.spec_from_file_location("generate_proposal_pdf_logo_branding", SCRIPT)
gen = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = gen
spec.loader.exec_module(gen)


def proposal():
    return {"id": 7, "title": "Logo Proposal", "leadName": "Acme", "items": [], "subtotal": 0, "discount": 0, "amount": 0}


def package(title, price, days, deliverables, **envelope):
    b = {"type": "PACKAGE", "title": title, "page_break_before": False,
         "data": {"deliverables_heading": "Deliverables", "deliverables": deliverables, "price": price, "working_days": days}}
    b.update(envelope)
    return b


def design_config(**overrides):
    blocks = {
        "b_cover_letter": {"type": "RICH_TEXT", "title": "Cover Letter", "page_break_before": True, "hide_title": True,
                           "data": {"format": "structured", "html": "<p></p><p></p><p>Dear Sir,</p><p></p><p>With reference to our discussion.</p><p>Warm Regards,<br/>Team GrehaSoft</p>"}},
        "b_logo_package": package("1. Logo Design Package", "₹5000", "4–7 working days",
                                  ["Custom logo concepts (2–3 options)", "Logo revisions (up to 3 rounds)"], page_break_before=True),
        "b_basic_branding": package("2. Basic Branding Package", "₹15000", "5–10 working days", ["Logo Design (3 concepts + revisions)"]),
        "b_add_ons": {"type": "RICH_TEXT", "title": "4. Optional Add-ons (If Required)", "page_break_before": False,
                      "data": {"format": "structured", "html": "<ul><li>Extra revision — ₹500</li></ul>"}},
        "b_terms": {"type": "TERMS_LIST", "title": "TERMS AND CONDITIONS:", "page_break_before": False,
                    "data": {"format": "structured", "numbered": True,
                             "clauses": [{"body": "<p><b>50% advance payment is required.</b></p>"},
                                         {"body": "<p>If the project is cancelled after work has commenced, the advance amount is non-refundable.</p>"}],
                             "closing": {"heading": "WISHING YOU A GREAT DAY!!", "show_date": False,
                                         "signatory_html": "<p>RAJI T SKARIAH<br/>GREHASOFT<br/><b>info@grehasoft.com</b></p>"}}},
    }
    config = {
        "content_schema": 1, "template": "corporate", "document_design": "logo_branding",
        "sections": ["cover", *blocks],
        "blocks": blocks,
        "cover_page": {"proposalDate": "27-03-2026", "place": "Kochi", "design": {
            "title": "Logo & Branding Proposal", "title_color": "#00B050", "title_underline": True, "label_color": "#05044A",
            "label_underline": True, "prepared_for": [{"text": "Meral Exports and Imports Pvt Ltd", "size": "large", "color": "#1AB728"}],
            "prepared_by": [{"text": "<b>GREHASOFT,</b>", "size": "medium", "color": "#0753F6"},
                            {"text": "<b>Website:</b> www.grehasoft.com", "size": "medium", "color": "#0753F6"}],
            "date_format": "DD-MM-YYYY", "date_color": "#0753F6"}},
    }
    config.update(overrides)
    return config


def render(config):
    path = gen.ProposalPDFGenerator(gen.ProposalMock(proposal()), config, media_root="").generate_pdf()
    try:
        reader = PdfReader(path)
        pages = []
        for page in reader.pages:
            resources = page.get("/Resources") or {}
            fonts = sorted(str(f.get_object().get("/BaseFont")).split("+")[-1] for f in (resources.get("/Font") or {}).values())
            images = len([x for x in (resources.get("/XObject") or {}).values() if x.get_object().get("/Subtype") == "/Image"])
            stream = page.get_contents().get_data() if page.get_contents() is not None else b""
            positions = []
            page.extract_text(visitor_text=lambda t, cm, tm, fd, fs: positions.append((round(tm[4] * cm[0] + cm[4], 1), round(tm[5] * cm[3] + cm[5], 1), t)) if t.strip() else None)
            pages.append({"text": " ".join((page.extract_text() or "").split()), "fonts": fonts, "images": images,
                          "stream": stream, "positions": positions, "size": [round(float(v), 1) for v in page.mediabox[2:]]})
        return pages
    finally:
        os.remove(path)


def first_y(page, prefix):
    return next(y for x, y, t in page["positions"] if t.strip().startswith(prefix))


class DocumentDesignValidationTest(unittest.TestCase):
    def test_unknown_or_malformed_designs_fail_clearly(self):
        for value in ("fancy", 1, True, ["logo_branding"]):
            with self.subTest(value=value):
                with self.assertRaises(gen.BlockRenderError) as ctx:
                    render(design_config(document_design=value))
                self.assertEqual(ctx.exception.path, "document_design")

    def test_legacy_configs_ignore_document_design(self):
        # Without content_schema the config is a legacy proposal: rendered by the unchanged classic path
        pages = render({"document_design": "logo_branding", "sections": ["pricing"]})
        self.assertTrue(all("Carlito" not in " ".join(p["fonts"]) for p in pages))

    def test_registries_include_package_and_the_design(self):
        self.assertEqual(gen.DOCUMENT_DESIGNS, ["logo_branding"])
        self.assertIn("PACKAGE", gen.BLOCK_RENDERERS)
        self.assertEqual(gen.BLOCK_LAYOUTS["PACKAGE"], [])


class LogoBrandingDesignTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pages = render(design_config())

    def test_a4_pages_with_the_original_images(self):
        self.assertTrue(all(p["size"] == [595.3, 841.9] for p in self.pages))
        # Cover: the logo and the watermark; later pages: the header and the watermark
        self.assertEqual([p["images"] for p in self.pages], [2] + [2] * (len(self.pages) - 1))

    def test_fonts_of_the_original(self):
        cover_fonts = " ".join(self.pages[0]["fonts"])
        for font in ("Poppins-SemiBold", "Carlito"):
            self.assertIn(font, cover_fonts)
        all_fonts = " ".join(" ".join(p["fonts"]) for p in self.pages)
        for font in ("Poppins-Bold", "Poppins-Light", "Carlito-Bold"):
            self.assertIn(font, all_fonts)

    def test_cover_text_and_line_positions(self):
        cover = self.pages[0]
        self.assertIn("Logo & Branding Proposal", cover["text"])
        self.assertIn("Meral Exports and Imports Pvt Ltd", cover["text"])
        self.assertIn("DATE: 27-03-2026", cover["text"])
        # Baselines measured from the original (points from the top: 280.2 title, 346.8 "Prepared For:")
        height = 841.89
        self.assertAlmostEqual(height - first_y(cover, "Prepared For"), 346.8, delta=0.3)
        self.assertAlmostEqual(height - first_y(cover, "Meral"), 378.7, delta=0.3)

    def test_packages_cost_lines_and_terms(self):
        text = " ".join(p["text"] for p in self.pages)
        self.assertRegex(text, r"Cost\s*:\s*₹\s*5000\s*,\s*4–7 working days")
        self.assertRegex(text, r"Cost\s*:\s*₹\s*15000\s*,\s*5–10 working days")
        self.assertIn("TERMS AND CONDITIONS:", text)
        self.assertIn("non-", text)

    def test_closing_uses_synthetic_bold(self):
        last = self.pages[-1]
        self.assertIn("WISHING YOU A GREAT DAY!!", last["text"])
        self.assertIn(b"2 Tr", last["stream"])

    def test_editing_package_details_changes_the_text_not_the_design(self):
        config = design_config()
        pkg = config["blocks"]["b_logo_package"]["data"]
        pkg["price"] = "₹7500"
        pkg["working_days"] = "3–5 working days"
        pkg["deliverables"] = ["One concept", "Two revisions", "Source files"]
        edited = render(config)
        text = " ".join(p["text"] for p in edited)
        self.assertRegex(text, r"Cost\s*:\s*₹\s*7500\s*,\s*3–5 working days")
        self.assertIn("Source files", text)
        self.assertNotIn("4–7 working days", text)
        # Same pages, images, fonts and positions of the fixed parts
        self.assertEqual(len(edited), len(self.pages))
        self.assertEqual([p["images"] for p in edited], [p["images"] for p in self.pages])
        self.assertEqual([p["fonts"] for p in edited], [p["fonts"] for p in self.pages])
        self.assertEqual(edited[0]["stream"], self.pages[0]["stream"])
        self.assertEqual(first_y(edited[2], "Logo Design Package"), first_y(self.pages[2], "Logo Design Package"))
        self.assertEqual(first_y(edited[2], "Deliverables"), first_y(self.pages[2], "Deliverables"))

    def test_builder_colours_and_theme_do_not_change_the_design(self):
        restyled = render(design_config(template="modern", colors={"primary": "#FF0000", "secondary": "#00FF00"}))
        self.assertEqual([p["stream"] for p in restyled], [p["stream"] for p in self.pages])

    def test_long_package_values_wrap_instead_of_overflowing(self):
        config = design_config()
        config["blocks"]["b_logo_package"]["data"].update(price="₹" + "9" * 59, working_days="d" * 60)
        text = " ".join(p["text"] for p in render(config))
        self.assertIn("9" * 20, text)


class PackageClassicLookTest(unittest.TestCase):
    def test_package_renders_without_a_design(self):
        config = {"content_schema": 1, "sections": ["b_p"], "cover_page": {"proposalDate": "01-02-2027"},
                  "blocks": {"b_p": package("Logo Design Package", "₹5000", "4–7 working days", ["Concepts", "<b>Revisions</b>"])}}
        config["blocks"]["b_p"]["data"]["description"] = "For a new brand."
        pages = render(config)
        text = " ".join(p["text"] for p in pages)
        for expected in ("Logo Design Package", "For a new brand.", "Deliverables", "Concepts", "Revisions",
                         "Cost: ₹5000, 4–7 working days"):
            self.assertIn(expected, text)
        self.assertTrue(all("Carlito" not in " ".join(p["fonts"]) for p in pages))

    def test_invalid_package_data_fails_with_its_path(self):
        config = {"content_schema": 1, "sections": ["b_p"], "cover_page": {},
                  "blocks": {"b_p": package("P", None, "", ["x"])}}
        del config["blocks"]["b_p"]["data"]["price"]
        with self.assertRaises(gen.BlockRenderError) as ctx:
            render(config)
        self.assertEqual(ctx.exception.path, "blocks.b_p.data.price")


if __name__ == "__main__":
    unittest.main()
