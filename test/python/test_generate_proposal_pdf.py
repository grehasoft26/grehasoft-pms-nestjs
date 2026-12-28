"""Proposal PDF generator (scripts/generate_proposal_pdf.py): section order and pricing.

Run: python -m unittest discover -s test/python -p "test_*.py"   (from the backend root)
Also run by Jest through src/core/proposal-pdf.python.spec.ts.
Needs reportlab (as in production) and pypdf (tests only, to read the generated PDF text).
"""
import importlib.util
import os
import sys
import unittest

from pypdf import PdfReader

sys.dont_write_bytecode = True  # no scripts/__pycache__ (nest build copies scripts/ into dist)

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPT = os.path.join(ROOT, "scripts", "generate_proposal_pdf.py")

spec = importlib.util.spec_from_file_location("generate_proposal_pdf", SCRIPT)
gen = importlib.util.module_from_spec(spec)
sys.modules["generate_proposal_pdf"] = gen
spec.loader.exec_module(gen)

HEADINGS = {
    "project_overview": "Project Overview",
    "scope_of_work": "Scope of Work",
    "website_structure": "Proposed Website Structure & Pages",
    "deliverables": "Project Deliverables & Milestones",
    "pricing": "Financial Investment",
    "additional_charges": "Additional Charges",
    "maintenance_cost": "3. Maintenance Cost",
    "terms_conditions": "TERMS AND CONDITIONS",
}


def proposal(items=None, subtotal=None, discount=0, amount=None):
    items = items if items is not None else [{"service": "Business Website", "description": "Five pages", "cost": 30000}]
    sub = subtotal if subtotal is not None else sum(float(i["cost"]) for i in items)
    return {
        "id": 7, "title": "Acme Website", "leadName": "Jane Cooper", "items": items,
        "subtotal": sub, "discount": discount, "amount": amount if amount is not None else sub - discount,
    }


def render_text(proposal_data, builder_config):
    path = gen.ProposalPDFGenerator(gen.ProposalMock(proposal_data), builder_config, media_root="").generate_pdf()
    try:
        text = "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
    finally:
        os.remove(path)
    return " ".join(text.split())


def positions(text, section_ids):
    return [text.find(HEADINGS[s]) for s in section_ids]


class ResolveSectionOrderTest(unittest.TestCase):
    def test_legacy_proposals_keep_the_default_order(self):
        for raw in (None, [], "cover", {"a": 1}):
            self.assertEqual(gen.resolve_section_order(raw), gen.RENDERABLE_SECTIONS)

    def test_saved_order_is_respected(self):
        order = gen.resolve_section_order(["pricing", "cover", "scope", "terms_conditions", "deliverables",
                                           "additional_charges", "maintenance_cost"])
        self.assertEqual(order, ["pricing", "cover", "scope_of_work", "terms_conditions", "deliverables",
                                 "additional_charges", "maintenance_cost"])

    def test_disabled_sections_are_not_rendered(self):
        order = gen.resolve_section_order(["cover", "pricing", "additional_charges", "maintenance_cost", "terms_conditions"])
        self.assertNotIn("cover_letter", order)
        self.assertNotIn("deliverables", order)
        self.assertNotIn("website_structure", order)

    def test_duplicates_aliases_and_unknown_ids(self):
        order = gen.resolve_section_order(["scope", "scope_of_work", "features", "website_structure", "pricing",
                                           "pricing", "thank_you", 42, "overview"])
        self.assertEqual(order[:4], ["scope_of_work", "website_structure", "pricing", "project_overview"])
        self.assertEqual(len(order), len(set(order)))

    def test_fixed_policy_pages_keep_their_position_or_are_appended(self):
        self.assertEqual(gen.resolve_section_order(["terms_conditions", "pricing"]),
                         ["terms_conditions", "pricing", "additional_charges", "maintenance_cost"])
        self.assertEqual(gen.resolve_section_order(["pricing"]),
                         ["pricing", "additional_charges", "maintenance_cost", "terms_conditions"])


