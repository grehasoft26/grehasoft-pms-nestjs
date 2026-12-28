"""Typed template blocks in the proposal PDF generator (scripts/generate_proposal_pdf.py), Proposal Template
Management Phase 3: block rendering, validation, section order with blocks, and legacy parity.

Legacy parity compares the current generator with a frozen copy of the generator as it was before Phase 3
(test/python/fixtures/legacy_generate_proposal_pdf.py): for legacy configs the section order and the text of
every page must be identical.

Run: python -m unittest discover -s test/python -p "test_*.py"   (from the backend root)
Also run by Jest through src/core/proposal-pdf.python.spec.ts.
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
LEGACY_SCRIPT = os.path.join(os.path.dirname(__file__), "fixtures", "legacy_generate_proposal_pdf.py")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


gen = load("generate_proposal_pdf_current", SCRIPT)
legacy = load("generate_proposal_pdf_legacy_baseline", LEGACY_SCRIPT)
# The frozen copy looks for fonts and images (logo, header banner, watermark) relative to its own folder; give it
# the real ones, as if it were still scripts/generate_proposal_pdf.py (both functions are unchanged by Phase 3)
legacy.setup_poppins_fonts = gen.setup_poppins_fonts
legacy.find_asset = gen.find_asset


def proposal(items=None, discount=0, amount=None, **extra):
    items = items if items is not None else [{"service": "Business Website", "description": "Five pages", "cost": 30000}]
    sub = sum(float(i["cost"]) for i in items)
    data = {"id": 7, "title": "Acme Website", "leadName": "Jane Cooper", "items": items,
            "subtotal": sub, "discount": discount, "amount": amount if amount is not None else sub - discount}
    data.update(extra)
    return data


def render_pages(module, proposal_data, builder_config):
    path = module.ProposalPDFGenerator(module.ProposalMock(proposal_data), builder_config, media_root="").generate_pdf()
    try:
        return [" ".join((page.extract_text() or "").split()) for page in PdfReader(path).pages]
    finally:
        os.remove(path)


def render_text(proposal_data, builder_config):
    return " ".join(render_pages(gen, proposal_data, builder_config))


def blocks_config(blocks, sections=None, **extra):
    config = {"content_schema": 1, "blocks": blocks, "sections": sections if sections is not None else list(blocks),
              "cover_page": {"proposalDate": "01-02-2027"}}
    config.update(extra)
    return config


def block(block_type, data, title="Block Title", **envelope):
    b = {"type": block_type, "title": title, "data": data}
    b.update(envelope)
    return b


# --------------------------------------------------------------------------------------------------------------
# Legacy parity
# --------------------------------------------------------------------------------------------------------------

LEGACY_CONFIGS = {
    "empty config (oldest proposals)": {},
    "builder defaults with aliases": {
        "template": "corporate", "colors": {"primary": "#0753F6", "secondary": "#6B7280"},
        "sections": ["cover", "cover_letter", "project_overview", "scope", "website_structure", "deliverables", "pricing",
                     "additional_charges", "maintenance_cost", "terms_conditions"],
        "cover_page": {"title": "Acme Website Proposal", "subtitle": "Business Proposal", "showSubtitle": True,
                       "preparedForName": "Jane Cooper", "preparedForCompany": "Acme Ltd", "proposalDate": "December 23, 2026"},
        "cover_letter": "<p>Dear {client_name} of {company_name},</p><p>About {project_name}.</p>",
        "project_overview": "<p>Overview <b>bold</b></p>", "scope_of_work": "<ul><li>One</li><li>Two</li></ul>",
        "website_structure": "<p>Home, About</p>",
        "deliverables": [{"phase": "Discovery", "timeline": "Week 1", "details": "Workshops"}],
        "payment_terms": {"advance": 40, "development": 40, "deployment": 20},
        "pricing": {"items": [{"service": "Business Website", "cost": 30000, "qty": 2, "unit": "page", "rate": 15000}]},
    },
    "only pricing enabled (fixed pages appended)": {"sections": ["pricing"]},
    "custom order with fixed pages in the middle": {
        "sections": ["terms_conditions", "pricing", "cover", "maintenance_cost", "features", "additional_charges"]},
    "duplicates and unknown ids": {"sections": ["scope", "scope_of_work", "thank_you", 42, "pricing", "pricing", "overview"]},
    "stray blocks without content_schema are ignored as before": {
        "sections": ["cover", "b_intro", "pricing"],
        "blocks": {"b_intro": {"type": "TEXT", "title": "Should not print", "data": {"text": "Should not print"}}},
        "source_template": {"template_id": 1},
    },
    "other style and colours": {"template": "modern", "colors": {"primary": "#112233"}, "sections": ["cover", "pricing"]},
}


class LegacyParityTest(unittest.TestCase):
    def test_section_order_is_unchanged_for_legacy_inputs(self):
        inputs = [None, [], "cover", {"a": 1}, ["pricing"], ["terms_conditions", "pricing"], ["b_intro", "pricing"],
                  ["scope", "scope_of_work", "features", "website_structure", "pricing", "pricing", "thank_you", 42, "overview"],
                  list(gen.RENDERABLE_SECTIONS), list(reversed(gen.RENDERABLE_SECTIONS))]
        for raw in inputs:
            with self.subTest(raw=raw):
                self.assertEqual(gen.resolve_section_order(raw), legacy.resolve_section_order(raw))

    def test_legacy_constants_and_renderers_are_kept(self):
        self.assertEqual(gen.RENDERABLE_SECTIONS, legacy.RENDERABLE_SECTIONS)
        self.assertEqual(gen.SECTION_ALIASES, legacy.SECTION_ALIASES)
        self.assertEqual(gen.FIXED_SECTIONS, legacy.FIXED_SECTIONS)
        for name in [n for n in dir(legacy.ProposalPDFGenerator) if n.startswith("draw_")]:
            self.assertTrue(hasattr(gen.ProposalPDFGenerator, name), name)

    def test_legacy_pdfs_have_identical_pages(self):
        proposals = {
            "lead with one item": proposal(),
            "client, several items and a discount": proposal(
                items=[{"service": "Business Website", "description": "Five pages", "cost": 30000},
                       {"service": "SEO", "description": "", "cost": 918}],
                discount=918, client={"name": "John Client", "company_name": "Client Co"}),
            "no items": proposal(items=[], amount=0),
        }
        for config_name, config in LEGACY_CONFIGS.items():
            for proposal_name, data in proposals.items():
                with self.subTest(config=config_name, proposal=proposal_name):
                    expected = render_pages(legacy, data, json.loads(json.dumps(config)))
                    actual = render_pages(gen, data, json.loads(json.dumps(config)))
                    self.assertEqual(len(actual), len(expected))
                    self.assertEqual(actual, expected)

    def test_stray_blocks_are_not_rendered_without_content_schema(self):
        text = render_text(proposal(), LEGACY_CONFIGS["stray blocks without content_schema are ignored as before"])
        self.assertNotIn("Should not print", text)
        self.assertIn("TERMS AND CONDITIONS", text)  # legacy fixed pages still appended


# --------------------------------------------------------------------------------------------------------------
# Section order with blocks
# --------------------------------------------------------------------------------------------------------------

class BlockSectionOrderTest(unittest.TestCase):
    blocks = {"b_intro": {}, "b_terms": {}, "b_hidden": {}}

    def test_mixed_legacy_and_block_ids_keep_the_saved_order(self):
        order = gen.resolve_section_order(["cover", "b_intro", "scope", "pricing", "b_terms"], self.blocks)
        self.assertEqual(order, ["cover", "b_intro", "scope_of_work", "pricing", "b_terms"])

    def test_fixed_pages_are_not_appended_for_block_content(self):
        order = gen.resolve_section_order(["b_intro"], self.blocks)
        self.assertEqual(order, ["b_intro"])
        for fixed in gen.FIXED_SECTIONS:
            self.assertNotIn(fixed, order)

    def test_disabled_blocks_and_duplicates(self):
        order = gen.resolve_section_order(["b_intro", "b_intro", "cover", "cover", "pricing", "scope", "scope_of_work"], self.blocks)
        self.assertEqual(order, ["b_intro", "cover", "pricing", "scope_of_work"])
        self.assertNotIn("b_hidden", order)

    def test_unknown_ids(self):
        self.assertEqual(gen.resolve_section_order(["thank_you", 3, None, "b_intro"], self.blocks), ["b_intro"])
        with self.assertRaises(gen.BlockRenderError) as ctx:
            gen.resolve_section_order(["b_intro", "b_missing"], self.blocks)
        self.assertEqual(ctx.exception.path, "sections[1]")
        with self.assertRaises(gen.BlockRenderError):
            gen.resolve_section_order("b_intro", self.blocks)

    def test_rendered_pdf_follows_mixed_order_without_duplicates_or_disabled_blocks(self):
        blocks = {
            "b_intro": block("TEXT", {"text": "Intro text"}, title="Block Intro"),
            "b_hidden": block("TEXT", {"text": "Hidden text"}, title="Block Hidden"),
            "b_terms": block("TERMS_LIST", {"numbered": True, "clauses": [{"title": "Only", "body": "Body"}]}, title="Block Terms"),
        }
        text = render_text(proposal(), blocks_config(blocks, ["b_terms", "pricing", "b_intro", "b_intro", "pricing"]))
        positions = [text.find(s) for s in ("Block Terms", "Financial Investment", "Block Intro")]
        self.assertNotIn(-1, positions)
        self.assertEqual(positions, sorted(positions))
        self.assertEqual(text.count("Block Intro"), 1)
        self.assertEqual(text.count("Financial Investment"), 1)
        self.assertNotIn("Hidden text", text)
        self.assertNotIn("Additional Charges", text)       # no legacy fixed page appended
        self.assertNotIn("TERMS AND CONDITIONS", text)

    def test_page_break_before(self):
        blocks = {
            "b_one": block("TEXT", {"text": "First body"}, title="First Block"),
            "b_two": block("TEXT", {"text": "Second body"}, title="Second Block", page_break_before=False),
            "b_three": block("TEXT", {"text": "Third body"}, title="Third Block"),
        }
        pages = render_pages(gen, proposal(), blocks_config(blocks))
        self.assertEqual(len(pages), 2)
        self.assertIn("Second Block", pages[0])
        self.assertIn("Third Block", pages[1])

    def test_nothing_to_render_is_an_error(self):
        with self.assertRaises(gen.BlockRenderError):
            render_text(proposal(), blocks_config({"b_one": block("TEXT", {"text": "x"})}, []))


# --------------------------------------------------------------------------------------------------------------
# Validation (unknown types, invalid structures)
# --------------------------------------------------------------------------------------------------------------

class BlockValidationTest(unittest.TestCase):
    def assert_error(self, blocks, path, sections=None):
        with self.assertRaises(gen.BlockRenderError) as ctx:
            render_text(proposal(), blocks_config(blocks, sections))
        self.assertEqual(ctx.exception.path, path)
        return ctx.exception

    def test_registry_matches_the_typescript_block_types(self):
        self.assertEqual(sorted(gen.BLOCK_RENDERERS), sorted([
            "TEXT", "RICH_TEXT", "BULLET_LIST", "FEATURE_LIST", "PRICING_TABLE", "PACKAGE_CARDS", "PACKAGE",
            "MILESTONE_TABLE", "CALLOUT", "TERMS_LIST", "TABLE"]))
        self.assertEqual(sorted(gen.BLOCK_RENDERERS), sorted(gen.BLOCK_LAYOUTS))
        self.assertEqual(sorted(gen.BLOCK_RENDERERS), sorted(gen.BLOCK_VALIDATORS))

    def test_unknown_and_deferred_block_types_fail_clearly(self):
        error = self.assert_error({"b_x": block("SCRIPT", {"code": "import os"})}, "blocks.b_x.type")
        self.assertIn("Unknown block type 'SCRIPT'", str(error))
        error = self.assert_error({"b_x": block("IMAGE_GALLERY", {"images": []})}, "blocks.b_x.type")
        self.assertIn("not supported yet", str(error))
        self.assert_error({"b_x": block(["TEXT"], {"text": "x"})}, "blocks.b_x.type")
        self.assert_error({"b_x": block("__class__", {})}, "blocks.b_x.type")

    def test_disabled_blocks_are_validated_too(self):
        self.assert_error({"b_ok": block("TEXT", {"text": "x"}), "b_bad": block("NOPE", {})}, "blocks.b_bad.type", ["b_ok"])

    def test_invalid_structures(self):
        cases = [
            ({"B_Upper": block("TEXT", {"text": "x"})}, "blocks.B_Upper"),
            ({"b_x": "not an object"}, "blocks.b_x"),
            ({"b_x": dict(block("TEXT", {"text": "x"}), script="x")}, "blocks.b_x.script"),
            ({"b_x": block("TEXT", {"text": "x"}, title=None)}, "blocks.b_x.title"),
            ({"b_x": block("TEXT", {"text": "x"}, title="t" * 121)}, "blocks.b_x.title"),
            ({"b_x": block("TEXT", {"text": "x"}, layout="grid_2")}, "blocks.b_x.layout"),
            ({"b_x": block("BULLET_LIST", {"items": ["x"]}, layout="grid_2")}, "blocks.b_x.layout"),
            ({"b_x": block("TEXT", {"text": "x"}, page_break_before="yes")}, "blocks.b_x.page_break_before"),
            ({"b_x": block("TEXT", None)}, "blocks.b_x.data"),
            ({"b_x": block("TEXT", {"text": 5})}, "blocks.b_x.data.text"),
            ({"b_x": block("TEXT", {"text": "x" * 10001})}, "blocks.b_x.data.text"),
            ({"b_x": block("TEXT", {"text": "x", "html": "<b>"})}, "blocks.b_x.data.html"),
            ({"b_x": block("RICH_TEXT", {"html": "x" * 20001})}, "blocks.b_x.data.html"),
            ({"b_x": block("BULLET_LIST", {"items": "x"})}, "blocks.b_x.data.items"),
            ({"b_x": block("BULLET_LIST", {"items": ["x"] * 101})}, "blocks.b_x.data.items"),
            ({"b_x": block("BULLET_LIST", {"items": [{"a": 1}]})}, "blocks.b_x.data.items[0]"),
            ({"b_x": block("FEATURE_LIST", {"items": [{"title": "x", "desc": "y", "icon": "z"}]})}, "blocks.b_x.data.items[0].icon"),
            ({"b_x": block("PRICING_TABLE", {"show_line_detail": True})}, "blocks.b_x.data.show_tax_column"),
            ({"b_x": block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": False, "rows": []})}, "blocks.b_x.data.rows"),
            ({"b_x": block("PACKAGE_CARDS", {"packages": [{"name": "x", "features": [], "price": -1}]})}, "blocks.b_x.data.packages[0].price"),
            ({"b_x": block("PACKAGE_CARDS", {"packages": [{"name": "x", "features": [], "price": True}]})}, "blocks.b_x.data.packages[0].price"),
            ({"b_x": block("PACKAGE_CARDS", {"packages": [{"name": "x", "features": [], "period": "weekly"}]})}, "blocks.b_x.data.packages[0].period"),
            ({"b_x": block("PACKAGE_CARDS", {"packages": [{"name": "x", "features": []}] * 5})}, "blocks.b_x.data.packages"),
            ({"b_x": block("MILESTONE_TABLE", {"kind": "invoice", "rows": []})}, "blocks.b_x.data.kind"),
            ({"b_x": block("MILESTONE_TABLE", {"kind": "payment", "rows": [{"label": "A", "percent": 0}]})}, "blocks.b_x.data.rows[0].percent"),
            ({"b_x": block("MILESTONE_TABLE", {"kind": "payment", "rows": [{"label": "A", "percent": "50"}]})}, "blocks.b_x.data.rows[0].percent"),
            ({"b_x": block("MILESTONE_TABLE", {"kind": "delivery", "rows": [{"phase": "A", "percent": 5}]})}, "blocks.b_x.data.rows[0].percent"),
            ({"b_x": block("CALLOUT", {"tone": "danger", "text": "x"})}, "blocks.b_x.data.tone"),
            ({"b_x": block("TERMS_LIST", {"clauses": [], "numbered": "yes"})}, "blocks.b_x.data.numbered"),
            ({"b_x": block("TERMS_LIST", {"clauses": [{"title": "t", "body": "b" * 3000}] * 14, "numbered": True})}, "blocks.b_x.data.clauses"),
            ({"b_x": block("TERMS_LIST", {"clauses": [], "numbered": True, "closing": {"heading": "x", "eval": "1"}})}, "blocks.b_x.data.closing.eval"),
        ]
        for blocks, path in cases:
            with self.subTest(path=path):
                self.assert_error(blocks, path)

    def test_unsupported_content_schema(self):
        for schema in (2, "1", True, None):
            with self.subTest(schema=schema):
                with self.assertRaises(gen.BlockRenderError) as ctx:
                    gen.template_block_mode({"content_schema": schema, "blocks": {}})
                self.assertEqual(ctx.exception.path, "content_schema")
        with self.assertRaises(gen.BlockRenderError):
            gen.template_block_mode({"content_schema": 1, "blocks": []})
        self.assertFalse(gen.template_block_mode({"blocks": {"b_x": {}}}))

    def test_cli_reports_block_errors_without_writing_a_pdf(self):
        with tempfile.TemporaryDirectory() as tmp:
            input_path = os.path.join(tmp, "in.json")
            output_path = os.path.join(tmp, "out.pdf")
            with open(input_path, "w", encoding="utf-8") as f:
                json.dump({"proposal": proposal(), "builder_config": blocks_config({"b_x": block("EVAL", {})}), "media_root": ""}, f)
            result = subprocess.run([sys.executable, "-B", SCRIPT, input_path, output_path], capture_output=True, text=True, timeout=120)
            self.assertEqual(result.returncode, 2)
            self.assertIn("TEMPLATE_BLOCK_ERROR: blocks.b_x.type: Unknown block type 'EVAL'", result.stderr)
            self.assertFalse(os.path.exists(output_path))


# --------------------------------------------------------------------------------------------------------------
# Block rendering
# --------------------------------------------------------------------------------------------------------------

class BlockRenderingTest(unittest.TestCase):
    def render_one(self, b, proposal_data=None, **extra):
        return render_text(proposal_data or proposal(), blocks_config({"b_one": b}, **extra))

    def test_text(self):
        text = self.render_one(block("TEXT", {"text": "Line one\nLine two\n\nSecond <b>para</b> & more"}, title="Intro <Title>"))
        for s in ("Intro <Title>", "Line one", "Line two", "Second <b>para</b> & more"):
            self.assertIn(s, text)  # plain text: markup is printed, never interpreted

    def test_rich_text_uses_the_allowlist(self):
        html = ('<p><b>Bold</b> and <i>italic</i></p><script>alert(1)</script><p onclick="x">Attr</p>'
                '<img src="http://example.com/x.png"><p>{% for x in y %}{{ 7*7 }}</p>')
        text = self.render_one(block("RICH_TEXT", {"html": html}))
        self.assertIn("Bold and italic", text)
        self.assertIn("<script>alert(1)</script>", text)     # escaped and printed as text, not executed
        self.assertIn('<img src="http://example.com/x.png">', text)  # no image fetched
        self.assertIn("{% for x in y %}{{ 7*7 }}", text)      # no template engine
        self.assertNotIn("49", text)

    def test_rich_text_with_broken_markup_falls_back_to_plain_text(self):
        text = self.render_one(block("RICH_TEXT", {"html": "<p><b>Unclosed bold</p><p>Next</p>"}))
        self.assertIn("Unclosed bold", text)
        self.assertIn("Next", text)

    def test_bullet_list_layouts(self):
        items = ["First <b>item</b>", "Second <script>x</script>", "Third"]
        for layout, marker in (("bullets", "•"), ("numbered", "1."), ("two_column", "•")):
            with self.subTest(layout=layout):
                text = self.render_one(block("BULLET_LIST", {"items": items}, layout=layout))
                self.assertIn("First item", text)                    # inline bold kept
                self.assertIn("Second <script>x</script>", text)     # other tags escaped
                self.assertIn(marker, text)
        self.assertIn("3. Third", self.render_one(block("BULLET_LIST", {"items": items}, layout="numbered")))

    def test_feature_list_layouts(self):
        items = [{"title": f"Feature {i}", "desc": f"Description {i}"} for i in range(1, 6)] + [{"title": "No desc"}]
        for layout in ("grid_2", "grid_3", "list", None):
            with self.subTest(layout=layout):
                b = block("FEATURE_LIST", {"items": items}, layout=layout) if layout else block("FEATURE_LIST", {"items": items})
                text = self.render_one(b)
                for i in range(1, 6):
                    self.assertIn(f"Feature {i}", text)
                    self.assertIn(f"Description {i}", text)
                self.assertIn("No desc", text)

    def test_callout_with_render_tokens(self):
        payment = block("MILESTONE_TABLE", {"kind": "payment", "rows": [{"label": "Advance", "percent": 100, "due": "on signing"}]})
        blocks = {"b_one": block("CALLOUT", {"tone": "warning", "text": "Total {{proposal_total}}; {{payment_schedule}}; {{client_name}} <u>u</u>"}),
                  "b_payment": payment}
        text = render_text(proposal(amount=12345.5, items=[{"service": "S", "cost": 12345.5}]), blocks_config(blocks, ["b_one"]))
        self.assertIn("Total Rs 12,345.50", text)
        self.assertIn("100% Advance: on signing", text)
        self.assertIn("{{client_name}}", text)  # fill-once tokens are replaced at creation, never here

    def test_terms_list(self):
        payment = block("MILESTONE_TABLE", {"kind": "payment", "rows": [
            {"label": "Advance", "percent": 50, "due": "payable immediately."}, {"label": "Final", "percent": 50}]})
        terms = block("TERMS_LIST", {
            "numbered": True,
            "clauses": [{"title": "Payment Terms", "body": "Scheduled as follows:<br/>{{payment_schedule}}"},
                        {"title": "Total {{proposal_total}}", "body": "<p>One</p><p>Two</p>"}],
            "closing": {"heading": "WISHING YOU A GREAT DAY!!", "signatory_html": "<b>SIGNER</b><br/>+91 000", "show_date": True},
        }, title="TERMS AND CONDITIONS")
        text = render_text(proposal(), blocks_config({"b_terms": terms, "b_pay": payment}, ["b_terms"]))
        for s in ("TERMS AND CONDITIONS", "1. Payment Terms", "• 50% Advance: payable immediately.", "• 50% Final",
                  "2. Total Rs 30,000.00", "One", "Two", "WISHING YOU A GREAT DAY!!", "SIGNER", "01-02-2027"):
            self.assertIn(s, text)

        unnumbered = dict(terms, data=dict(terms["data"], numbered=False, closing={"show_date": False}))
        text = render_text(proposal(), blocks_config({"b_terms": unnumbered}))
        self.assertIn("Payment Terms", text)
        self.assertNotIn("1. Payment Terms", text)
        self.assertNotIn("01-02-2027", text)
        self.assertIn("Scheduled as follows:", text)  # no payment table: the token prints nothing

    def test_package_cards_are_display_only(self):
        packages = [
            {"name": "Basic", "price": 10000, "period": "monthly", "features": ["5 keywords", "Report"]},
            {"name": "Pro", "price": 25000, "period": "yearly", "features": ["20 keywords"], "highlighted": True},
            {"name": "Custom", "price_label": "On request", "features": []},
            {"name": "Setup", "price": 500, "period": "one_time", "features": ["Once"]},
        ]
        for layout in ("cards", "table"):
            with self.subTest(layout=layout):
                text = self.render_one(block("PACKAGE_CARDS", {"packages": packages, "footnote": "Prices exclude GST."}, layout=layout))
                for s in ("Basic", "Rs 10,000.00 per month", "Rs 25,000.00 per year", "On request", "Rs 500.00 (one-time)",
                          "• 5 keywords", "Prices exclude GST."):
                    self.assertIn(s, text)

    def test_package_features_without_bullets(self):
        packages = [{"name": "Plain", "price_label": "-", "bullets": False, "features": ["Line A", "Line B"]},
                    {"name": "Dotted", "features": ["Line C"]}]
        for layout in ("cards", "table"):
            with self.subTest(layout=layout):
                text = self.render_one(block("PACKAGE_CARDS", {"packages": packages}, layout=layout))
                self.assertIn("Line A", text)
                self.assertNotIn("• Line A", text)
                self.assertNotIn("• Line B", text)
                self.assertIn("• Line C", text)

    def test_display_options_hide_title_and_subtitle(self):
        hidden = block("RICH_TEXT", {"html": "<p>Body only</p>"}, title="Hidden Heading", hide_title=True)
        text = self.render_one(hidden)
        self.assertIn("Body only", text)
        self.assertNotIn("Hidden Heading", text)

        with_sub = block("RICH_TEXT", {"html": "<p>Body</p>"}, title="Shown Heading", subtitle="(* <b>grey</b> line)")
        text = self.render_one(with_sub)
        self.assertIn("Shown Heading (* <b>grey</b> line) Body", text)  # under the heading; markup printed as text

        # A subtitle still prints when the heading is hidden; a block continuing a page works the same way
        both = block("CALLOUT", {"tone": "note", "text": "Note text"}, title="Gone", hide_title=True, subtitle="Sub only",
                     page_break_before=False)
        text = self.render_one(both)
        self.assertNotIn("Gone", text)
        self.assertIn("Sub only", text)

    def test_display_options_are_validated(self):
        for key, value in (("hide_title", "yes"), ("subtitle", 5), ("subtitle", "x" * 201)):
            with self.subTest(key=key):
                b = block("TEXT", {"text": "t"})
                b[key] = value
                with self.assertRaises(gen.BlockRenderError):
                    render_text(proposal(), blocks_config({"b_one": b}))
        bad_pkg = block("PACKAGE_CARDS", {"packages": [{"name": "P", "features": [], "bullets": "no"}]})
        with self.assertRaises(gen.BlockRenderError):
            render_text(proposal(), blocks_config({"b_one": bad_pkg}))

    def test_packages_are_never_added_to_the_proposal_total(self):
        blocks = {
            "b_price": block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": False}, title="Investment"),
            "b_pkg": block("PACKAGE_CARDS", {"packages": [{"name": "Retainer", "price": 99999, "period": "monthly", "features": []}]}),
        }
        text = render_text(proposal(), blocks_config(blocks))
        self.assertIn("Grand Total Rs 30,000.00", text)
        self.assertNotIn("Rs 129,999.00", text)

    def test_empty_content_renders_headings_only(self):
        blocks = {
            "b_text": block("TEXT", {"text": ""}, title="Empty Text"),
            "b_rich": block("RICH_TEXT", {"html": ""}, title="Empty Rich"),
            "b_bullets": block("BULLET_LIST", {"items": []}, title="Empty Bullets", layout="two_column"),
            "b_features": block("FEATURE_LIST", {"items": []}, title="Empty Features"),
            "b_packages": block("PACKAGE_CARDS", {"packages": []}, title="Empty Packages"),
            "b_delivery": block("MILESTONE_TABLE", {"kind": "delivery", "rows": []}, title="Empty Delivery"),
            "b_payment": block("MILESTONE_TABLE", {"kind": "payment", "rows": []}, title="Empty Payment"),
            "b_callout": block("CALLOUT", {"tone": "info", "text": ""}, title="Empty Callout"),
            "b_terms": block("TERMS_LIST", {"clauses": [], "numbered": True}, title="Empty Terms"),
        }
        text = render_text(proposal(), blocks_config(blocks))
        for b in blocks.values():
            self.assertIn(b["title"], text)


class PricingAndMilestonesTest(unittest.TestCase):
    def test_payment_amounts_follow_the_proposal_amount(self):
        self.assertEqual(gen.payment_amounts_paise([50, 30, 20], 100000), [5000000, 3000000, 2000000])
        # Remainder on the last row: the rows add up to the amount exactly
        self.assertEqual(gen.payment_amounts_paise([33.33, 33.33, 33.34], 1000.01), [33330, 33330, 33341])
        self.assertEqual(gen.payment_amounts_paise([50, 50], 999.99), [50000, 49999])
        self.assertEqual(sum(gen.payment_amounts_paise([12.5, 12.5, 75], 1234.57)), 123457)
        # Percentages that do not add up to 100 (a draft preview): each row on its own, no remainder
        self.assertEqual(gen.payment_amounts_paise([50, 30], 1000), [50000, 30000])
        self.assertEqual(gen.payment_amounts_paise([50, 50], 0), [0, 0])
        self.assertEqual(gen.payment_amounts_paise([], 1000), [])

    def test_payment_table_uses_the_saved_amount_not_the_items(self):
        # amount is authoritative even if it differs from the items (e.g. after a proposal-level discount)
        b = block("MILESTONE_TABLE", {"kind": "payment", "rows": [
            {"label": "Advance", "percent": 50, "due": "On signing"}, {"label": "Development", "percent": 30},
            {"label": "Launch", "percent": 20}]}, title="Payment Schedule")
        text = render_text(proposal(discount=5000), blocks_config({"b_pay": b}))
        for s in ("Advance On signing 50% Rs 12,500.00", "Development 30% Rs 7,500.00", "Launch 20% Rs 5,000.00",
                  "Total 100% Rs 25,000.00"):
            self.assertIn(s, text)

    def test_pricing_table_prints_the_saved_items_and_totals(self):
        saved = proposal(items=[{"service": "SEO", "description": "Monthly", "cost": 918},
                                {"service": "Hosting", "description": "", "cost": 0}], discount=18)
        meta = {"items": [{"service": "SEO", "cost": 918, "qty": 2, "unit": "month", "rate": 500, "discount": 100, "tax": 18},
                          {"service": "Hosting", "cost": 0, "qty": 1, "rate": 0}]}
        b = block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": True, "note": "Taxes as applicable."},
                  title="Investment")
        text = render_text(saved, blocks_config({"b_price": b}, pricing=meta))
        for s in ("Investment", "Service Item Description Tax Cost (INR)", "2 month x Rs 500.00 - Rs 100.00 discount + Rs 18.00 tax",
                  "Rs 18.00 Rs 918.00", "Subtotal Rs 918.00", "Discount Rs 18.00", "Grand Total Rs 900.00", "Taxes as applicable."):
            self.assertIn(s, text)

        plain = block("PRICING_TABLE", {"show_line_detail": False, "show_tax_column": False}, title="Investment")
        text = render_text(saved, blocks_config({"b_price": plain}, pricing=meta))
        self.assertNotIn("2 month x", text)
        self.assertNotIn("Tax Cost", text)
        self.assertIn("Grand Total Rs 900.00", text)

    def test_stale_builder_pricing_is_not_printed(self):
        saved = proposal(items=[{"service": "Business Website", "description": "", "cost": 45000}], discount=5000)
        stale = {"items": [{"service": "Business Website", "cost": 30000, "qty": 1, "rate": 30000}], "amount": 30000}
        b = block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": True})
        text = render_text(saved, blocks_config({"b_price": b}, pricing=stale))
        self.assertIn("Rs 45,000.00", text)
        self.assertIn("Grand Total Rs 40,000.00", text)
        self.assertNotIn("Rs 30,000.00", text)

    def test_pricing_table_without_items(self):
        b = block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": False})
        text = render_text(proposal(items=[], amount=0), blocks_config({"b_price": b}))
        self.assertIn("Professional development services", text)
        self.assertIn("Grand Total Rs 0.00", text)


class LongContentTest(unittest.TestCase):
    """Maximum sizes from the TypeScript registry, and content longer than a page."""

    def test_maximum_length_content_renders_across_pages(self):
        blocks = {
            "b_text": block("TEXT", {"text": ("Long text paragraph. " * 476)[:10000]}, title="T" * 120),
            "b_rich": block("RICH_TEXT", {"html": ("<p>" + "Rich paragraph text. " * 40 + "</p>") * 23}),
            "b_bullets": block("BULLET_LIST", {"items": ["b" * 499 + str(i % 10) for i in range(100)]}, layout="two_column"),
            "b_features": block("FEATURE_LIST", {"items": [{"title": "f" * 120, "desc": "d" * 600}] * 60}, layout="grid_3"),
            "b_cards": block("PACKAGE_CARDS", {"packages": [{"name": "n" * 60, "price_label": "p" * 60, "features": ["x" * 200] * 15,
                                                              "highlighted": i == 0} for i in range(4)], "footnote": "z" * 500}),
            "b_table": block("PACKAGE_CARDS", {"packages": [{"name": "n" * 60, "features": ["x" * 200] * 15}] * 4}, layout="table"),
            "b_delivery": block("MILESTONE_TABLE", {"kind": "delivery", "rows": [
                {"phase": "p" * 120, "timeline": "t" * 60, "details": "d" * 600}] * 20}),
            "b_payment": block("MILESTONE_TABLE", {"kind": "payment", "rows": [
                {"label": "l" * 120, "percent": 5, "due": "u" * 120}] * 20}),
            "b_callout": block("CALLOUT", {"tone": "success", "text": "c " * 500}),
            "b_terms": block("TERMS_LIST", {"numbered": True, "clauses": [{"title": "t" * 150, "body": "Clause body. " * 76}] * 40,
                                            "closing": {"heading": "h" * 150, "signatory_html": "s " * 1000, "show_date": True}}),
        }
        pages = render_pages(gen, proposal(), blocks_config(blocks))
        self.assertGreater(len(pages), 20)

    def test_tables_continue_on_the_next_page_with_their_header(self):
        rows = [{"phase": f"Phase {i:02d}", "timeline": "Week", "details": "Details " * 60} for i in range(1, 21)]
        pages = render_pages(gen, proposal(), blocks_config({"b_del": block("MILESTONE_TABLE", {"kind": "delivery", "rows": rows})}))
        self.assertGreater(len(pages), 1)
        self.assertGreater(sum(page.count("Phase / Milestone") for page in pages), 1)  # header repeated
        text = " ".join(pages)
        for i in range(1, 21):
            self.assertIn(f"Phase {i:02d}", text)

    def test_long_pricing_table_continues_on_the_next_page(self):
        items = [{"service": f"Service {i:02d}", "description": "Description " * 20, "cost": 1000} for i in range(1, 41)]
        b = block("PRICING_TABLE", {"show_line_detail": True, "show_tax_column": False})
        pages = render_pages(gen, proposal(items=items), blocks_config({"b_price": b}))
        self.assertGreater(len(pages), 1)
        text = " ".join(pages)
        self.assertIn("Service 40", text)
        self.assertIn("Grand Total Rs 40,000.00", text)


if __name__ == "__main__":
    unittest.main()