class ReconcilePricingMetaTest(unittest.TestCase):
    def items(self, *rows):
        return [gen.ItemMock({"service": s, "cost": c}) for s, c in rows]

    def test_matching_metadata_is_used(self):
        meta = gen.reconcile_pricing_meta(self.items(("SEO", 918)), [
            {"service": "SEO", "cost": 918, "qty": 2, "unit": "month", "rate": 500, "discount": 100, "tax": 18}])
        self.assertEqual(meta[0]["qty"], 2)
        self.assertTrue(meta[0]["consistent"])
        self.assertEqual(gen.pricing_detail(meta[0]), "2 month x Rs 500.00 - Rs 100.00 discount + Rs 18.00 tax")

    def test_stale_or_different_metadata_is_ignored(self):
        items = self.items(("SEO", 1500))
        self.assertIsNone(gen.reconcile_pricing_meta(items, [{"service": "SEO", "cost": 918}]))       # other price
        self.assertIsNone(gen.reconcile_pricing_meta(items, [{"service": "Ads", "cost": 1500}]))      # other service
        self.assertIsNone(gen.reconcile_pricing_meta(items, []))                                      # other count
        self.assertIsNone(gen.reconcile_pricing_meta(items, None))

    def test_inconsistent_metadata_shows_no_detail(self):
        meta = gen.reconcile_pricing_meta(self.items(("SEO", 1000)), [
            {"service": "SEO", "cost": 1000, "qty": 3, "rate": 500}])
        self.assertFalse(meta[0]["consistent"])
        self.assertEqual(gen.pricing_detail(meta[0]), "")

    def test_plain_rows_show_no_detail(self):
        meta = gen.reconcile_pricing_meta(self.items(("SEO", 0)), [{"service": "SEO", "cost": 0, "qty": 1, "rate": 0}])
        self.assertEqual(gen.pricing_detail(meta[0]), "")


class PdfRenderTest(unittest.TestCase):
    def test_pdf_follows_the_saved_section_order(self):
        text = render_text(proposal(), {"sections": ["pricing", "scope", "terms_conditions", "deliverables",
                                                     "additional_charges", "maintenance_cost"]})
        pos = positions(text, ["pricing", "scope_of_work", "terms_conditions", "deliverables",
                               "additional_charges", "maintenance_cost"])
        self.assertNotIn(-1, pos)
        self.assertEqual(pos, sorted(pos))

    def test_disabled_sections_are_absent(self):
        text = render_text(proposal(), {"sections": ["pricing"]})
        self.assertEqual(text.find(HEADINGS["deliverables"]), -1)
        self.assertEqual(text.find(HEADINGS["website_structure"]), -1)
        self.assertNotEqual(text.find(HEADINGS["terms_conditions"]), -1)  # fixed policy page kept

    def test_legacy_config_renders_every_section_in_the_default_order(self):
        text = render_text(proposal(), {})
        ids = ["project_overview", "scope_of_work", "website_structure", "deliverables", "pricing",
               "additional_charges", "maintenance_cost", "terms_conditions"]
        pos = positions(text, ids)
        self.assertNotIn(-1, pos)
        self.assertEqual(pos, sorted(pos))

    def test_stale_builder_pricing_is_not_printed(self):
        # Edited through the proposal modal: saved rows/totals changed, builder_config.pricing still has the old ones
        saved = proposal(items=[{"service": "Business Website", "description": "", "cost": 45000}], discount=5000)
        stale = {"sections": ["pricing"], "pricing": {
            "items": [{"service": "Business Website", "cost": 30000, "qty": 1, "rate": 30000}],
            "subtotal": 30000, "discount": 0, "amount": 30000}}
        text = render_text(saved, stale)
        self.assertIn("Rs 45,000.00", text)
        self.assertIn("Rs 5,000.00", text)
        self.assertIn("Rs 40,000.00", text)
        self.assertNotIn("Rs 30,000.00", text)

    def test_line_items_and_totals_reconcile_with_metadata(self):
        saved = proposal(items=[{"service": "SEO", "description": "Monthly", "cost": 918},
                                {"service": "Hosting", "description": "", "cost": 0}], discount=18)
        config = {"sections": ["pricing"], "pricing": {"items": [
            {"service": "SEO", "cost": 918, "qty": 2, "unit": "month", "rate": 500, "discount": 100, "tax": 18},
            {"service": "Hosting", "cost": 0, "qty": 1, "rate": 0}]}}
        text = render_text(saved, config)
        self.assertIn("2 month x Rs 500.00 - Rs 100.00 discount + Rs 18.00 tax", text)
        self.assertIn("Rs 918.00", text)
        self.assertIn("Rs 900.00", text)   # grand total 918 - 18
        self.assertIn("Rs 0.00", text)     # zero-cost row kept


if __name__ == "__main__":
    unittest.main()
