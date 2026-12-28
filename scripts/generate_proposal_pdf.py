import sys
import os
import json
import html
import tempfile
import re
import shutil

from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak, Frame
)
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

def setup_poppins_fonts():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    fonts_dir = os.path.join(script_dir, "fonts")
    
    reg_path = os.path.join(fonts_dir, "Poppins-Regular.ttf")
    med_path = os.path.join(fonts_dir, "Poppins-Medium.ttf")
    bold_path = os.path.join(fonts_dir, "Poppins-Bold.ttf")

    if os.path.exists(reg_path):
        pdfmetrics.registerFont(TTFont("Poppins", reg_path))
    if os.path.exists(med_path):
        pdfmetrics.registerFont(TTFont("Poppins-Medium", med_path))
    if os.path.exists(bold_path):
        pdfmetrics.registerFont(TTFont("Poppins-Bold", bold_path))

TEMPLATES = {
    'corporate': {
        'primary': '#0753F6',
        'secondary': '#6B7280',
        'accent': '#1AB728',
        'font_title': 'Poppins-Bold',
        'font_body': 'Poppins',
        'spacing': 15,
        'bg_card': '#f8fafc',
    },
    'modern': {
        'primary': '#0f172a',
        'secondary': '#3b82f6',
        'accent': '#10b981',
        'font_title': 'Poppins-Bold',
        'font_body': 'Poppins',
        'spacing': 18,
        'bg_card': '#f1f5f9',
    },
    'enterprise': {
        'primary': '#1e3a8a',
        'secondary': '#3b82f6',
        'accent': '#047857',
        'font_title': 'Poppins-Bold',
        'font_body': 'Poppins',
        'spacing': 20,
        'bg_card': '#eff6ff',
    },
    'minimal': {
        'primary': '#000000',
        'secondary': '#4b5563',
        'accent': '#1f2937',
        'font_title': 'Poppins-Bold',
        'font_body': 'Poppins',
        'spacing': 12,
        'bg_card': '#ffffff',
    },
    'classic': {
        'primary': '#701a75',
        'secondary': '#a21caf',
        'accent': '#b5179e',
        'font_title': 'Poppins-Bold',
        'font_body': 'Poppins',
        'spacing': 16,
        'bg_card': '#fae8ff',
    }
}

class NumberedCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self.draw_page_decorations(num_pages)
            super().showPage()
        super().save()

    def draw_page_decorations(self, total_pages):
        pass

def escape_html_except_tags(text):
    if not text:
        return ""
    text = text.replace("&", "&amp;")
    text = text.replace("<", "&lt;")
    text = text.replace(">", "&gt;")
    
    supported_tags = [
        ("b", "b"), ("i", "i"), ("u", "u"),
        ("strong", "b"), ("em", "i"),
        ("p", "p"), ("li", "li"), ("div", "div"),
        ("h1", "h1"), ("h2", "h2"), ("h3", "h3"), ("h4", "h4"), ("h5", "h5"), ("h6", "h6")
    ]
    for tag_name, target in supported_tags:
        text = text.replace(f"&lt;{tag_name}&gt;", f"<{target}>")
        text = text.replace(f"&lt;/{tag_name}&gt;", f"</{target}>")
        text = text.replace(f"&lt;{tag_name} /&gt;", f"<{target}/>")
        text = text.replace(f"&lt;{tag_name}/&gt;", f"<{target}/>")
        
    text = text.replace("&lt;br&gt;", "<br/>")
    text = text.replace("&lt;br/&gt;", "<br/>")
    text = text.replace("&lt;br /&gt;", "<br/>")
    return text

def parse_html_to_flowables(html_text, style):
    if not html_text:
        return []
    text = escape_html_except_tags(html_text.strip())
    flowables = []
    
    if not any(tag in text for tag in ['<p>', '<li>', '<div>', '<h1>', '<h2>', '<h3>', '<h4>', '<h5>', '<h6>']):
        blocks = text.split('\n')
        for block in blocks:
            block = block.strip()
            if not block:
                flowables.append(Spacer(1, 6))
                continue
            try:
                flowables.append(Paragraph(block, style))
            except Exception:
                block_clean = re.sub(r'<[^>]+>', '', block)
                try:
                    flowables.append(Paragraph(block_clean, style))
                except Exception:
                    pass
        return flowables

    blocks = re.split(r'</?(p|li|div|h1|h2|h3|h4|h5|h6)>\s*', text)
    for block in blocks:
        block = block.strip()
        if not block or block in ['p', 'li', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']:
            continue
            
        block_clean = re.sub(r'<[^>]+>', '', block)
        if not block_clean.strip():
            continue
            
        try:
            if '<' not in block:
                block = block.replace('\n', '<br/>')
            flowables.append(Paragraph(block, style))
        except Exception:
            flowables.append(Paragraph(block_clean, style))
            
    return flowables

def find_asset(media_root, filename):
    paths = [
        os.path.join(media_root, filename),
        os.path.join(media_root, "logo", filename),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "media", filename),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "media", "logo", filename),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "grehasoft-pythonpms", "backend", "media", filename),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "grehasoft-pythonpms", "backend", "media", "logo", filename)
    ]
    for p in paths:
        if os.path.exists(p):
            return p
    return None

def draw_background_factory(media_root):
    def draw_background(canvas_obj, doc):
        width, height = doc.pagesize
        watermark_path = find_asset(media_root, "grehasoftwatermark.png")
        if watermark_path and os.path.exists(watermark_path):
            canvas_obj.saveState()
            try:
                canvas_obj.setFillAlpha(0.15)
                canvas_obj.setStrokeAlpha(0.15)
            except AttributeError:
                pass
            
            try:
                from PIL import Image as PILImage
                img = PILImage.open(watermark_path)
                img_w, img_h = img.size
                
                draw_w = width * 0.65
                scale = draw_w / img_w
                draw_h = img_h * scale
                
                if draw_h > height * 0.65:
                    draw_h = height * 0.65
                    scale = draw_h / img_h
                    draw_w = img_w * scale
                
                x = (width - draw_w) / 2.0
                y = (height - draw_h) / 2.0
                
                watermark = ImageReader(watermark_path)
                canvas_obj.drawImage(watermark, x, y, width=draw_w, height=draw_h, preserveAspectRatio=True, mask='auto')
            except Exception as e:
                print("Watermark draw error:", e, file=sys.stderr)
            canvas_obj.restoreState()
    return draw_background

def draw_background_later_factory(media_root):
    draw_bg = draw_background_factory(media_root)
    def draw_background_later(canvas_obj, doc):
        draw_bg(canvas_obj, doc)
        width, height = doc.pagesize
        header_path = find_asset(media_root, "invoice_header.png")
        if header_path and os.path.exists(header_path):
            canvas_obj.saveState()
            try:
                from PIL import Image as PILImage
                img = PILImage.open(header_path)
                img_w, img_h = img.size
                
                draw_w = width
                draw_h = draw_w * (img_h / img_w)
                
                x = 0
                y = height - draw_h
                
                header_img = ImageReader(header_path)
                canvas_obj.drawImage(header_img, x, y, width=draw_w, height=draw_h, preserveAspectRatio=True, mask='auto')
            except Exception as e:
                print("Header banner draw error:", e, file=sys.stderr)
            canvas_obj.restoreState()
    return draw_background_later

class ProposalDocTemplate(SimpleDocTemplate):
    def __init__(self, *args, media_root="", **kwargs):
        super().__init__(*args, **kwargs)
        self.media_root = media_root

    def build(self, flowables, onFirstPage=None, onLaterPages=None, canvasmaker=None):
        self._calc()
        frame_first = Frame(
            self.leftMargin, self.bottomMargin, 
            self.width, self.height, 
            id='first_frame',
            leftPadding=6, rightPadding=6, topPadding=6, bottomPadding=6
        )
        
        width, height = self.pagesize
        header_path = find_asset(self.media_root, "invoice_header.png")
        banner_h = 78
        if header_path and os.path.exists(header_path):
            try:
                from PIL import Image as PILImage
                img = PILImage.open(header_path)
                banner_h = width * (img.size[1] / img.size[0])
            except Exception as e:
                print("Error calculating header aspect ratio:", e, file=sys.stderr)
                
        later_top_margin = banner_h + 30
        
        frame_later = Frame(
            54, 54, width - 108, height - 54 - later_top_margin, 
            id='later_frame',
            leftPadding=6, rightPadding=6, topPadding=6, bottomPadding=6
        )
        
        from reportlab.platypus import PageTemplate
        self.addPageTemplates([
            PageTemplate(id='First', frames=frame_first, onPage=onFirstPage, pagesize=self.pagesize),
            PageTemplate(id='Later', frames=frame_later, onPage=onLaterPages, pagesize=self.pagesize)
        ])
        
        from reportlab.platypus import BaseDocTemplate
        BaseDocTemplate.build(self, flowables, canvasmaker=canvasmaker)

class ClientMock:
    def __init__(self, data):
        self.name = data.get('name', '')
        self.company_name = data.get('company_name', '')

class LeadMock:
    def __init__(self, data):
        self.name = data.get('name', '')
        self.company_name = data.get('company_name', '')

class ItemMock:
    def __init__(self, item):
        self.service = item.get('service', 'Service')
        self.description = item.get('description', '-')
        self.cost = item.get('cost', 0)

class ItemsMock:
    def __init__(self, items):
        self._items = [ItemMock(i) for i in items]
    def all(self):
        return self._items

class ProposalMock:
    def __init__(self, data):
        self.id = data.get('id')
        self.title = data.get('title', 'Project Proposal')
        self.subtotal = data.get('subtotal', 0)
        self.discount = data.get('discount', 0)
        self.amount = data.get('amount', 0)
        self.project_overview = data.get('project_overview', '')
        self.description = data.get('description', '')
        
        client_data = data.get('client')
        if isinstance(client_data, dict) and client_data:
            self.client = ClientMock(client_data)
        elif data.get('leadName') or data.get('leadEmail') or data.get('client_name'):
            self.client = ClientMock({
                'name': data.get('leadName') or data.get('client_name') or 'Valued Client',
                'company_name': data.get('leadCompany') or data.get('client_name') or 'Client Company'
            })
        else:
            self.client = None

        lead_data = data.get('lead')
        if isinstance(lead_data, dict) and lead_data:
            self.lead = LeadMock(lead_data)
        elif data.get('leadName'):
            self.lead = LeadMock({
                'name': data.get('leadName'),
                'company_name': data.get('leadCompany') or ''
            })
        else:
            self.lead = None

        items_list = data.get('items', [])
        self.items = ItemsMock(items_list)

# ---------------------------------------------------------------------------------------------------------------
# Section order (Builder "Sections Ordering" -> PDF)
# ---------------------------------------------------------------------------------------------------------------

# Every section this generator can render, in the legacy default order.
RENDERABLE_SECTIONS = [
    "cover", "cover_letter", "project_overview", "scope_of_work", "website_structure",
    "deliverables", "pricing", "additional_charges", "maintenance_cost", "terms_conditions",
]
# Builder section ids that render as another section (older configs and the Builder's own ids).
SECTION_ALIASES = {"overview": "project_overview", "scope": "scope_of_work", "features": "website_structure"}
# Standard policy pages: the Builder does not allow disabling them, so they are always rendered.
FIXED_SECTIONS = ["additional_charges", "maintenance_cost", "terms_conditions"]


def resolve_section_order(raw_sections, blocks=None):
    """Sections to render, in order.

    - No saved list (legacy proposals): every renderable section in the legacy default order.
    - Otherwise the saved order; unknown ids and duplicates are skipped and aliases resolved, so a section
      left out by the user (disabled) is not rendered.
    - Fixed policy pages keep their saved position; a saved list without them (older configs) gets them
      appended at the end, as before, because they cannot be disabled in the Builder.
    - With `blocks` (typed template content, see resolve_block_section_order) block ids are also accepted.
      Legacy callers never pass `blocks`, so their result is unchanged.
    """
    if blocks is not None:
        return resolve_block_section_order(raw_sections, blocks)
    if not isinstance(raw_sections, list) or not raw_sections:
        return list(RENDERABLE_SECTIONS)
    ordered = []
    for sid in raw_sections:
        if not isinstance(sid, str):
            continue
        canonical = SECTION_ALIASES.get(sid, sid)
        if canonical in RENDERABLE_SECTIONS and canonical not in ordered:
            ordered.append(canonical)
    for sid in FIXED_SECTIONS:
        if sid not in ordered:
            ordered.append(sid)
    return ordered

# ---------------------------------------------------------------------------------------------------------------
# Pricing: the saved proposal items and totals are authoritative; builder_config.pricing only adds display
# metadata (qty, unit, rate, discount, tax) while it still matches those items.
# ---------------------------------------------------------------------------------------------------------------

def to_paise(value):
    try:
        return int(round(float(value) * 100))
    except (TypeError, ValueError):
        return 0


def _num(value, default=0.0):
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def plain_text(text):
    """Escape user text for a ReportLab Paragraph (no markup allowed)."""
    return str(text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def reconcile_pricing_meta(items, meta_items):
    """Per-item pricing metadata for the saved items, or None when builder_config.pricing does not match them
    (other row count, service or line total: e.g. pricing edited through the proposal modal)."""
    if not isinstance(meta_items, list) or len(meta_items) != len(items) or not items:
        return None
    result = []
    for item, meta in zip(items, meta_items):
        if not isinstance(meta, dict):
            return None
        if str(meta.get("service") or "").strip() != str(item.service or "").strip():
            return None
        if to_paise(meta.get("cost")) != to_paise(item.cost):
            return None
        qty = _num(meta.get("qty"), 1.0)
        rate = _num(meta.get("rate"), _num(item.cost))
        disc = _num(meta.get("discount"))
        tax = _num(meta.get("tax"))
        # Metadata that does not add up to the saved line total is not shown
        consistent = int(round(qty * to_paise(rate))) - to_paise(disc) + to_paise(tax) == to_paise(item.cost)
        result.append({
            "qty": qty, "unit": str(meta.get("unit") or "").strip(), "rate": rate,
            "discount": disc, "tax": tax, "consistent": consistent,
        })
    return result


def pricing_detail(meta):
    """'2 hr x Rs 500.00 - Rs 100.00 discount + Rs 18.00 tax' for rows with quantity, discount or tax."""
    if not meta or not meta.get("consistent"):
        return ""
    qty, disc, tax = meta["qty"], meta["discount"], meta["tax"]
    if qty == 1 and not disc and not tax:
        return ""
    qty_text = ("%g" % qty) + (" " + plain_text(meta["unit"]) if meta["unit"] else "")
    text = f"{qty_text} x Rs {meta['rate']:,.2f}"
    if disc:
        text += f" - Rs {disc:,.2f} discount"
    if tax:
        text += f" + Rs {tax:,.2f} tax"
    return text


class ProposalPDFGenerator:
    def __init__(self, proposal, builder_config=None, media_root=""):
        self.proposal = proposal
        self.builder_config = builder_config or {}
        self.media_root = media_root
        
        template_name = self.builder_config.get('template', 'corporate')
        if template_name not in TEMPLATES:
            template_name = 'corporate'
        self.tpl = dict(TEMPLATES[template_name])
        
        custom_colors = self.builder_config.get('colors', {})
        if custom_colors.get('primary'):
            self.tpl['primary'] = custom_colors['primary']
        if custom_colors.get('secondary'):
            self.tpl['secondary'] = custom_colors['secondary']

        self.styles = getSampleStyleSheet()
        
        self.title_style = ParagraphStyle(
            'PropTitle',
            parent=self.styles['Normal'],
            fontName=self.tpl['font_title'],
            fontSize=28,
            leading=32,
            textColor=colors.HexColor(self.tpl['primary'])
        )
        
        self.heading1_style = ParagraphStyle(
            'PropH1',
            parent=self.styles['Heading1'],
            fontName=self.tpl['font_title'],
            fontSize=22,
            leading=26,
            textColor=colors.HexColor(self.tpl['primary']),
            spaceAfter=12
        )

        self.heading2_style = ParagraphStyle(
            'PropH2',
            parent=self.styles['Heading2'],
            fontName=self.tpl['font_title'],
            fontSize=16,
            leading=20,
            textColor=colors.HexColor(self.tpl['secondary']),
            spaceAfter=8
        )
        
        self.body_style = ParagraphStyle(
            'PropBody',
            parent=self.styles['Normal'],
            fontName=self.tpl['font_body'],
            fontSize=12,
            leading=16,
            textColor=colors.HexColor('#2d3748'),
            spaceAfter=10
        )

        self.meta_style = ParagraphStyle(
            'PropMeta',
            parent=self.body_style,
            fontSize=11,
            leading=15,
            textColor=colors.HexColor('#718096')
        )

        self.cover_title_style = ParagraphStyle(
            'CoverTitle',
            parent=self.styles['Normal'],
            fontName=self.tpl['font_title'],
            fontSize=44,
            leading=50,
            alignment=1, 
            textColor=colors.HexColor(self.tpl['primary']),
            spaceAfter=30
        )
        
        self.cover_subtitle_style = ParagraphStyle(
            'CoverSubtitle',
            parent=self.styles['Normal'],
            fontName=self.tpl['font_body'],
            fontSize=24,
            leading=28,
            alignment=1,
            textColor=colors.HexColor(self.tpl['secondary']),
            spaceAfter=30
        )
        
        self.meta_label_style = ParagraphStyle(
            'CoverMetaLabel',
            parent=self.styles['Normal'],
            fontName=self.tpl['font_title'],
            fontSize=16,
            leading=20,
            alignment=0, 
            textColor=colors.HexColor('#1F2937'),
            spaceAfter=6
        )
        
        self.meta_content_style = ParagraphStyle(
            'CoverMetaContent',
            parent=self.styles['Normal'],
            fontName=self.tpl['font_body'],
            fontSize=13,
            leading=17,
            alignment=0, 
            textColor=colors.HexColor('#6B7280')
        )

    def draw_cover_page(self):
        story = []
        cover_conf = self.builder_config.get('cover_page', {})
        
        logo_path = find_asset(self.media_root, "grehasoftlogo.png")
        try:
            if logo_path and os.path.exists(logo_path):
                from PIL import Image as PILImage
                from reportlab.platypus import Image
                
                img = PILImage.open(logo_path)
                original_width, original_height = img.size
                
                logo_width = 320
                logo_height = logo_width * (original_height / original_width)
                
                logo = Image(logo_path, width=logo_width, height=logo_height)
                logo.hAlign = 'CENTER'
                story.append(logo)
            else:
                story.append(Spacer(1, 60))
        except Exception as e:
            print("Logo drawing error:", e, file=sys.stderr)
            story.append(Spacer(1, 60))

        cover_title = cover_conf.get('title', '').strip()
        if not cover_title:
            project_title = (self.proposal.title or "").strip()
            if project_title.lower().endswith("proposal"):
                cover_title = project_title
            else:
                cover_title = f"{project_title} Proposal"

        green_color = '#047857'
        blue_color = '#0753F6'

        title_style = ParagraphStyle(
            'CoverTitleCustom',
            parent=self.cover_title_style,
            textColor=colors.HexColor(green_color)
        )
        story.append(Paragraph(f"<u>{cover_title}</u>", title_style))
        
        show_sub = cover_conf.get('showSubtitle', True)
        sub_text = cover_conf.get('subtitle', '').strip()
        if show_sub and sub_text:
            sub_style = ParagraphStyle(
                'CoverSubtitleCustom',
                parent=self.cover_subtitle_style,
                textColor=colors.HexColor(blue_color)
            )
            story.append(Spacer(1, 10))
            story.append(Paragraph(sub_text, sub_style))
            
        story.append(Spacer(1, 60))
        
        client_name = cover_conf.get('preparedForName', '').strip()
        if not client_name:
            client_name = self.proposal.client.name if self.proposal.client else ((self.proposal.lead.name if self.proposal.lead else None) or "Valued Client")
            
        client_company = cover_conf.get('preparedForCompany', '').strip()
        if not client_company:
            client_company = self.proposal.client.company_name if self.proposal.client else ""
            if not client_company:
                client_company = "Client Company"

        by_company = cover_conf.get('preparedByCompany', '').strip() or "Grehasoft Smart IT Solutions"
        by_address = cover_conf.get('preparedByAddress', '').strip() or "Kochi, Kerala"
        by_email = cover_conf.get('preparedByEmail', '').strip() or "info@grehasoft.com"
        by_website = cover_conf.get('preparedByWebsite', '').strip() or "www.grehasoft.com"

        doc_date = cover_conf.get('proposalDate', '').strip()
        if not doc_date:
            import datetime
            doc_date = datetime.date.today().strftime("%d-%m-%Y")
            
        place = cover_conf.get('place', '').strip() or "Kochi"

        lbl_style = ParagraphStyle(
            'CoverLblBlack',
            parent=self.meta_label_style,
            alignment=0,
            textColor=colors.HexColor('#1F2937'),
            spaceAfter=4
        )
        content_blue_style = ParagraphStyle(
            'CoverContentBlue',
            parent=self.meta_content_style,
            alignment=0,
            textColor=colors.HexColor(blue_color),
            spaceAfter=20
        )
        content_green_style = ParagraphStyle(
            'CoverContentGreen',
            parent=self.meta_content_style,
            alignment=0,
            textColor=colors.HexColor(green_color),
            spaceAfter=25
        )

        story.append(Paragraph("<u>Prepared For:</u>", lbl_style))
        prepared_for_text = f"<b>{client_company}</b><br/>{client_name}" if client_name != client_company else f"<b>{client_company}</b>"
        if client_name.lower() in client_company.lower():
            prepared_for_text = f"<b>{client_company}</b>"
        story.append(Paragraph(prepared_for_text, content_blue_style))
        
        story.append(Paragraph("<u>Prepared By:</u>", lbl_style))
        by_details = f"<b>{by_company}</b>,<br/>{by_address}.<br/>Website: {by_website}<br/>Email: {by_email}"
        story.append(Paragraph(by_details, content_green_style))
        
        date_place_style = ParagraphStyle(
            'CoverDatePlace',
            parent=self.meta_content_style,
            alignment=0,
            textColor=colors.HexColor('#1F2937'),
            spaceAfter=4
        )
        story.append(Paragraph(f"<b>DATE:</b> <font color='{blue_color}'>{doc_date}</font>", date_place_style))
        story.append(Paragraph(f"<b>PLACE:</b> <font color='{blue_color}'>{place}</font>", date_place_style))

        return story

    def draw_cover_letter(self):
        story = []
        letter_content = self.builder_config.get('cover_letter', "")
        if not letter_content:
            letter_content = (
                "<p>Dear Sir/Madam,</p>"
                "<p>Thank you for considering Grehasoft for your website development needs. As discussed, we have reviewed your requirements and are pleased to submit this proposal for your consideration.</p>"
                "<p>At Grehasoft, we understand the challenges of finding the right technology partner for branding, website development, digital marketing, and software solutions. Our top priority is client satisfaction, and we are committed to delivering high-quality, scalable, and future-ready solutions using the latest technologies and industry best practices.</p>"
                "<p>Throughout the project, our experienced team will work closely with you to ensure that every requirement is understood and implemented with precision. We are also committed to providing dedicated support during our working hours, ensuring that your queries and concerns are addressed promptly and professionally.</p>"
                "<p>Thank you for considering Grehasoft as your technology partner. We look forward to the opportunity to collaborate with you and build a successful long-term business relationship.</p>"
                "<p>Best Regards,</p>"
                "<p>Raji T. Skariah<br/>"
                "Grehasoft<br/>"
                "+91 89215 40 183 | +91 98950 72 145<br/>"
                "info@grehasoft.com | grehasoft@gmail.com</p>"
            )
            
        client_name = ""
        company_name = ""
        if self.proposal.client:
            client_name = self.proposal.client.name or ""
            company_name = self.proposal.client.company_name or ""
        elif self.proposal.lead:
            client_name = self.proposal.lead.name or ""
            company_name = self.proposal.lead.company_name or ""
            
        project_name = self.proposal.title or "Project"
        proposal_title = self.proposal.title or "Proposal"
        
        letter_content = letter_content.replace("{client_name}", client_name or "Client")
        letter_content = letter_content.replace("{company_name}", company_name or "Client Company")
        letter_content = letter_content.replace("{project_name}", project_name)
        letter_content = letter_content.replace("{proposal_title}", proposal_title)
            
        story.extend(parse_html_to_flowables(letter_content, self.body_style))
        return story

    def draw_company_profile(self):
        story = []
        story.append(Paragraph("Company Profile", self.heading1_style))
        story.append(Spacer(1, 10))
        
        profile_content = self.builder_config.get('company_profile', "")
        if not profile_content:
            profile_content = (
                "<p>Grehasoft Smart IT Solutions is an enterprise software development agency based in Kochi, Infopark. "
                "We provide comprehensive mobile app, web application, branding, and digital marketing services to clients worldwide.</p>"
                "<p>Our dedicated team of professionals strives to build scalable solutions using state-of-the-art frameworks.</p>"
            )
            
        story.extend(parse_html_to_flowables(profile_content, self.body_style))
        return story

    def draw_project_overview(self):
        story = []
        story.append(Paragraph("Project Overview", self.heading1_style))
        story.append(Spacer(1, 10))
        
        overview_content = self.builder_config.get('project_overview', self.proposal.project_overview)
        if not overview_content:
            overview_content = "<p>Provide a brief outline of the project objectives and scope here.</p>"
            
        story.extend(parse_html_to_flowables(overview_content, self.body_style))
        return story

    def draw_scope_of_work(self):
        story = []
        story.append(Paragraph("Scope of Work", self.heading1_style))
        story.append(Spacer(1, 10))
        
        scope_content = self.builder_config.get('scope_of_work', self.proposal.description)
        if not scope_content:
            scope_content = "<p>Outline the features, architecture, and constraints of the work to be completed here.</p>"
            
        story.extend(parse_html_to_flowables(scope_content, self.body_style))
        return story

    def draw_website_structure(self):
        story = []
        story.append(Paragraph("Proposed Website Structure & Pages", self.heading1_style))
        story.append(Spacer(1, 10))
        
        content = self.builder_config.get('website_structure', "")
        if content:
            story.extend(parse_html_to_flowables(content, self.body_style))
        return story

    def draw_deliverables(self):
        story = []
        story.append(Paragraph("Project Deliverables & Milestones", self.heading1_style))
        story.append(Spacer(1, 10))
        
        delivs = self.builder_config.get('deliverables', [])
        if not delivs:
            delivs = [
                {"phase": "Phase 1: Wireframes", "timeline": "Week 1", "details": "Initial layout mockups, user flow, and design review."},
                {"phase": "Phase 2: Core Development", "timeline": "Week 2-3", "details": "Frontend UI elements, backend database, and REST APIs."},
                {"phase": "Phase 3: UAT & Launch", "timeline": "Week 4", "details": "Unit testing, client acceptance testing, server deployment."}
            ]
            
        table_data = [["Phase / Milestone", "Timeline", "Deliverables / Details"]]
        for d in delivs:
            d_phase = escape_html_except_tags(d.get('phase', ''))
            d_timeline = escape_html_except_tags(d.get('timeline', ''))
            d_details = escape_html_except_tags(d.get('details', ''))
            table_data.append([
                Paragraph(f"<b>{d_phase}</b>", self.body_style),
                Paragraph(d_timeline, self.body_style),
                Paragraph(d_details, self.body_style)
            ])
            
        delivs_table = Table(table_data, colWidths=[120, 80, 280])
        delivs_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#cbd5e1')),
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor(self.tpl['primary'])),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('FONTNAME', (0,0), (-1,0), self.tpl['font_title']),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('BOTTOMPADDING', (0,0), (-1,-1), 6),
            ('TOPPADDING', (0,0), (-1,-1), 6),
        ]))
        
        story.append(delivs_table)
        return story

    def draw_timeline(self):
        story = []
        story.append(Paragraph("Implementation Timeline", self.heading1_style))
        story.append(Spacer(1, 10))
        
        timeline_text = self.builder_config.get('timeline', "")
        if not timeline_text:
            timeline_text = (
                "<p>The estimated delivery timeline is 4-6 weeks upon contract signoff and advance payment. "
                "Any change in scope may affect this estimate.</p>"
            )
            
        story.extend(parse_html_to_flowables(timeline_text, self.body_style))
        return story

    def draw_pricing(self):
        story = []
        story.append(Paragraph("Financial Investment", self.heading1_style))
        story.append(Spacer(1, 10))
        
        pricing_data = [["Service Item", "Description", "Cost (INR)"]]

        # Rows and totals come from the saved proposal (proposal_items, proposals.subtotal/discount/amount), the
        # same data as the proposal list, the client portal and the API, so preview, download and email agree and
        # an edit through the proposal modal can never leave old prices in the PDF. builder_config.pricing only
        # adds the qty/rate/discount/tax line while it still matches the saved items.
        pricing_conf = self.builder_config.get('pricing') or {}
        items = self.proposal.items.all()
        if not items:
            # Legacy: no saved rows but builder rows that add up to the saved subtotal
            conf_items = pricing_conf.get('items') if isinstance(pricing_conf.get('items'), list) else []
            legacy = [ItemMock(i) for i in conf_items if isinstance(i, dict)]
            if legacy and sum(to_paise(i.cost) for i in legacy) == to_paise(self.proposal.subtotal):
                items = legacy
        meta = reconcile_pricing_meta(items, pricing_conf.get('items'))

        subtotal = _num(self.proposal.subtotal)
        discount = _num(self.proposal.discount)
        grand_total = _num(self.proposal.amount)

        for idx, item in enumerate(items):
            service_val = escape_html_except_tags(item.service)
            desc_val = escape_html_except_tags(item.description or "-")
            detail = pricing_detail(meta[idx]) if meta else ""
            if detail:
                desc_val = f"{desc_val}<br/><font size=\"9\" color=\"#64748b\">{detail}</font>"
            pricing_data.append([
                Paragraph(f"<b>{service_val}</b>", self.body_style),
                Paragraph(desc_val, self.body_style),
                f"Rs {_num(item.cost):,.2f}"
            ])

        if len(items) == 0:
            title_val = escape_html_except_tags(self.proposal.title)
            pricing_data.append([
                Paragraph(f"<b>{title_val}</b>", self.body_style),
                Paragraph("Professional development services", self.body_style),
                f"Rs {grand_total:,.2f}"
            ])
            
        pricing_data.append(["", "Subtotal", f"Rs {subtotal:,.2f}"])
        pricing_data.append(["", "Discount", f"Rs {discount:,.2f}"])
        pricing_data.append(["", "Grand Total", f"Rs {grand_total:,.2f}"])
        
        pricing_table = Table(pricing_data, colWidths=[150, 230, 100])
        pricing_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1, -4), 0.5, colors.HexColor('#cbd5e1')),
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor(self.tpl['primary'])),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('FONTNAME', (0,0), (-1,0), self.tpl['font_title']),
            ('ALIGN', (2, 1), (2, -1), 'RIGHT'),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('FONTNAME', (1, -3), (2, -1), self.tpl['font_title']),
            ('BACKGROUND', (1, -1), (2, -1), colors.HexColor(self.tpl['bg_card'])),
            ('BOX', (1, -1), (2, -1), 1, colors.HexColor(self.tpl['primary'])),
            ('BOTTOMPADDING', (0,0), (-1,-1), 8),
            ('TOPPADDING', (0,0), (-1,-1), 8),
        ]))
        
        story.append(pricing_table)
        return story

    def draw_payment_terms(self):
        story = []
        story.append(Paragraph("Payment Terms & Schedule", self.heading1_style))
        story.append(Spacer(1, 10))
        
        schedule = self.builder_config.get('payment_terms', {})
        adv = schedule.get('advance', 50)
        dev = schedule.get('development', 30)
        dep = schedule.get('deployment', 20)
        
        story.append(Paragraph(
            f"The payment for the project is scheduled as follows:<br/>"
            f"• <b>{adv}% Advance:</b> payable immediately to kick off the development.<br/>"
            f"• <b>{dev}% Development Milestone:</b> payable upon completion of core modules.<br/>"
            f"• <b>{dep}% Final Deployment:</b> payable prior to launching the production workspace.",
            self.body_style
        ))
        return story

    def draw_additional_charges(self):
        story = []
        story.append(Paragraph("Additional Charges", self.heading1_style))
        story.append(Spacer(1, 15))
        
        table_data = [
            ["Item", "Description", "Cost"],
            [
                Paragraph("<b>1. Domain & Hosting</b>", self.body_style),
                Paragraph(
                    "• The client may independently purchase the domain name and provide the login credentials for deployment.<br/>"
                    "• Alternatively, Grehasoft can register the domain on behalf of the client.<br/>"
                    "• Website hosting will be provided through Grehasoft's reseller hosting infrastructure.<br/>"
                    "• The website will be securely deployed, maintained and hosted.",
                    self.body_style
                ),
                Paragraph("Starts from ₹5,000 per year.", self.body_style)
            ],
            [
                Paragraph("<b>2. SSL Certificate</b>", self.body_style),
                Paragraph(
                    "If a free SSL certificate is used, no additional charge applies.<br/>"
                    "If the client requires a premium SSL certificate, it must be purchased separately by the client.",
                    self.body_style
                ),
                Paragraph("-", self.body_style)
            ]
        ]
        
        charges_table = Table(table_data, colWidths=[120, 240, 120])
        charges_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#cbd5e1')),
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor(self.tpl['primary'])),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('FONTNAME', (0,0), (-1,0), self.tpl['font_title']),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('BOTTOMPADDING', (0,0), (-1,-1), 8),
            ('TOPPADDING', (0,0), (-1,-1), 8),
            ('LEFTPADDING', (0,0), (-1,-1), 8),
            ('RIGHTPADDING', (0,0), (-1,-1), 8),
        ]))
        
        story.append(charges_table)
        return story

    def draw_maintenance_cost(self):
        story = []
        story.append(Paragraph("3. Maintenance Cost", self.heading1_style))
        
        grey_style = ParagraphStyle(
            'MaintSubtitle',
            parent=self.body_style,
            fontName=f"{self.tpl['font_body']}-Oblique" if self.tpl['font_body'] == 'Helvetica' else self.tpl['font_body'],
            textColor=colors.HexColor('#6B7280'),
            spaceAfter=15
        )
        story.append(Paragraph("(* If required by the client only)", grey_style))
        
        services_text = (
            "Maintenance services include:<br/>"
            "• Security Updates<br/>"
            "• Plugin Updates<br/>"
            "• Theme Updates<br/>"
            "• Content Updates<br/>"
            "• Backup & Disaster Recovery<br/>"
            "• User Management"
        )
        story.append(Paragraph(services_text, self.body_style))
        story.append(Spacer(1, 10))
        
        pricing_text = (
            "<b>Pricing</b><br/>"
            "• Yearly Advance: ₹25,000<br/>"
            "• Quarterly Advance: ₹7,000<br/>"
            "• Monthly: ₹3,000"
        )
        story.append(Paragraph(pricing_text, self.body_style))
        story.append(Spacer(1, 15))
        
        note_style = ParagraphStyle(
            'MaintNote',
            parent=self.body_style,
            fontName=self.tpl['font_body'],
            backColor=colors.HexColor(self.tpl['bg_card']),
            borderColor=colors.HexColor('#cbd5e1'),
            borderWidth=1,
            borderPadding=10,
            spaceBefore=10,
            spaceAfter=10
        )
        note_text = (
            "If the client does not opt for any maintenance plan, "
            "future maintenance requests will be charged based on functionality "
            "or development time at ₹500/hour."
        )
        story.append(Paragraph(note_text, note_style))
        
        return story

    def draw_terms_conditions(self):
        story = []
        story.append(Paragraph("TERMS AND CONDITIONS", self.heading1_style))
        story.append(Spacer(1, 10))
        
        pt = self.builder_config.get('payment_terms', {'advance': 50, 'development': 30, 'deployment': 20})
        adv = pt.get('advance', 50)
        dev = pt.get('development', 30)
        dep = pt.get('deployment', 20)
        
        clauses = [
            (
                "1. Payment Terms",
                f"The payment for the project is scheduled as follows:<br/>"
                f"• <b>{adv}% Advance:</b> payable immediately to kick off the development.<br/>"
                f"• <b>{dev}% Development Milestone:</b> payable upon completion of core modules.<br/>"
                f"• <b>{dep}% Final Deployment:</b> payable prior to launching the production workspace."
            ),
            (
                "2. Project Scope & Costs",
                "• The costs outlined in this proposal are based on the requirements discussed. Any changes, additions, or modifications to the scope of work after the commencement of the project will be treated as extra work and charged separately.<br/>"
                "• In case of scope changes, a revised quote will be provided for approval before implementation."
            ),
            (
                "3. Scope Limitation",
                "• Information Website only.<br/>"
                "• No custom systems.<br/>"
                "• Additional features will be quoted separately."
            ),
            (
                "4. Design & Banner Images Policy",
                "• Royalty-free images will be utilized for website design.<br/>"
                "• AI-generated images may be used to enhance the website aesthetics.<br/>"
                "• Homepage banner revisions are limited to the revision cycle.<br/>"
                "• Section image revisions will be handled as part of the overall design revisions."
            ),
            (
                "5. Client Provided Images",
                "• The client must provide high-quality images and assets.<br/>"
                "• Grehasoft is not responsible for the poor rendering of low-resolution or poor-quality client-provided images.<br/>"
                "• Any necessary edits or replacements of client-provided images must be supplied by the client."
            ),
            (
                "6. Design",
                "• One initial design concept will be presented to the client.<br/>"
                "• Up to two free revisions are included in the project cost.<br/>"
                "• Additional revisions beyond the two free rounds are chargeable."
            ),
            (
                "7. Client Responsibilities",
                "• The client must provide all content, text, logos, branding assets, images, and other materials in a timely manner.<br/>"
                "• Delays in providing materials or feedback will result in corresponding delays in the project timeline.<br/>"
                "• The client must verify and approve milestones promptly to ensure progress."
            ),
            (
                "8. E-Commerce Website Requirements",
                "• Client provides the product list, description, pricing, and images.<br/>"
                "• For e-commerce websites, initial upload includes a maximum of 50 products. Extra products will be charged at ₹75 per product."
            ),
            (
                "9. Third-Party Integrations",
                "• Third-party integrations such as CRM integrations and marketing tools will be configured as per requirements.<br/>"
                "• All third-party subscription costs (e.g., APIs, CRM licenses, premium tools) are to be borne directly by the client.<br/>"
                "• SSL integration is included. Premium SSL certificates must be purchased separately by the client."
            ),
            (
                "10. Multimedia & Content Embeds",
                "• Multimedia content like videos should be uploaded by the client to third-party platforms (e.g., YouTube).<br/>"
                "• Grehasoft will embed these videos on the website using YouTube URLs provided by the client."
            ),
            (
                "11. Legal & Copyright Compliance",
                "• The client is responsible for obtaining necessary licenses and permissions for all content, text, images, and logos supplied to Grehasoft.<br/>"
                "• Grehasoft is not liable for any copyright infringement or legal issues arising from client-provided materials.<br/>"
                "• The website will include standard copyright notice and disclaimer unless otherwise specified."
            ),
            (
                "12. Project Timeline & Communication",
                "• The project timeline is dependent on prompt communication and feedback from the client.<br/>"
                "• Approvals for designs or milestones must be provided within 3 business days. Delays in communication will extend the project timeline."
            ),
            (
                "13. Portfolio Rights",
                "• Grehasoft reserves the right to showcase the completed website, design, and case study in its portfolio, website, marketing materials, and social media channels unless otherwise agreed in writing."
            ),
            (
                "14. Proposal Validity",
                "• This proposal remains valid for three (3) months from submission."
            ),
            (
                "15. Support & Availability",
                "• Support channels: Phone, WhatsApp, Botim, Email, Messenger.<br/>"
                "• Support Hours: 9:00 AM – 6:00 PM IST.<br/>"
                "• Working Days only."
            )
        ]
        
        for title, text in clauses:
            clause_style_title = ParagraphStyle(
                'ClauseTitle',
                parent=self.heading2_style,
                fontSize=13,
                leading=16,
                spaceBefore=8,
                spaceAfter=4,
                keepWithNext=True
            )
            story.append(Paragraph(title, clause_style_title))
            story.append(Paragraph(text, self.body_style))
            
        story.append(Spacer(1, 20))
        
        wish_style = ParagraphStyle(
            'WishHeading',
            parent=self.heading1_style,
            fontSize=16,
            leading=20,
            textColor=colors.HexColor(self.tpl['primary']),
            spaceBefore=15,
            spaceAfter=15,
            keepWithNext=True
        )
        story.append(Paragraph("WISHING YOU A GREAT DAY!!", wish_style))
        
        doc_date = self.builder_config.get('cover_page', {}).get('proposalDate', '').strip()
        if not doc_date:
            import datetime
            doc_date = datetime.date.today().strftime("%d-%m-%Y")
            
        left_text = (
            "<b>RAJI T. SKARIAH</b><br/>"
            "+91 89215 40 183 | +91 98950 72 145<br/>"
            "info@grehasoft.com | grehasoft@gmail.com"
        )
        right_text = f"<b>{doc_date}</b>"
        
        sig_col_style = ParagraphStyle(
            'SigColumn',
            parent=self.body_style,
            fontSize=11,
            leading=15,
            textColor=colors.HexColor('#2d3748')
        )
        right_align_style = ParagraphStyle(
            'SigColumnRight',
            parent=sig_col_style,
            alignment=2
        )
        
        sig_table = Table([[
            Paragraph(left_text, sig_col_style),
            Paragraph(right_text, right_align_style)
        ]], colWidths=[320, 160])
        
        sig_table.setStyle(TableStyle([
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('LEFTPADDING', (0,0), (-1,-1), 0),
            ('RIGHTPADDING', (0,0), (-1,-1), 0),
            ('BOTTOMPADDING', (0,0), (-1,-1), 0),
            ('TOPPADDING', (0,0), (-1,-1), 0),
        ]))
        
        story.append(sig_table)
            
        return story

    def build_block_story(self):
        """Story for typed template content (builder_config.content_schema present).

        Every block is validated first (also disabled ones: {{payment_schedule}} reads the payment table even when
        it is not shown). Sections are rendered in the saved order: block ids through BLOCK_RENDERERS, built-in
        legacy ids through their unchanged draw_* method. A block starts a new page unless page_break_before is
        false. FIXED_SECTIONS are not appended: template content carries its own policy blocks.
        """
        blocks = self.builder_config.get('blocks')
        for block_id, block in blocks.items():
            validate_block(block_id, block)
        validate_heading_style(self.builder_config.get('heading_style'))
        cover_conf = self.builder_config.get('cover_page')
        design = cover_conf.get('design') if isinstance(cover_conf, dict) else None
        if design is not None:
            validate_cover_design(design)
        sections = resolve_section_order(self.builder_config.get('sections'), blocks)
        # A fixed document design (document_design) draws its own cover and blocks, and spaces them itself
        doc_design = getattr(self, 'document_design', None)
        story = []
        for section_id in sections:
            if section_id in blocks:
                block = blocks[section_id]
                breaks = block.get('page_break_before') is not False
                starts_page = not story or breaks
                renderer = doc_design.renderer(block['type']) if doc_design else None
                if doc_design and not renderer:
                    doc_design.other_content()
                section_story = (renderer or BLOCK_RENDERERS[block['type']])(self, block, blocks, starts_page)
            elif section_id == "cover" and design is not None:
                # The template cover design (template content only; draw_cover_page is unchanged)
                breaks = True
                section_story = doc_design.cover() if doc_design else draw_template_cover(self)
                renderer = doc_design is not None
            else:
                breaks = True
                renderer = None
                if doc_design:
                    doc_design.other_content()
                section_story = getattr(self, LEGACY_SECTION_RENDERERS[section_id])()
            if not section_story:
                continue
            if story:
                if breaks:
                    story.append(PageBreak())
                elif not (doc_design and renderer):
                    story.append(Spacer(1, 18))
            story.extend(section_story)
        if not story:
            raise BlockRenderError("sections", "There is nothing to render: enable at least one section.")
        return story

    def generate_pdf(self):
        setup_poppins_fonts()
        # Typed template content is validated before anything is written (BlockRenderError on bad content)
        block_mode = template_block_mode(self.builder_config)
        design_key = resolve_document_design(self.builder_config) if block_mode else None
        self.document_design = DOCUMENT_DESIGN_CLASSES[design_key](self) if design_key else None
        block_story = self.build_block_story() if block_mode else None
        if self.document_design is not None:
            tmp_file = tempfile.NamedTemporaryFile(delete=False, suffix=".pdf")
            tmp_file.close()
            self.document_design.build(tmp_file.name, block_story)
            return tmp_file.name
        tmp_file = tempfile.NamedTemporaryFile(delete=False, suffix=".pdf")
        tmp_file.close()
        
        doc = ProposalDocTemplate(
            tmp_file.name,
            pagesize=A4,
            leftMargin=54,
            rightMargin=54,
            topMargin=54,
            bottomMargin=54,
            media_root=self.media_root
        )
        
        story = []
        # The Builder's saved order (see resolve_section_order); legacy proposals keep the default order
        sections = [] if block_story is not None else resolve_section_order(self.builder_config.get('sections'))
        if block_story is not None:
            story = block_story

        for section_id in sections:
            section_story = []
            if section_id == "cover":
                section_story = self.draw_cover_page()
            elif section_id == "cover_letter":
                section_story = self.draw_cover_letter()
            elif section_id == "project_overview":
                section_story = self.draw_project_overview()
            elif section_id == "scope_of_work":
                section_story = self.draw_scope_of_work()
            elif section_id == "website_structure":
                section_story = self.draw_website_structure()
            elif section_id == "deliverables":
                section_story = self.draw_deliverables()
            elif section_id == "pricing":
                section_story = self.draw_pricing()
            elif section_id == "additional_charges":
                section_story = self.draw_additional_charges()
            elif section_id == "maintenance_cost":
                section_story = self.draw_maintenance_cost()
            elif section_id == "terms_conditions":
                section_story = self.draw_terms_conditions()
                
            if section_story:
                story.extend(section_story)
                if section_id != sections[-1]:
                    story.append(PageBreak())
                    
        doc.build(
            story, 
            onFirstPage=draw_background_factory(self.media_root), 
            onLaterPages=draw_background_later_factory(self.media_root), 
            canvasmaker=NumberedCanvas
        )
        
        return tmp_file.name

# ---------------------------------------------------------------------------------------------------------------
# Typed template blocks (Proposal Template Management, content schema 1).
#
# Used only when builder_config.content_schema is present; legacy proposals (no content_schema) never reach this
# code and render exactly as before. Field names, limits, layouts and allowed values mirror the TypeScript block
# registry (src/modules/proposal-templates/template-content.ts), which validates content before it is saved or
# previewed; the checks here are defence in depth. Content is data: text is escaped (rich text keeps only the
# existing allowlist, see escape_html_except_tags), and nothing is evaluated or used as a template. A block that
# is unknown or malformed raises BlockRenderError (main() reports it as TEMPLATE_BLOCK_ERROR, exit code 2).
# ---------------------------------------------------------------------------------------------------------------

CONTENT_SCHEMA_VERSION = 1
BLOCK_ERROR_MARKER = "TEMPLATE_BLOCK_ERROR"
BLOCK_ID_RE = re.compile(r"^b_[a-z0-9_]{1,40}$")
BLOCK_ENVELOPE_KEYS = ["type", "title", "description", "layout", "page_break_before", "locked", "hide_title", "subtitle",
                       "title_color", "title_underline", "title_level", "data"]
HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
STRUCTURED_TEXT_FORMAT = "structured"
MAX_LIST_DEPTH = 3
TITLE_LEVELS = [1, 2, 3]
TABLE_ALIGNS = ["left", "center", "right"]
TABLE_BORDERS = ["grid", "double", "pink", "dotted", "none"]
TABLE_HEADER_STYLES = ["filled", "bold", "plain"]
MAX_TABLE_COLUMNS = 6
MAX_TABLE_ROWS = 60
PRICING_CURRENCIES = ["Rs", "₹"]
PRICING_AMOUNT_FORMATS = ["standard", "plain"]
PRICING_TABLE_STYLES = ["standard", "document"]
PRICING_LABEL_KEYS = ["service", "description", "tax", "cost", "subtotal", "discount", "grand_total"]
COVER_DESIGN_KEYS = ["title", "title_color", "title_underline", "label_color", "label_underline", "prepared_for",
                     "prepared_by", "date_format", "date_color"]
COVER_DATE_FORMATS = ["DD-MM-YYYY"]
COVER_LINE_SIZES = ["large", "medium", "small"]
MAX_COVER_LINES = 8
# Allowed layouts per block type; the first is the default (BLOCK_LAYOUTS in template-content.ts)
BLOCK_LAYOUTS = {
    "TEXT": [],
    "RICH_TEXT": [],
    "BULLET_LIST": ["bullets", "numbered", "two_column"],
    "FEATURE_LIST": ["grid_2", "grid_3", "list"],
    "PRICING_TABLE": [],
    "PACKAGE_CARDS": ["cards", "table"],
    "PACKAGE": [],
    "MILESTONE_TABLE": ["table"],
    "CALLOUT": [],
    "TERMS_LIST": [],
    "TABLE": [],
}
DEFERRED_BLOCK_TYPES = ["IMAGE_GALLERY"]
PACKAGE_PERIODS = {"one_time": "(one-time)", "monthly": "per month", "quarterly": "per quarter", "yearly": "per year"}
CALLOUT_TONES = {"info": "#0753F6", "note": "#cbd5e1", "warning": "#d97706", "success": "#047857"}
RENDER_TOKEN_RE = re.compile(r"\{\{(proposal_total|payment_schedule)\}\}")
# Built-in (legacy) section ids that typed content may also list, rendered by their unchanged draw_* method
LEGACY_SECTION_RENDERERS = {
    "cover": "draw_cover_page",
    "cover_letter": "draw_cover_letter",
    "project_overview": "draw_project_overview",
    "scope_of_work": "draw_scope_of_work",
    "website_structure": "draw_website_structure",
    "deliverables": "draw_deliverables",
    "pricing": "draw_pricing",
    "additional_charges": "draw_additional_charges",
    "maintenance_cost": "draw_maintenance_cost",
    "terms_conditions": "draw_terms_conditions",
}
CONTENT_WIDTH = 480  # the width the legacy tables use (frame width minus padding)


class BlockRenderError(ValueError):
    """Typed block content that cannot be rendered; `path` is the JSON path, like the TypeScript validator's."""

    def __init__(self, path, message):
        super().__init__(f"{path}: {message}")
        self.path = path


def template_block_mode(builder_config):
    """True when builder_config holds typed template content (content_schema present), False for legacy configs."""
    if not isinstance(builder_config, dict) or "content_schema" not in builder_config:
        return False
    schema = builder_config.get("content_schema")
    if isinstance(schema, bool) or schema != CONTENT_SCHEMA_VERSION:
        raise BlockRenderError("content_schema", f"Unsupported content schema {schema!r}; this renderer supports {CONTENT_SCHEMA_VERSION}.")
    if not isinstance(builder_config.get("blocks"), dict):
        raise BlockRenderError("blocks", "Must be an object of blocks.")
    return True


def resolve_block_section_order(raw_sections, blocks):
    """Sections of typed content, in the saved order.

    - Block ids (keys of `blocks`) and the built-in legacy ids (with aliases) are accepted; duplicates are
      skipped, so nothing renders twice. A block or section absent from the list is disabled and not rendered.
    - A block-style id ("b_...") that is not in `blocks` is an error (the content is inconsistent).
    - Other unknown ids are skipped, as on the legacy path.
    - FIXED_SECTIONS are NOT appended: template content carries its own terms / charges blocks.
    """
    if not isinstance(raw_sections, list):
        raise BlockRenderError("sections", "Must be a list of section ids.")
    ordered = []
    for index, sid in enumerate(raw_sections):
        if not isinstance(sid, str):
            continue
        if sid in blocks:
            if sid not in ordered:
                ordered.append(sid)
            continue
        if BLOCK_ID_RE.match(sid):
            raise BlockRenderError(f"sections[{index}]", f'"{sid}" is not a block of this proposal.')
        canonical = SECTION_ALIASES.get(sid, sid)
        if canonical in RENDERABLE_SECTIONS and canonical not in ordered:
            ordered.append(canonical)
    return ordered


# --------------------------------------------- structural validation ---------------------------------------------

def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and v not in (float("inf"), float("-inf"))


def _check_keys(obj, allowed, path):
    for key in obj:
        if key not in allowed:
            raise BlockRenderError(f"{path}.{key}", "Unknown field.")


def _object(v, path):
    if not isinstance(v, dict):
        raise BlockRenderError(path, "Must be an object.")
    return v


def _text(obj, key, path, max_len, optional=False):
    v = obj.get(key)
    p = f"{path}.{key}"
    if v is None:
        if optional:
            return ""
        raise BlockRenderError(p, "Required.")
    if not isinstance(v, str):
        raise BlockRenderError(p, "Must be text.")
    if len(v) > max_len:
        raise BlockRenderError(p, f"At most {max_len} characters are allowed.")
    return v


def _list(obj, key, path, max_items):
    v = obj.get(key)
    p = f"{path}.{key}"
    if not isinstance(v, list):
        raise BlockRenderError(p, "Must be a list.")
    if len(v) > max_items:
        raise BlockRenderError(p, f"At most {max_items} entries are allowed.")
    return v


def _bool(obj, key, path, required=False):
    v = obj.get(key)
    if v is None and not required:
        return
    if not isinstance(v, bool):
        raise BlockRenderError(f"{path}.{key}", "Must be true or false.")


def _one_of(obj, key, values, path, required=False):
    v = obj.get(key)
    if v is None and not required:
        return
    if not isinstance(v, str) or v not in values:
        raise BlockRenderError(f"{path}.{key}", f"Must be one of: {', '.join(values)}.")


def _hex(obj, key, path):
    v = obj.get(key)
    if v is None:
        return
    if not isinstance(v, str) or not HEX_COLOR_RE.match(v):
        raise BlockRenderError(f"{path}.{key}", "Must be a colour like #1A2B3C.")


STRUCTURED_TAG_RE = re.compile(r"<\s*(/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>")
STRUCTURED_BLOCK_TAGS = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6"}
STRUCTURED_INLINE_TAGS = {"b", "i", "u", "strong", "em"}
STRUCTURED_LIST_TAGS = {"ul", "ol"}
_STRUCTURED_NAMES = ["b", "i", "u", "strong", "em", "br", "p", "div", "ul", "ol", "li"]


def structured_markup_problem(text, kind):
    """The first problem of structured text, or None (mirror of structuredMarkupProblem in template-content.ts).
    kind: 'document' (headings allowed), 'body' or 'cell' (no headings)."""
    if re.search(r"<\s*[!?]", text):
        return "Comments and declarations are not allowed."
    allowed = _STRUCTURED_NAMES + (["h1", "h2", "h3", "h4", "h5", "h6"] if kind == "document" else [])
    stack = []

    def loose(segment):
        top = stack[-1] if stack else None
        return "Text in a list must be inside <li>." if segment.strip() and top in STRUCTURED_LIST_TAGS else None

    last = 0
    for match in STRUCTURED_TAG_RE.finditer(text):
        problem = loose(text[last:match.start()])
        if problem:
            return problem
        last = match.end()
        closing = match.group(1) == "/"
        name = match.group(2).lower()
        self_closing = re.search(r"/\s*$", match.group(3)) is not None
        rest = re.sub(r"/\s*$", "", match.group(3)).strip()
        if name not in allowed:
            return f"The <{name}> tag is not allowed. Allowed: {', '.join(allowed)}."
        if rest:
            return f"Tags cannot have attributes (<{name}>)."
        parent = stack[-1] if stack else None
        if name == "br":
            if closing:
                return "Use <br/> for a line break."
            if parent in STRUCTURED_LIST_TAGS:
                return "Only <li> can be inside a list."
            continue
        if self_closing:
            return f"Only <br/> can be self-closing (<{name}/>)."
        if closing:
            if not stack or stack.pop() != name:
                return f"Tags are not properly nested or closed (</{name}>)."
            continue
        if name == "li":
            if parent not in STRUCTURED_LIST_TAGS:
                return "<li> must be inside <ul> or <ol>."
        elif parent in STRUCTURED_LIST_TAGS:
            return "Only <li> can be inside a list."
        if name in STRUCTURED_LIST_TAGS:
            if parent is not None and parent != "li":
                return "A list can only be placed at the top level or inside <li>."
            if sum(1 for t in stack if t in STRUCTURED_LIST_TAGS) + 1 > MAX_LIST_DEPTH:
                return f"Lists can be nested at most {MAX_LIST_DEPTH} levels deep."
        if name in STRUCTURED_BLOCK_TAGS and stack:
            return f"<{name}> can only be used at the top level."
        if (name in STRUCTURED_INLINE_TAGS and parent is not None and parent not in STRUCTURED_INLINE_TAGS
                and parent != "li" and parent not in STRUCTURED_BLOCK_TAGS):
            return f"<{name}> cannot be placed inside <{parent}>."
        stack.append(name)
    problem = loose(text[last:])
    if problem:
        return problem
    if stack:
        return f"<{stack[-1]}> is not closed."
    return None


def _structured(obj, key, path, max_len, kind, optional=False):
    value = _text(obj, key, path, max_len, optional=optional)
    problem = structured_markup_problem(value, kind)
    if problem:
        raise BlockRenderError(f"{path}.{key}", problem)
    return value


def _validate_text(data, path):
    _check_keys(data, ["text"], path)
    _text(data, "text", path, 10000)


def _validate_rich_text(data, path):
    _check_keys(data, ["html", "format", "heading_color", "heading_underline", "text_color"], path)
    _one_of(data, "format", [STRUCTURED_TEXT_FORMAT], path)
    structured = data.get("format") == STRUCTURED_TEXT_FORMAT
    if structured:
        _structured(data, "html", path, 20000, "document")
    else:
        _text(data, "html", path, 20000)
    for key in ("heading_color", "heading_underline", "text_color"):
        if data.get(key) is not None and not structured:
            raise BlockRenderError(f"{path}.{key}", "Only available with the structured format.")
    _hex(data, "heading_color", path)
    _hex(data, "text_color", path)
    _bool(data, "heading_underline", path)


def _validate_bullet_list(data, path):
    _check_keys(data, ["items"], path)
    items = _list(data, "items", path, 100)
    for i, item in enumerate(items):
        if not isinstance(item, str):
            raise BlockRenderError(f"{path}.items[{i}]", "Must be text.")
        if len(item) > 500:
            raise BlockRenderError(f"{path}.items[{i}]", "At most 500 characters are allowed.")


def _validate_feature_list(data, path):
    _check_keys(data, ["items"], path)
    for i, item in enumerate(_list(data, "items", path, 60)):
        p = f"{path}.items[{i}]"
        _check_keys(_object(item, p), ["title", "desc"], p)
        _text(item, "title", p, 120)
        _text(item, "desc", p, 600, optional=True)


def _validate_pricing_table(data, path):
    _check_keys(data, ["show_line_detail", "show_tax_column", "note", "labels", "hide_zero_discount", "currency",
                       "amount_format", "table_style", "span_empty_description"], path)
    _bool(data, "show_line_detail", path, required=True)
    _bool(data, "show_tax_column", path, required=True)
    _text(data, "note", path, 500, optional=True)
    if data.get("labels") is not None:
        p = f"{path}.labels"
        _check_keys(_object(data["labels"], p), PRICING_LABEL_KEYS, p)
        for key in PRICING_LABEL_KEYS:
            _text(data["labels"], key, p, 60, optional=True)
    _bool(data, "hide_zero_discount", path)
    _one_of(data, "currency", PRICING_CURRENCIES, path)
    _one_of(data, "amount_format", PRICING_AMOUNT_FORMATS, path)
    _one_of(data, "table_style", PRICING_TABLE_STYLES, path)
    _bool(data, "span_empty_description", path)


def _validate_table(data, path):
    _check_keys(data, ["columns", "rows", "show_header", "header_style", "header_align", "border", "text_color",
                       "header_color"], path)
    columns = _list(data, "columns", path, MAX_TABLE_COLUMNS)
    widths = []
    for i, col in enumerate(columns):
        p = f"{path}.columns[{i}]"
        _check_keys(_object(col, p), ["label", "width", "align"], p)
        _text(col, "label", p, 120, optional=True)
        width = col.get("width")
        if width is not None:
            if not (isinstance(width, int) and not isinstance(width, bool)) or width < 5 or width > 100:
                raise BlockRenderError(f"{p}.width", "Must be a whole percentage from 5 to 100.")
            widths.append(width)
        _one_of(col, "align", TABLE_ALIGNS, p)
    if widths:
        if len(widths) != len(columns):
            raise BlockRenderError(f"{path}.columns", "Give every column a width, or none.")
        if sum(widths) > 100:
            raise BlockRenderError(f"{path}.columns", f"Column widths can add up to at most 100 (currently {sum(widths)}).")
    count = len(columns)
    total_chars = 0
    for i, row in enumerate(_list(data, "rows", path, MAX_TABLE_ROWS)):
        p = f"{path}.rows[{i}]"
        _check_keys(_object(row, p), ["cells", "span", "total"], p)
        span = row.get("span", 1)
        if row.get("span") is not None and (not (isinstance(span, int) and not isinstance(span, bool))
                                            or span < 1 or (count and span > count)):
            raise BlockRenderError(f"{p}.span", f"Must be a whole number from 1 to the number of columns ({count}).")
        _bool(row, "total", p)
        cells = _list(row, "cells", p, MAX_TABLE_COLUMNS)
        if count and len(cells) != count - span + 1:
            raise BlockRenderError(f"{p}.cells", f"Must have {count - span + 1} cells ({count} columns, the first spanning {span}).")
        for j, cell in enumerate(cells):
            cp = f"{p}.cells[{j}]"
            if not isinstance(cell, str):
                raise BlockRenderError(cp, "Must be text.")
            if len(cell) > 2000:
                raise BlockRenderError(cp, "At most 2000 characters are allowed.")
            problem = structured_markup_problem(cell, "cell")
            if problem:
                raise BlockRenderError(cp, problem)
            total_chars += len(cell)
    if total_chars > 20000:
        raise BlockRenderError(f"{path}.rows", "Table text can total at most 20000 characters.")
    _bool(data, "show_header", path)
    _one_of(data, "header_style", TABLE_HEADER_STYLES, path)
    _one_of(data, "header_align", TABLE_ALIGNS, path)
    _one_of(data, "border", TABLE_BORDERS, path)
    _hex(data, "text_color", path)
    _hex(data, "header_color", path)


def _validate_package_cards(data, path):
    _check_keys(data, ["packages", "footnote"], path)
    for i, pkg in enumerate(_list(data, "packages", path, 4)):
        p = f"{path}.packages[{i}]"
        _check_keys(_object(pkg, p), ["name", "price_label", "price", "period", "features", "highlighted", "bullets"], p)
        _text(pkg, "name", p, 60)
        _text(pkg, "price_label", p, 60, optional=True)
        if pkg.get("price") is not None and not (_is_number(pkg["price"]) and pkg["price"] >= 0):
            raise BlockRenderError(f"{p}.price", "Must be a number of 0 or more.")
        _one_of(pkg, "period", list(PACKAGE_PERIODS), p)
        for j, feature in enumerate(_list(pkg, "features", p, 15)):
            if not isinstance(feature, str):
                raise BlockRenderError(f"{p}.features[{j}]", "Must be text.")
            if len(feature) > 200:
                raise BlockRenderError(f"{p}.features[{j}]", "At most 200 characters are allowed.")
        _bool(pkg, "highlighted", p)
        _bool(pkg, "bullets", p)
    _text(data, "footnote", path, 500, optional=True)


PACKAGE_LIMITS = {"description": 1000, "deliverables_heading": 60, "deliverables": 30, "deliverable": 300, "price": 60,
                  "working_days": 60}


def _validate_package(data, path):
    """One package (PACKAGE): description, deliverables heading, deliverables, price and working days, all display
    text (mirror of the PACKAGE case in template-content.ts; the price is never summed)."""
    _check_keys(data, ["description", "deliverables_heading", "deliverables", "price", "working_days"], path)
    _text(data, "description", path, PACKAGE_LIMITS["description"], optional=True)
    _text(data, "deliverables_heading", path, PACKAGE_LIMITS["deliverables_heading"], optional=True)
    deliverables = _list(data, "deliverables", path, PACKAGE_LIMITS["deliverables"])
    for i, item in enumerate(deliverables):
        if not isinstance(item, str):
            raise BlockRenderError(f"{path}.deliverables[{i}]", "Must be text.")
        if len(item) > PACKAGE_LIMITS["deliverable"]:
            raise BlockRenderError(f"{path}.deliverables[{i}]", f"At most {PACKAGE_LIMITS['deliverable']} characters are allowed.")
    _text(data, "price", path, PACKAGE_LIMITS["price"])
    _text(data, "working_days", path, PACKAGE_LIMITS["working_days"], optional=True)


def _validate_milestone_table(data, path):
    _check_keys(data, ["kind", "rows"], path)
    _one_of(data, "kind", ["delivery", "payment"], path, required=True)
    for i, row in enumerate(_list(data, "rows", path, 20)):
        p = f"{path}.rows[{i}]"
        _object(row, p)
        if data["kind"] == "payment":
            _check_keys(row, ["label", "percent", "due"], p)
            _text(row, "label", p, 120)
            _text(row, "due", p, 120, optional=True)
            pct = row.get("percent")
            if not _is_number(pct) or pct <= 0 or pct > 100:
                raise BlockRenderError(f"{p}.percent", "Must be a percentage greater than 0 and at most 100.")
        else:
            _check_keys(row, ["phase", "timeline", "details"], p)
            _text(row, "phase", p, 120)
            _text(row, "timeline", p, 60, optional=True)
            _text(row, "details", p, 600, optional=True)


def _validate_callout(data, path):
    _check_keys(data, ["tone", "text"], path)
    _one_of(data, "tone", list(CALLOUT_TONES), path, required=True)
    _text(data, "text", path, 1000)


def _validate_terms_list(data, path):
    _check_keys(data, ["clauses", "numbered", "closing", "format"], path)
    _one_of(data, "format", [STRUCTURED_TEXT_FORMAT], path)
    structured = data.get("format") == STRUCTURED_TEXT_FORMAT
    total = 0
    for i, clause in enumerate(_list(data, "clauses", path, 40)):
        p = f"{path}.clauses[{i}]"
        _check_keys(_object(clause, p), ["title", "body"], p)
        _text(clause, "title", p, 150, optional=structured)
        if structured:
            total += len(_structured(clause, "body", p, 3000, "body"))
        else:
            total += len(_text(clause, "body", p, 3000))
    if total > 40000:
        raise BlockRenderError(f"{path}.clauses", "Clause text can total at most 40000 characters.")
    _bool(data, "numbered", path, required=True)
    if data.get("closing") is not None:
        p = f"{path}.closing"
        _check_keys(_object(data["closing"], p), ["heading", "signatory_html", "show_date", "show_place"], p)
        _text(data["closing"], "heading", p, 150, optional=True)
        if structured:
            _structured(data["closing"], "signatory_html", p, 2000, "body", optional=True)
        else:
            _text(data["closing"], "signatory_html", p, 2000, optional=True)
        _bool(data["closing"], "show_date", p)
        _bool(data["closing"], "show_place", p)


def validate_heading_style(value):
    """builder_config.heading_style (the template's heading default, server-owned): {color?, underline?}."""
    if value is None:
        return
    _check_keys(_object(value, "heading_style"), ["color", "underline"], "heading_style")
    _hex(value, "color", "heading_style")
    _bool(value, "underline", "heading_style")


def _validate_cover_lines(design, key, path):
    for i, line in enumerate(_list(design, key, path, MAX_COVER_LINES)):
        p = f"{path}.{key}[{i}]"
        _check_keys(_object(line, p), ["text", "size", "color"], p)
        _text(line, "text", p, 200)
        _one_of(line, "size", COVER_LINE_SIZES, p)
        _hex(line, "color", p)


def validate_cover_design(design, path="cover_page.design"):
    """The template cover design (mirror of validateCoverDesign in template-content.ts, structural rules)."""
    _check_keys(_object(design, path), COVER_DESIGN_KEYS, path)
    _text(design, "title", path, 300)
    _hex(design, "title_color", path)
    _bool(design, "title_underline", path)
    _hex(design, "label_color", path)
    _bool(design, "label_underline", path)
    _validate_cover_lines(design, "prepared_for", path)
    _validate_cover_lines(design, "prepared_by", path)
    _one_of(design, "date_format", COVER_DATE_FORMATS, path)
    _hex(design, "date_color", path)


BLOCK_VALIDATORS = {
    "TEXT": _validate_text,
    "RICH_TEXT": _validate_rich_text,
    "BULLET_LIST": _validate_bullet_list,
    "FEATURE_LIST": _validate_feature_list,
    "PRICING_TABLE": _validate_pricing_table,
    "PACKAGE_CARDS": _validate_package_cards,
    "PACKAGE": _validate_package,
    "MILESTONE_TABLE": _validate_milestone_table,
    "CALLOUT": _validate_callout,
    "TERMS_LIST": _validate_terms_list,
    "TABLE": _validate_table,
}


def validate_block(block_id, block):
    """Structural check of one block (envelope, type, layout and the type's data); raises BlockRenderError."""
    path = f"blocks.{block_id}"
    if not isinstance(block_id, str) or not BLOCK_ID_RE.match(block_id):
        raise BlockRenderError(path, 'Block ids must look like "b_name" (lowercase letters, digits and _).')
    _object(block, path)
    _check_keys(block, BLOCK_ENVELOPE_KEYS, path)
    block_type = block.get("type")
    if block_type in DEFERRED_BLOCK_TYPES:
        raise BlockRenderError(f"{path}.type", f"{block_type} blocks are not supported yet.")
    if not isinstance(block_type, str) or block_type not in BLOCK_RENDERERS:
        raise BlockRenderError(f"{path}.type", f"Unknown block type {block_type!r}. Supported: {', '.join(BLOCK_RENDERERS)}.")
    _text(block, "title", path, 120)
    _text(block, "description", path, 300, optional=True)
    if block.get("layout") is not None:
        layouts = BLOCK_LAYOUTS[block_type]
        if not layouts:
            raise BlockRenderError(f"{path}.layout", f"{block_type} blocks have no layout options.")
        _one_of(block, "layout", layouts, path)
    _bool(block, "page_break_before", path)
    _bool(block, "locked", path)
    _bool(block, "hide_title", path)
    _text(block, "subtitle", path, 200, optional=True)
    _hex(block, "title_color", path)
    _bool(block, "title_underline", path)
    level = block.get("title_level")
    if level is not None and (isinstance(level, bool) or level not in TITLE_LEVELS):
        raise BlockRenderError(f"{path}.title_level", f"Must be one of: {', '.join(str(x) for x in TITLE_LEVELS)}.")
    BLOCK_VALIDATORS[block_type](_object(block.get("data"), f"{path}.data"), f"{path}.data")


# ------------------------------------------------- text helpers --------------------------------------------------

INLINE_TAGS = [("b", "b"), ("i", "i"), ("u", "u"), ("strong", "b"), ("em", "i")]


def escape_inline(text):
    """Inline rich text (list items, callouts): everything escaped except b/i/u/strong/em and br, never attributes."""
    text = plain_text(text)
    for name, target in INLINE_TAGS:
        text = text.replace(f"&lt;{name}&gt;", f"<{target}>").replace(f"&lt;/{name}&gt;", f"</{target}>")
    for br in ("&lt;br&gt;", "&lt;br/&gt;", "&lt;br /&gt;"):
        text = text.replace(br, "<br/>")
    return text


def plain_lines(text):
    """Plain text for a Paragraph: escaped, line breaks kept."""
    return plain_text(text).replace("\r\n", "\n").replace("\n", "<br/>")


def safe_paragraph(markup, style, **kwargs):
    """A Paragraph; markup ReportLab cannot parse (e.g. unbalanced tags) is printed without its tags instead."""
    try:
        return Paragraph(markup, style, **kwargs)
    except Exception:
        return Paragraph(re.sub(r"<[^>]+>", "", markup), style, **kwargs)


def money(value):
    return f"Rs {_num(value):,.2f}"


def money_paise(paise):
    return f"Rs {paise / 100:,.2f}"


def percent_label(pct):
    return ("%.2f" % float(pct)).rstrip("0").rstrip(".")


def _round_half_up_div(numerator, denominator):
    if numerator >= 0:
        return (2 * numerator + denominator) // (2 * denominator)
    return -((-2 * numerator + denominator) // (2 * denominator))


def payment_amounts_paise(percents, amount):
    """Milestone amounts (paise) from the saved proposal amount: round(amount_paise x percent / 100) per row; when the
    percentages add up to exactly 100 the last row takes the remainder, so the rows add up to the amount exactly."""
    total_paise = to_paise(amount)
    basis_points = [int(round(float(p) * 100)) for p in percents]
    amounts = [_round_half_up_div(total_paise * bp, 10000) for bp in basis_points]
    if amounts and sum(basis_points) == 10000:
        amounts[-1] = total_paise - sum(amounts[:-1])
    return amounts


def find_payment_table(blocks):
    """The payment MILESTONE_TABLE of the content (enabled or not), or None."""
    for block in blocks.values():
        if block.get("type") == "MILESTONE_TABLE" and (block.get("data") or {}).get("kind") == "payment":
            return block
    return None


def payment_schedule_text(blocks, markup):
    """{{payment_schedule}}: one line per payment milestone, e.g. '• <b>50% Advance:</b> payable on signing.'
    (the wording of the legacy payment terms). Empty when the content has no payment table."""
    table = find_payment_table(blocks)
    if not table:
        return ""
    lines = []
    for row in table["data"]["rows"]:
        head = f"{percent_label(row['percent'])}% {row['label']}"
        due = (row.get("due") or "").strip()
        if markup:
            lines.append(f"• <b>{head}:</b> {due}" if due else f"• <b>{head}</b>")
        else:
            lines.append(f"{head}: {due}" if due else head)
    return "<br/>".join(lines) if markup else "; ".join(lines)


def render_tokens(text, gen, blocks, markup):
    """Replaces the render-time tokens ({{proposal_total}}, {{payment_schedule}}) with values from the saved proposal.

    markup=True: for rich/inline text, before it is escaped (the inserted markup only uses allowlisted tags).
    markup=False: for plain text that is already escaped (the inserted values are escaped here).
    """
    def replace(match):
        value = money(gen.proposal.amount) if match.group(1) == "proposal_total" else payment_schedule_text(blocks, markup)
        return value if markup else plain_text(value)
    return RENDER_TOKEN_RE.sub(replace, text)


def block_table_style(gen, header=True):
    commands = [
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor('#cbd5e1')),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ('TOPPADDING', (0, 0), (-1, -1), 6),
    ]
    if header:
        commands += [
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor(gen.tpl['primary'])),
            ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
            ('FONTNAME', (0, 0), (-1, 0), gen.tpl['font_title']),
        ]
    return commands


def block_table(rows, col_widths, style_commands, header=True):
    """A table that can continue on the next page: the header row repeats and tall rows may split."""
    table = Table(rows, colWidths=col_widths, repeatRows=1 if header else 0, splitInRow=1)
    table.setStyle(TableStyle(style_commands))
    return table


def heading_style_for(gen, block, starts_page):
    """(level, colour, underline) when the block or the template sets a heading style, else None (classic look).

    Level: title_level, else 1 when the block starts a page and 2 otherwise (as the classic heading). Colour and
    underline: the block's own, else the template default (builder_config.heading_style), else the level's colour.
    """
    default = gen.builder_config.get('heading_style')
    default = default if isinstance(default, dict) else {}
    if all(block.get(key) is None for key in ("title_level", "title_color", "title_underline")) and not default:
        return None
    level = block.get("title_level") or (1 if starts_page else 2)
    color = block.get("title_color") or default.get("color")
    underline = block.get("title_underline")
    if not isinstance(underline, bool):
        underline = default.get("underline") is True
    return int(level), color, underline


def block_heading(gen, block, starts_page):
    """The block title: a page heading (as legacy sections) when the block starts a page, else a sub-heading.

    hide_title: no heading at all (like the legacy cover letter and maintenance note).
    subtitle: a grey line directly under the heading (the style of the legacy maintenance page's
    "(* If required by the client only)"); with a subtitle the heading has no extra space below it, as there.
    """
    story = []
    subtitle = (block.get("subtitle") or "").strip()
    heading_style = heading_style_for(gen, block, starts_page)
    if block.get("hide_title") is not True and heading_style is not None:
        # Template heading style (title_level / title_color / title_underline or the template default)
        level, color, underline = heading_style
        title = plain_text(block.get("title") or "")
        if underline:
            title = f"<u>{title}</u>"
        if level == 1:
            style = ParagraphStyle('BlockStyledH1', parent=gen.heading1_style, keepWithNext=True)
        elif level == 2:
            style = ParagraphStyle('BlockStyledH2', parent=gen.heading2_style, keepWithNext=True)
        else:
            style = ParagraphStyle('BlockStyledH3', parent=gen.heading2_style, fontSize=13, leading=17, spaceAfter=6,
                                   keepWithNext=True)
        if color:
            style.textColor = colors.HexColor(color)
        story.append(Paragraph(title, style))
        if level == 1 and not subtitle:
            story.append(Spacer(1, 10))
    elif block.get("hide_title") is not True:
        title = plain_text(block.get("title") or "")
        if starts_page:
            story.append(Paragraph(title, gen.heading1_style))
            if not subtitle:
                story.append(Spacer(1, 10))
        else:
            story.append(Paragraph(title, ParagraphStyle('BlockSubHeading', parent=gen.heading2_style, keepWithNext=True)))
    if subtitle:
        font = gen.tpl['font_body']
        grey_style = ParagraphStyle('BlockSubtitle', parent=gen.body_style,
                                    fontName=f"{font}-Oblique" if font == 'Helvetica' else font,
                                    textColor=colors.HexColor('#6B7280'), spaceAfter=15)
        story.append(Paragraph(plain_text(subtitle), grey_style))
    return story


# ------------------------------------------- structured text (template-only) -------------------------------------
# Opt-in rich text with nested lists (RICH_TEXT / TERMS_LIST format "structured", TABLE cells). Separate from
# parse_html_to_flowables, which legacy sections and classic blocks keep using unchanged. Input is validated first
# (structured_markup_problem), so the tree is always well formed; text is unescaped once and escaped again, and
# only the renderer's own markup (font / i / u / br) reaches ReportLab.

LIST_BULLETS = ["•", "o", "–"]  # per nesting level (all present in Poppins; ▪ is not)
# Characters Poppins cannot draw, for template-only text: arrows come from ReportLab's built-in Symbol font (the
# stored text keeps the original character); the non-breaking hyphen is drawn as a plain hyphen.
SYMBOL_FONT_CHARS = "↑↓←→↔"
GLYPH_SUBSTITUTES = {"\u2011": "-"}


def glyph_fallbacks(markup):
    """Escaped markup with fallbacks for characters the body font lacks (see SYMBOL_FONT_CHARS)."""
    for char, substitute in GLYPH_SUBSTITUTES.items():
        markup = markup.replace(char, substitute)
    return re.sub(f"([{SYMBOL_FONT_CHARS}])", r'<font name="Symbol">\1</font>', markup)


def _structured_tree(text):
    """Nested nodes: ("text", str) or (tag, [children]); "br" is (br, [])."""
    root = ("root", [])
    stack = [root]
    last = 0
    for match in STRUCTURED_TAG_RE.finditer(text):
        if match.start() > last:
            stack[-1][1].append(("text", text[last:match.start()]))
        last = match.end()
        name = match.group(2).lower()
        if name == "br":
            stack[-1][1].append(("br", []))
        elif match.group(1) == "/":
            if len(stack) > 1:
                stack.pop()
        else:
            node = (name, [])
            stack[-1][1].append(node)
            stack.append(node)
    if last < len(text):
        stack[-1][1].append(("text", text[last:]))
    return root[1]


def _roman(n):
    out = ""
    for value, numeral in ((10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while n >= value:
            out += numeral
            n -= value
    return out


def _ordinal(n, level):
    if level == 2:
        return f"{chr(ord('a') + (n - 1) % 26)}."
    if level >= 3:
        return f"{_roman(n)}."
    return f"{n}."


class StructuredText:
    """Flowables for structured text. bullet_level: the list glyph level of top-level lists (2 in clause bodies,
    whose clause is itself the first level); indent: extra left indent of everything (clause bodies)."""

    LIST_INDENT = 18

    def __init__(self, gen, base_style, text_color=None, heading_color=None, heading_underline=False,
                 bullet_level=1, indent=0, item_space=3):
        self.gen = gen
        self.bold_font = gen.tpl['font_title']
        self.bullet_level = bullet_level
        self.indent = indent
        self.heading_color = heading_color or gen.tpl['primary']
        self.heading_underline = heading_underline
        self.body = ParagraphStyle('StructuredBody', parent=base_style, leftIndent=base_style.leftIndent + indent)
        if text_color:
            self.body.textColor = colors.HexColor(text_color)
        self.item_space = item_space

    # inline markup -> ReportLab markup
    def inline(self, nodes):
        out = []
        for name, children in nodes:
            if name == "text":
                value = html.unescape(children)
                value = value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                out.append(glyph_fallbacks(re.sub(r"\s+", " ", value)))
            elif name == "br":
                out.append("<br/>")
            elif name in ("b", "strong"):
                out.append(f'<font name="{self.bold_font}">{self.inline(children)}</font>')
            elif name in ("i", "em"):
                out.append(f"<i>{self.inline(children)}</i>")
            elif name == "u":
                out.append(f"<u>{self.inline(children)}</u>")
            else:  # lists never reach inline(); anything else keeps its text
                out.append(self.inline(children))
        return "".join(out)

    def _paragraph(self, markup, style, bullet=None):
        markup = re.sub(r"^(\s|<br/>)+|(\s|<br/>)+$", "", markup)
        return safe_paragraph(markup, style, bulletText=bullet) if bullet else safe_paragraph(markup, style)

    def heading(self, name, children):
        size, leading = {"h1": (22, 26), "h2": (16, 20), "h3": (14, 18)}.get(name, (12, 16))
        style = ParagraphStyle(f'Structured{name.upper()}', parent=self.body, fontName=self.bold_font, fontSize=size,
                               leading=leading, spaceBefore=6, spaceAfter=6, keepWithNext=True,
                               textColor=colors.HexColor(self.heading_color))
        markup = self.inline(children)
        return self._paragraph(f"<u>{markup}</u>" if self.heading_underline else markup, style)

    def list_flowables(self, name, items, depth):
        """Items of one list; depth 1 for a top-level list."""
        glyph_level = self.bullet_level + depth - 1
        style = ParagraphStyle(
            f'StructuredItem{depth}', parent=self.body,
            leftIndent=self.body.leftIndent + self.LIST_INDENT * depth,
            bulletIndent=self.body.leftIndent + self.LIST_INDENT * (depth - 1) + 4,
            bulletFontName=self.gen.tpl['font_body'], spaceAfter=self.item_space, spaceBefore=0,
        )
        flowables, number = [], 0
        for item_name, children in items:
            if item_name != "li":
                continue
            number += 1
            bullet = _ordinal(number, glyph_level) if name == "ol" else LIST_BULLETS[min(glyph_level, 3) - 1]
            inline_nodes = [c for c in children if c[0] not in STRUCTURED_LIST_TAGS]
            flowables.append(self._paragraph(self.inline(inline_nodes), style, bullet))
            for sub_name, sub_children in children:
                if sub_name in STRUCTURED_LIST_TAGS:
                    flowables.extend(self.list_flowables(sub_name, sub_children, depth + 1))
        if flowables and depth == 1:
            flowables.append(Spacer(1, 4))
        return flowables

    def flowables(self, text, first_bullet=None):
        """first_bullet: a hanging number for the first paragraph (untitled numbered clauses)."""
        nodes = _structured_tree(text)
        parts, run = [], []  # ("para", markup) or ("flow", [flowables])

        def has_text(markup):
            return bool(re.sub(r"<br/>|\s", "", markup))

        def flush():
            markup = self.inline(run)
            run.clear()
            if has_text(markup):
                parts.append(("para", markup))

        for name, children in nodes:
            if name in ("text", "br") or name in STRUCTURED_INLINE_TAGS:
                run.append((name, children))
                continue
            flush()
            if name in ("p", "div"):
                markup = self.inline(children)
                if has_text(markup):
                    parts.append(("para", markup))
            elif name in HEADING_NAMES:
                parts.append(("flow", [self.heading(name, children)]))
            elif name in STRUCTURED_LIST_TAGS:
                parts.append(("flow", self.list_flowables(name, children, 1)))
        flush()

        out = []
        if first_bullet:
            # A numbered list item: list spacing, not paragraph spacing
            hanging = ParagraphStyle('StructuredNumbered', parent=self.body,
                                     leftIndent=self.body.leftIndent + self.LIST_INDENT,
                                     bulletIndent=self.body.leftIndent + 4, bulletFontName=self.gen.tpl['font_body'],
                                     spaceAfter=4)
            if parts and parts[0][0] == "para":
                out.append(self._paragraph(parts.pop(0)[1], hanging, first_bullet))
            else:
                out.append(Paragraph("", hanging, bulletText=first_bullet))
        for kind, value in parts:
            if kind == "para":
                out.append(self._paragraph(value, self.body))
            else:
                out.extend(value)
        return out


HEADING_NAMES = {"h1", "h2", "h3", "h4", "h5", "h6"}


def bold_inline(gen, text):
    """Inline rich text (cover lines, table headers) with <b> drawn in the bold font (Poppins has no bold face
    of its own in ReportLab's mapping)."""
    markup = glyph_fallbacks(escape_inline(text))
    return markup.replace("<b>", f'<font name="{gen.tpl["font_title"]}">').replace("</b>", "</font>")


# --------------------------------------------------- renderers ---------------------------------------------------
# Each renderer: (generator, block, all blocks, starts_page) -> list of flowables. Blocks are already validated.

def draw_text_block(gen, block, blocks, starts_page):
    story = block_heading(gen, block, starts_page)
    text = block["data"]["text"].replace("\r\n", "\n")
    for para in re.split(r"\n\s*\n", text):
        if para.strip():
            story.append(safe_paragraph(plain_lines(para.strip()), gen.body_style))
    return story


def draw_rich_text_block(gen, block, blocks, starts_page):
    data = block["data"]
    if data.get("format") == STRUCTURED_TEXT_FORMAT:
        # Template-only structured text: headings, nested lists, bold, colours
        text = StructuredText(gen, gen.body_style, text_color=data.get("text_color"),
                              heading_color=data.get("heading_color"), heading_underline=data.get("heading_underline") is True)
        return block_heading(gen, block, starts_page) + text.flowables(data["html"])
    # The existing rich-text path (escape_html_except_tags allowlist) used by the legacy text sections
    return block_heading(gen, block, starts_page) + parse_html_to_flowables(data["html"], gen.body_style)


def draw_bullet_list_block(gen, block, blocks, starts_page):
    story = block_heading(gen, block, starts_page)
    items = [item for item in block["data"]["items"] if item.strip()]
    layout = block.get("layout") or "bullets"
    item_style = ParagraphStyle('BlockBulletItem', parent=gen.body_style, leftIndent=18, bulletIndent=4, spaceAfter=4,
                                bulletFontName=gen.tpl['font_body'])
    if layout == "two_column":
        cells = [safe_paragraph(escape_inline(item), item_style, bulletText="•") for item in items]
        rows = [cells[i:i + 2] + [""] * (2 - len(cells[i:i + 2])) for i in range(0, len(cells), 2)]
        if rows:
            story.append(block_table(rows, [CONTENT_WIDTH / 2] * 2, [
                ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('LEFTPADDING', (0, 0), (-1, -1), 0),
                ('TOPPADDING', (0, 0), (-1, -1), 0),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
            ], header=False))
        return story
    for index, item in enumerate(items, start=1):
        bullet = f"{index}." if layout == "numbered" else "•"
        story.append(safe_paragraph(escape_inline(item), item_style, bulletText=bullet))
    return story


def draw_feature_list_block(gen, block, blocks, starts_page):
    story = block_heading(gen, block, starts_page)
    items = block["data"]["items"]
    layout = block.get("layout") or "grid_2"
    title_style = ParagraphStyle('BlockFeatureTitle', parent=gen.body_style, fontName=gen.tpl['font_title'], fontSize=12,
                                 leading=15, spaceAfter=3, textColor=colors.HexColor(gen.tpl['primary']), keepWithNext=True)
    desc_style = ParagraphStyle('BlockFeatureDesc', parent=gen.body_style, fontSize=10, leading=14, spaceAfter=0)

    def card(item):
        content = [Paragraph(plain_text(item["title"]), title_style)]
        if (item.get("desc") or "").strip():
            content.append(safe_paragraph(plain_lines(item["desc"]), desc_style))
        return content

    if layout == "list":
        for item in items:
            story.extend(card(item))
            story.append(Spacer(1, 8))
        return story
    columns = 3 if layout == "grid_3" else 2
    cells = [card(item) for item in items]
    rows = [cells[i:i + columns] + [""] * (columns - len(cells[i:i + columns])) for i in range(0, len(cells), columns)]
    if not rows:
        return story
    commands = [
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('TOPPADDING', (0, 0), (-1, -1), 8),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
    ]
    for r, row in enumerate(rows):
        for c, cell in enumerate(row):
            if cell != "":
                commands.append(('BACKGROUND', (c, r), (c, r), colors.HexColor(gen.tpl['bg_card'])))
                commands.append(('BOX', (c, r), (c, r), 0.5, colors.HexColor('#cbd5e1')))
    story.append(block_table(rows, [CONTENT_WIDTH / columns] * columns, commands, header=False))
    return story


PRICING_DISPLAY_OPTIONS = ["labels", "hide_zero_discount", "currency", "amount_format", "table_style",
                           "span_empty_description"]


def amount_text(value, currency, fmt):
    """A display amount. standard: "Rs 1,234.00" (as money()); plain: no grouping, decimals only when not whole
    ("₹37750"). The value is a saved proposal amount; nothing is calculated here."""
    paise = to_paise(value)
    if fmt == "plain":
        number = str(paise // 100) if paise % 100 == 0 else f"{paise / 100:.2f}"
        return f"{currency}{number}" if currency == "₹" else f"{currency} {number}"
    return f"{currency} {paise / 100:,.2f}"


def pricing_rows_source(gen):
    """The rows the pricing table shows (as draw_pricing_table_block): saved proposal_items, else legacy builder
    rows that add up to the saved subtotal."""
    pricing_conf = gen.builder_config.get('pricing') or {}
    items = gen.proposal.items.all()
    if not items:
        conf_items = pricing_conf.get('items') if isinstance(pricing_conf.get('items'), list) else []
        legacy = [ItemMock(i) for i in conf_items if isinstance(i, dict)]
        if legacy and sum(to_paise(i.cost) for i in legacy) == to_paise(gen.proposal.subtotal):
            items = legacy
    return items, reconcile_pricing_meta(items, pricing_conf.get('items'))


def document_pricing_table(gen, data, show_detail, show_tax):
    """The pricing table with display options (labels, currency, number format, hidden zero discount, a row
    spanning service + description when it has no description, the "document" look). Rows and totals are the
    saved proposal's, exactly as in the standard table."""
    labels = data.get("labels") or {}
    label = lambda key, default: (labels.get(key) or "").strip() or default
    currency = data.get("currency") or "Rs"
    fmt = data.get("amount_format") or "standard"
    document = data.get("table_style") == "document"
    span_empty = data.get("span_empty_description") is True
    money_of = lambda v: amount_text(v, currency, fmt)
    bold = gen.tpl['font_title']
    cell = ParagraphStyle('PricingCell', parent=gen.body_style, fontSize=10.5 if document else gen.body_style.fontSize,
                          leading=14 if document else gen.body_style.leading, spaceAfter=0)
    head = ParagraphStyle('PricingHead', parent=cell, fontName=bold,
                          textColor=colors.white if not document else colors.HexColor('#1F2937'))
    right = ParagraphStyle('PricingRight', parent=cell, alignment=2)
    right_bold = ParagraphStyle('PricingRightBold', parent=right, fontName=bold)

    items, meta = pricing_rows_source(gen)
    cost_col = 3 if show_tax else 2
    header = [label("service", "Service Item"), label("description", "Description")]
    header += [label("tax", "Tax")] if show_tax else []
    header += [label("cost", "Cost (INR)")]
    rows = [[Paragraph(plain_text(h), head) for h in header]]
    commands = []
    for idx, item in enumerate(items):
        description_raw = item.description or ""
        description = escape_html_except_tags(description_raw or "-").replace("\n", "<br/>")
        detail = pricing_detail(meta[idx]) if (meta and show_detail) else ""
        if detail:
            description = f"{description}<br/><font size=\"9\" color=\"#64748b\">{detail}</font>"
        r = len(rows)
        service = safe_paragraph(f'<font name="{bold}">{escape_html_except_tags(item.service)}</font>', cell)
        if span_empty and not description_raw.strip() and not detail:
            row = [service, ""]
            commands.append(('SPAN', (0, r), (1, r)))
        else:
            row = [service, safe_paragraph(description, cell)]
        if show_tax:
            row.append(Paragraph(money_of(meta[idx]["tax"]) if (meta and meta[idx]["consistent"]) else "-", right))
        row.append(Paragraph(money_of(item.cost), right))
        rows.append(row)
    if not items:
        row = [safe_paragraph(f'<font name="{bold}">{escape_html_except_tags(gen.proposal.title)}</font>', cell),
               Paragraph("Professional development services", cell)]
        if show_tax:
            row.append(Paragraph("-", right))
        row.append(Paragraph(money_of(gen.proposal.amount), right))
        rows.append(row)

    body_end = len(rows) - 1
    totals = [("subtotal", "Subtotal", gen.proposal.subtotal)]
    if not (data.get("hide_zero_discount") is True and to_paise(gen.proposal.discount) == 0):
        totals.append(("discount", "Discount", gen.proposal.discount))
    totals.append(("grand_total", "Grand Total", gen.proposal.amount))
    for key, default, value in totals:
        r = len(rows)
        is_grand = key == "grand_total"
        grand_style = ParagraphStyle('PricingGrand', parent=right_bold, textColor=colors.HexColor(gen.tpl['primary']))
        style = grand_style if (document and is_grand) else right_bold
        if document:
            # The total label spans the columns before the amount, right-aligned
            rows.append([Paragraph(plain_text(label(key, default)), style)] + [""] * (cost_col - 1)
                        + [Paragraph(money_of(value), style)])
            commands.append(('SPAN', (0, r), (cost_col - 1, r)))
        else:
            pad = [""] if show_tax else []
            total_label = ParagraphStyle('PricingTotalLabel', parent=cell, fontName=bold)
            rows.append(["", Paragraph(plain_text(label(key, default)), total_label)] + pad
                        + [Paragraph(money_of(value), right_bold)])

    widths = [130, 190, 70, 90] if show_tax else [150, 230, 100]
    if document:
        commands += [
            ('GRID', (0, 0), (-1, -1), 0.6, colors.HexColor('#d9d9d9')),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ('TOPPADDING', (0, 0), (-1, -1), 5),
        ]
    else:
        commands += [
            ('GRID', (0, 0), (-1, body_end), 0.5, colors.HexColor('#cbd5e1')),
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor(gen.tpl['primary'])),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('BACKGROUND', (1, -1), (-1, -1), colors.HexColor(gen.tpl['bg_card'])),
            ('BOX', (1, -1), (-1, -1), 1, colors.HexColor(gen.tpl['primary'])),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
            ('TOPPADDING', (0, 0), (-1, -1), 8),
        ]
    story = [block_table(rows, widths, commands)]
    if (data.get("note") or "").strip():
        story.append(Spacer(1, 8))
        story.append(safe_paragraph(plain_lines(data["note"]), gen.meta_style))
    return story


def draw_pricing_table_block(gen, block, blocks, starts_page):
    """The proposal's own pricing (as draw_pricing): rows are the saved proposal_items and the totals are the saved
    proposals.subtotal / discount / amount, never recalculated here. The block only sets display options."""
    data = block["data"]
    show_detail = data.get("show_line_detail") is True
    show_tax = data.get("show_tax_column") is True
    story = block_heading(gen, block, starts_page)
    if any(data.get(key) is not None for key in PRICING_DISPLAY_OPTIONS):
        return story + document_pricing_table(gen, data, show_detail, show_tax)

    pricing_conf = gen.builder_config.get('pricing') or {}
    items = gen.proposal.items.all()
    if not items:
        # Legacy: no saved rows but builder rows that add up to the saved subtotal (same rule as draw_pricing)
        conf_items = pricing_conf.get('items') if isinstance(pricing_conf.get('items'), list) else []
        legacy = [ItemMock(i) for i in conf_items if isinstance(i, dict)]
        if legacy and sum(to_paise(i.cost) for i in legacy) == to_paise(gen.proposal.subtotal):
            items = legacy
    meta = reconcile_pricing_meta(items, pricing_conf.get('items'))

    header = ["Service Item", "Description"] + (["Tax"] if show_tax else []) + ["Cost (INR)"]
    rows = [header]
    for idx, item in enumerate(items):
        description = escape_html_except_tags(item.description or "-")
        detail = pricing_detail(meta[idx]) if (meta and show_detail) else ""
        if detail:
            description = f"{description}<br/><font size=\"9\" color=\"#64748b\">{detail}</font>"
        row = [safe_paragraph(f"<b>{escape_html_except_tags(item.service)}</b>", gen.body_style),
               safe_paragraph(description, gen.body_style)]
        if show_tax:
            row.append(money(meta[idx]["tax"]) if (meta and meta[idx]["consistent"]) else "-")
        row.append(money(item.cost))
        rows.append(row)
    if not items:
        row = [safe_paragraph(f"<b>{escape_html_except_tags(gen.proposal.title)}</b>", gen.body_style),
               Paragraph("Professional development services", gen.body_style)]
        if show_tax:
            row.append("-")
        row.append(money(gen.proposal.amount))
        rows.append(row)

    pad = [""] if show_tax else []
    rows.append(["", "Subtotal"] + pad + [money(gen.proposal.subtotal)])
    rows.append(["", "Discount"] + pad + [money(gen.proposal.discount)])
    rows.append(["", "Grand Total"] + pad + [money(gen.proposal.amount)])

    widths = [130, 190, 70, 90] if show_tax else [150, 230, 100]
    story.append(block_table(rows, widths, [
        ('GRID', (0, 0), (-1, -4), 0.5, colors.HexColor('#cbd5e1')),
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor(gen.tpl['primary'])),
        ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
        ('FONTNAME', (0, 0), (-1, 0), gen.tpl['font_title']),
        ('ALIGN', (2, 1), (-1, -1), 'RIGHT'),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('FONTNAME', (1, -3), (-1, -1), gen.tpl['font_title']),
        ('BACKGROUND', (1, -1), (-1, -1), colors.HexColor(gen.tpl['bg_card'])),
        ('BOX', (1, -1), (-1, -1), 1, colors.HexColor(gen.tpl['primary'])),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ('TOPPADDING', (0, 0), (-1, -1), 8),
    ]))
    if (data.get("note") or "").strip():
        story.append(Spacer(1, 8))
        story.append(safe_paragraph(plain_lines(data["note"]), gen.meta_style))
    return story


def package_price_text(pkg):
    """Display price of a package: its label, else the price with its period, else '-'. Never added to any total."""
    label = (pkg.get("price_label") or "").strip()
    if label:
        return label
    price = pkg.get("price")
    if _is_number(price):
        period = PACKAGE_PERIODS.get(pkg.get("period"))
        return f"{money(price)} {period}" if period else money(price)
    return "-"


def draw_package_cards_block(gen, block, blocks, starts_page):
    """Display-only packages / options (also used for additional charges): prices are shown, never summed."""
    story = block_heading(gen, block, starts_page)
    data = block["data"]
    packages = data["packages"]
    layout = block.get("layout") or "cards"
    def feature_line(pkg, feature):
        # bullets: false prints the features as plain lines (the legacy SSL row); the default is bulleted
        return plain_text(feature) if pkg.get("bullets") is False else f"• {plain_text(feature)}"

    features_text = lambda pkg: "<br/>".join(feature_line(pkg, f) for f in pkg["features"] if f.strip())

    if packages and layout == "table":
        rows = [["Item", "Description", "Cost"]]
        commands = block_table_style(gen) + [
            ('BOTTOMPADDING', (0, 0), (-1, -1), 8), ('TOPPADDING', (0, 0), (-1, -1), 8),
            ('LEFTPADDING', (0, 0), (-1, -1), 8), ('RIGHTPADDING', (0, 0), (-1, -1), 8),
        ]
        for r, pkg in enumerate(packages, start=1):
            rows.append([
                Paragraph(f"<b>{plain_text(pkg['name'])}</b>", gen.body_style),
                safe_paragraph(features_text(pkg), gen.body_style),
                Paragraph(plain_text(package_price_text(pkg)), gen.body_style),
            ])
            if pkg.get("highlighted") is True:
                commands.append(('BACKGROUND', (0, r), (-1, r), colors.HexColor(gen.tpl['bg_card'])))
        story.append(block_table(rows, [120, 240, 120], commands))
    elif packages:
        name_style = ParagraphStyle('BlockPackageName', parent=gen.body_style, fontName=gen.tpl['font_title'], fontSize=13,
                                    leading=16, alignment=1, spaceAfter=4)
        price_style = ParagraphStyle('BlockPackagePrice', parent=gen.body_style, fontName=gen.tpl['font_title'], fontSize=12,
                                     leading=15, alignment=1, spaceAfter=8, textColor=colors.HexColor(gen.tpl['primary']))
        feature_style = ParagraphStyle('BlockPackageFeature', parent=gen.body_style, fontSize=9, leading=12, spaceAfter=3)
        cells, commands = [], [
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('TOPPADDING', (0, 0), (-1, -1), 10), ('BOTTOMPADDING', (0, 0), (-1, -1), 10),
            ('LEFTPADDING', (0, 0), (-1, -1), 8), ('RIGHTPADDING', (0, 0), (-1, -1), 8),
        ]
        for c, pkg in enumerate(packages):
            content = [Paragraph(plain_text(pkg["name"]), name_style),
                       Paragraph(plain_text(package_price_text(pkg)), price_style)]
            content += [Paragraph(feature_line(pkg, f), feature_style) for f in pkg["features"] if f.strip()]
            cells.append(content)
            highlighted = pkg.get("highlighted") is True
            commands.append(('BOX', (c, 0), (c, 0), 1.5 if highlighted else 0.5,
                             colors.HexColor(gen.tpl['primary'] if highlighted else '#cbd5e1')))
            if highlighted:
                commands.append(('BACKGROUND', (c, 0), (c, 0), colors.HexColor(gen.tpl['bg_card'])))
        story.append(block_table([cells], [CONTENT_WIDTH / len(packages)] * len(packages), commands, header=False))
    if (data.get("footnote") or "").strip():
        story.append(Spacer(1, 8))
        story.append(safe_paragraph(plain_lines(data["footnote"]), gen.meta_style))
    return story


def package_cost_text(data):
    """'₹5000, 4–7 working days' (the price, then the working days when given): display text, never summed."""
    price = (data.get("price") or "").strip()
    days = (data.get("working_days") or "").strip()
    return f"{price}, {days}" if price and days else price or days


def draw_package_block(gen, block, blocks, starts_page):
    """One package (PACKAGE) in the template's classic look: title, description, a deliverables heading with the
    deliverables as bullets, then "Cost: price, working days" in bold. Fixed document designs draw their own."""
    story = block_heading(gen, block, starts_page)
    data = block["data"]
    if (data.get("description") or "").strip():
        story.append(safe_paragraph(bold_inline(gen, data["description"]), gen.body_style))
    heading = (data.get("deliverables_heading") or "").strip()
    if heading:
        story.append(Paragraph(plain_text(heading), ParagraphStyle(
            'PackageDeliverablesHeading', parent=gen.body_style, fontName=gen.tpl['font_title'], spaceAfter=4,
            keepWithNext=True)))
    item_style = ParagraphStyle('PackageDeliverable', parent=gen.body_style, leftIndent=18, bulletIndent=4, spaceAfter=3,
                                bulletFontName=gen.tpl['font_body'])
    items = [item for item in data["deliverables"] if item.strip()]
    for item in items:
        story.append(safe_paragraph(bold_inline(gen, item), item_style, bulletText="•"))
    cost = package_cost_text(data)
    if cost:
        story.append(Spacer(1, 6))
        story.append(Paragraph(f'<font name="{gen.tpl["font_title"]}">Cost: {glyph_fallbacks(plain_text(cost))}</font>',
                               gen.body_style))
    return story


def draw_milestone_table_block(gen, block, blocks, starts_page):
    story = block_heading(gen, block, starts_page)
    data = block["data"]
    rows_in = data["rows"]
    if not rows_in:
        return story
    if data["kind"] == "delivery":
        # The layout of the legacy deliverables table
        rows = [["Phase / Milestone", "Timeline", "Deliverables / Details"]]
        for row in rows_in:
            rows.append([
                Paragraph(f"<b>{plain_text(row['phase'])}</b>", gen.body_style),
                Paragraph(plain_text(row.get('timeline') or ''), gen.body_style),
                safe_paragraph(plain_lines(row.get('details') or ''), gen.body_style),
            ])
        story.append(block_table(rows, [120, 80, 280], block_table_style(gen)))
        return story

    # Payment schedule: percentages from the content, amounts derived from the saved proposal amount
    amounts = payment_amounts_paise([row["percent"] for row in rows_in], gen.proposal.amount)
    rows = [["Milestone", "Due", "Share", "Amount (INR)"]]
    for row, paise in zip(rows_in, amounts):
        rows.append([
            Paragraph(f"<b>{plain_text(row['label'])}</b>", gen.body_style),
            Paragraph(plain_text(row.get('due') or ''), gen.body_style),
            f"{percent_label(row['percent'])}%",
            money_paise(paise),
        ])
    total_pct = sum(int(round(float(row["percent"]) * 100)) for row in rows_in) / 100
    rows.append(["", "Total", f"{percent_label(total_pct)}%", money_paise(sum(amounts))])
    story.append(block_table(rows, [150, 170, 60, 100], block_table_style(gen) + [
        ('ALIGN', (2, 1), (-1, -1), 'RIGHT'),
        ('FONTNAME', (1, -1), (-1, -1), gen.tpl['font_title']),
        ('BACKGROUND', (1, -1), (-1, -1), colors.HexColor(gen.tpl['bg_card'])),
    ]))
    return story


def draw_callout_block(gen, block, blocks, starts_page):
    """A bordered note (the style of the legacy maintenance note) with a tone colour."""
    story = block_heading(gen, block, starts_page)
    data = block["data"]
    style = ParagraphStyle(
        'BlockCallout', parent=gen.body_style, fontName=gen.tpl['font_body'],
        backColor=colors.HexColor(gen.tpl['bg_card']), borderColor=colors.HexColor(CALLOUT_TONES[data["tone"]]),
        borderWidth=1, borderPadding=10, spaceBefore=10, spaceAfter=10,
    )
    story.append(safe_paragraph(escape_inline(render_tokens(data["text"], gen, blocks, markup=True)), style))
    return story


def structured_clauses(gen, data, blocks):
    """Structured clauses: "N. Title" in bold with the body indented under it (its lists one level deeper), or for
    an untitled clause the number hanging before the body's first paragraph."""
    numbered = data["numbered"] is True
    bold = gen.tpl['font_title']
    indent = StructuredText.LIST_INDENT
    title_style = ParagraphStyle('StructuredClauseTitle', parent=gen.body_style, leftIndent=indent if numbered else 0,
                                 bulletIndent=4, bulletFontName=bold, spaceBefore=4, spaceAfter=4, keepWithNext=True)
    story = []
    for index, clause in enumerate(data["clauses"], start=1):
        title = (clause.get("title") or "").strip()
        body = render_tokens(clause["body"], gen, blocks, markup=True)
        number = f"{index}." if numbered else None
        if title:
            markup = f'<font name="{bold}">{render_tokens(plain_text(title), gen, blocks, markup=False)}</font>'
            story.append(safe_paragraph(markup, title_style, bulletText=number) if number else safe_paragraph(markup, title_style))
            story.extend(StructuredText(gen, gen.body_style, bullet_level=2, indent=indent if numbered else 0).flowables(body))
        else:
            story.extend(StructuredText(gen, gen.body_style, bullet_level=2).flowables(body, first_bullet=number))
    return story


def draw_terms_list_block(gen, block, blocks, starts_page):
    """Numbered clauses and an optional closing (the layout of the legacy terms and conditions page)."""
    story = block_heading(gen, block, starts_page)
    data = block["data"]
    if data.get("format") == STRUCTURED_TEXT_FORMAT:
        story.extend(structured_clauses(gen, data, blocks))
    else:
        clause_title_style = ParagraphStyle('ClauseTitle', parent=gen.heading2_style, fontSize=13, leading=16,
                                            spaceBefore=8, spaceAfter=4, keepWithNext=True)
        for index, clause in enumerate(data["clauses"], start=1):
            title = render_tokens(plain_text(clause["title"]), gen, blocks, markup=False)
            if data["numbered"] is True:
                title = f"{index}. {title}"
            story.append(safe_paragraph(title, clause_title_style))
            story.extend(parse_html_to_flowables(render_tokens(clause["body"], gen, blocks, markup=True), gen.body_style))

    closing = data.get("closing")
    if closing:
        story.append(Spacer(1, 20))
        heading = (closing.get("heading") or "").strip()
        if heading:
            wish_style = ParagraphStyle('WishHeading', parent=gen.heading1_style, fontSize=16, leading=20,
                                        textColor=colors.HexColor(gen.tpl['primary']), spaceBefore=15, spaceAfter=15,
                                        keepWithNext=True)
            story.append(Paragraph(render_tokens(plain_text(heading), gen, blocks, markup=False), wish_style))
        sig_col_style = ParagraphStyle('SigColumn', parent=gen.body_style, fontSize=11, leading=15,
                                       textColor=colors.HexColor('#2d3748'))
        right_align_style = ParagraphStyle('SigColumnRight', parent=sig_col_style, alignment=2)
        signatory = render_tokens(closing.get("signatory_html") or "", gen, blocks, markup=True)
        if data.get("format") == STRUCTURED_TEXT_FORMAT:
            left = StructuredText(gen, ParagraphStyle('SigColumnTight', parent=sig_col_style, spaceAfter=0)).flowables(signatory)
        else:
            left = parse_html_to_flowables(signatory, sig_col_style)
        right = ""
        if closing.get("show_place") is True:
            # The cover's place above the date (as the hand-made proposals' closing); bold font for the look of <b>
            place = (gen.builder_config.get('cover_page') or {}).get('place', '')
            place = place.strip() if isinstance(place, str) else ''
            right = [Paragraph(f'<font name="{gen.tpl["font_title"]}">{plain_text(place or "Kochi")}</font>',
                               right_align_style)]
        if closing.get("show_date") is True:
            doc_date = (gen.builder_config.get('cover_page') or {}).get('proposalDate', '')
            doc_date = doc_date.strip() if isinstance(doc_date, str) else ''
            if not doc_date:
                import datetime
                doc_date = datetime.date.today().strftime("%d-%m-%Y")
            if isinstance(right, list):
                right.append(Paragraph(f'<font name="{gen.tpl["font_title"]}">{plain_text(doc_date)}</font>',
                                       right_align_style))
            else:
                right = Paragraph(f"<b>{plain_text(doc_date)}</b>", right_align_style)
        if left or right:
            story.append(block_table([[left or "", right]], [320, 160], [
                ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('LEFTPADDING', (0, 0), (-1, -1), 0),
                ('RIGHTPADDING', (0, 0), (-1, -1), 0),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
                ('TOPPADDING', (0, 0), (-1, -1), 0),
            ], header=False))
    return story


TABLE_ALIGNMENT = {"left": 0, "center": 1, "right": 2}


def table_border_commands(border):
    if border == "none":
        return []
    if border == "double":
        # Double rules, as Word's double table borders
        return [('GRID', (0, 0), (-1, -1), 0.5, colors.black, None, None, None, 2, 2)]
    if border == "pink":
        return [('GRID', (0, 0), (-1, -1), 0.75, colors.HexColor('#f4b6c2'))]
    if border == "dotted":
        return [('GRID', (0, 0), (-1, -1), 0.75, colors.black, None, (1, 1.5))]
    return [('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor('#cbd5e1'))]


def draw_table_block(gen, block, blocks, starts_page):
    """A display-only table: header labels, column widths and alignment, rich cells (lists allowed), rows whose
    first cell spans columns, bold total rows. Nothing here is a proposal amount or is ever summed. The header
    row repeats on each page and tall rows may split across pages."""
    story = block_heading(gen, block, starts_page)
    data = block["data"]
    columns = data["columns"]
    count = len(columns)
    if not count or not data["rows"]:
        return story
    if all(col.get("width") is not None for col in columns):
        widths = [CONTENT_WIDTH * col["width"] / 100 for col in columns]
    else:
        widths = [CONTENT_WIDTH / count] * count
    bold = gen.tpl['font_title']
    text_color = data.get("text_color")
    cell_style = ParagraphStyle('TableCell', parent=gen.body_style, fontSize=10.5, leading=14, spaceAfter=2)
    if text_color:
        cell_style.textColor = colors.HexColor(text_color)
    header_style_name = data.get("header_style") or "filled"
    show_header = data.get("show_header") is not False

    def aligned(base, align):
        return ParagraphStyle(f'TableCell{align}', parent=base, alignment=TABLE_ALIGNMENT.get(align or "left", 0))

    total_style = ParagraphStyle('TableTotal', parent=cell_style, fontName=bold)

    def cell_flowables(markup, align, total=False):
        style = aligned(total_style if total else cell_style, align)
        flowables = StructuredText(gen, style, item_space=1).flowables(markup)
        return flowables or ""

    rows, commands = [], []
    if show_header:
        head = ParagraphStyle('TableHead', parent=cell_style,
                              fontName=bold if header_style_name != "plain" else gen.tpl['font_body'])
        if header_style_name == "filled":
            head.textColor = colors.HexColor(data.get("header_color") or "#FFFFFF")
            commands.append(('BACKGROUND', (0, 0), (-1, 0), colors.HexColor(gen.tpl['primary'])))
        elif data.get("header_color"):
            head.textColor = colors.HexColor(data["header_color"])
        header_align = data.get("header_align")
        rows.append([safe_paragraph(bold_inline(gen, col.get("label") or ""),
                                    aligned(head, header_align or col.get("align"))) for col in columns])
    for row in data["rows"]:
        span = row.get("span") or 1
        total = row.get("total") is True
        r = len(rows)
        cells = []
        for j, markup in enumerate(row["cells"]):
            column = 0 if j == 0 else span + j - 1
            cells.append(cell_flowables(markup, columns[column].get("align"), total))
            if j == 0 and span > 1:
                cells.extend([""] * (span - 1))
        if span > 1:
            commands.append(('SPAN', (0, r), (span - 1, r)))
        rows.append(cells)
    commands += table_border_commands(data.get("border") or "grid") + [
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]
    story.append(block_table(rows, widths, commands, header=show_header))
    return story


def cover_line_style(gen, size, color, name):
    font_size, leading = {"large": (20, 27), "medium": (14, 20), "small": (10.5, 14)}[size or "medium"]
    # Regular weight; <b> in the line selects the bold face
    return ParagraphStyle(name, parent=gen.body_style, fontName=gen.tpl['font_body'], fontSize=font_size,
                          leading=leading, spaceAfter=0, textColor=colors.HexColor(color))


def draw_template_cover(gen):
    """The template cover (cover_page.design; template content only, the classic draw_cover_page is unchanged):
    logo, the title (line breaks kept, colour and underline), "Prepared For" / "Prepared By" lines with their
    sizes and colours, then DATE and PLACE. The date is cover_page.proposalDate as saved (DD-MM-YYYY when the
    design asks for it at creation)."""
    conf = gen.builder_config.get('cover_page') or {}
    design = conf["design"]
    story = []
    logo_path = find_asset(gen.media_root, "grehasoftlogo.png")
    try:
        if logo_path and os.path.exists(logo_path):
            from PIL import Image as PILImage
            from reportlab.platypus import Image
            img = PILImage.open(logo_path)
            logo_width = 250
            logo = Image(logo_path, width=logo_width, height=logo_width * (img.size[1] / img.size[0]))
            logo.hAlign = 'CENTER'
            story.append(logo)
        else:
            story.append(Spacer(1, 60))
    except Exception as e:
        print("Logo drawing error:", e, file=sys.stderr)
        story.append(Spacer(1, 60))
    story.append(Spacer(1, 26))

    title = "<br/>".join(plain_text(line.strip()) for line in (design.get("title") or "").splitlines() if line.strip())
    if design.get("title_underline") is not False:
        title = f"<u>{title}</u>"
    title_style = ParagraphStyle('TemplateCoverTitle', parent=gen.body_style, fontName=gen.tpl['font_title'],
                                 fontSize=22, leading=34, alignment=1, spaceAfter=0,
                                 textColor=colors.HexColor(design.get("title_color") or '#047857'))
    story.append(Paragraph(title, title_style))
    story.append(Spacer(1, 40))

    label_color = design.get("label_color") or '#1F2937'
    label_style = ParagraphStyle('TemplateCoverLabel', parent=gen.body_style, fontSize=12.5, leading=17, spaceAfter=4,
                                 textColor=colors.HexColor(label_color))
    underline_labels = design.get("label_underline") is not False

    def section(label, lines, default_color):
        text = f"<u>{label}</u>" if underline_labels else label
        story.append(Paragraph(text, label_style))
        for i, line in enumerate(lines):
            style = cover_line_style(gen, line.get("size"), line.get("color") or default_color, f'TemplateCoverLine{i}')
            story.append(safe_paragraph(bold_inline(gen, line.get("text") or ""), style))

    section("Prepared For:", design.get("prepared_for") or [], '#0753F6')
    story.append(Spacer(1, 44))
    section("Prepared By:", design.get("prepared_by") or [], '#047857')
    story.append(Spacer(1, 40))

    doc_date = conf.get('proposalDate', '')
    doc_date = doc_date.strip() if isinstance(doc_date, str) else ''
    if not doc_date:
        import datetime
        doc_date = datetime.date.today().strftime("%d-%m-%Y")
    place = conf.get('place', '')
    place = (place.strip() if isinstance(place, str) else '') or "Kochi"
    value_color = design.get("date_color") or '#0753F6'
    meta = ParagraphStyle('TemplateCoverMeta', parent=gen.body_style, fontSize=9.5, leading=14, spaceAfter=0,
                          textColor=colors.HexColor('#1F2937'))
    story.append(Paragraph(f"DATE:&nbsp; <font color='{value_color}'>{plain_text(doc_date)}</font>", meta))
    story.append(Paragraph(f"PLACE:&nbsp; <font color='{value_color}'>{plain_text(place)}</font>", meta))
    return story


# The fixed, explicit renderer registry (no dynamic lookup): a type that is not a key here is never rendered.
BLOCK_RENDERERS = {
    "TEXT": draw_text_block,
    "RICH_TEXT": draw_rich_text_block,
    "BULLET_LIST": draw_bullet_list_block,
    "FEATURE_LIST": draw_feature_list_block,
    "PRICING_TABLE": draw_pricing_table_block,
    "PACKAGE_CARDS": draw_package_cards_block,
    "PACKAGE": draw_package_block,
    "MILESTONE_TABLE": draw_milestone_table_block,
    "CALLOUT": draw_callout_block,
    "TERMS_LIST": draw_terms_list_block,
    "TABLE": draw_table_block,
}


# ---------------------------------------------------------------------------------------------------------------
# Fixed document designs (builder_config.document_design, server-owned: copied from the template's
# style.document_design when a proposal is created). A design recreates one hand-made document exactly: its own
# page backgrounds, frames, cover and typography, measured from the original PDF. The content (text, packages,
# terms) still comes from the blocks, so it stays editable; the look does not (the Builder hides the design
# controls, and colours / theme / margins of builder_config are not used). Proposals without document_design
# never reach this code.
# ---------------------------------------------------------------------------------------------------------------

DOCUMENT_DESIGNS = ["logo_branding"]
DESIGN_FONTS = {
    "Poppins-Light": "Poppins-Light.ttf",
    "Poppins-SemiBold": "Poppins-SemiBold.ttf",
    "Carlito": "Carlito-Regular.ttf",  # metric-compatible with Calibri (the original document's label font)
    "Carlito-Bold": "Carlito-Bold.ttf",
}


def resolve_document_design(builder_config):
    """The fixed design of typed content, or None. Unknown values are an error (never a silent fallback)."""
    value = builder_config.get("document_design")
    if value is None:
        return None
    if not isinstance(value, str) or value not in DOCUMENT_DESIGNS:
        raise BlockRenderError("document_design", f"Must be one of: {', '.join(DOCUMENT_DESIGNS)}.")
    return value


def setup_design_fonts():
    fonts_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")
    registered = set(pdfmetrics.getRegisteredFontNames())
    for name, filename in DESIGN_FONTS.items():
        if name in registered:
            continue
        path = os.path.join(fonts_dir, filename)
        if not os.path.exists(path):
            raise BlockRenderError("document_design", f"The design font {filename} is missing.")
        pdfmetrics.registerFont(TTFont(name, path))


from reportlab.platypus import Flowable as _Flowable, BaseDocTemplate as _BaseDocTemplate, PageTemplate as _PageTemplate


class AbsoluteDrawing(_Flowable):
    """A flowable that draws in page coordinates (a designed cover); it takes no space in the frame."""

    def __init__(self, painter):
        super().__init__()
        self.painter = painter

    def wrap(self, avail_width, avail_height):
        return avail_width, 0

    def draw(self):
        x, y = self.canv.absolutePosition(0, 0)
        self.canv.saveState()
        self.canv.translate(-x, -y)
        self.painter(self.canv)
        self.canv.restoreState()


SYNTHETIC_BOLD_STROKE = 0.343  # the outline Word adds to "bold" text in a font without a bold face (Poppins Light)


class TextRunsLine(_Flowable):
    """One line of text runs at exact offsets: [(text, font size, extra space before[, synthetic bold])], all in
    one font. Laid out like a one-line Paragraph (height = leading, baseline `ascent` below the top) so it sits on
    the line grid. Synthetic bold: the glyphs filled and outlined (text render mode 2), as Word draws them."""

    def __init__(self, runs, font, color, indent, leading, ascent, space_before):
        super().__init__()
        self.runs, self.font, self.color = runs, font, color
        self.indent, self.leading, self.ascent, self.spaceBefore = indent, leading, ascent, space_before

    def wrap(self, avail_width, avail_height):
        return avail_width, self.leading

    def getSpaceBefore(self):
        return self.spaceBefore

    def draw(self):
        x, y = self.indent, self.leading - self.ascent
        canv = self.canv
        for run in self.runs:
            text, size, gap = run[:3]
            x += gap
            canv.saveState()
            canv.setFillColor(self.color)
            text_object = canv.beginText(x, y)
            text_object.setFont(self.font, size)
            if len(run) > 3 and run[3]:
                canv.setStrokeColor(self.color)
                canv.setLineWidth(SYNTHETIC_BOLD_STROKE)
                text_object.setTextRenderMode(2)
            text_object.textOut(text)
            canv.drawText(text_object)
            canv.restoreState()
            x += pdfmetrics.stringWidth(text, self.font, size)


def inline_run_lines(nodes, bold=False):
    """Lines of (text, bold) runs from structured inline nodes (<br/> starts a line; i/u keep their text)."""
    lines = [[]]
    for name, children in nodes:
        if name == "text":
            value = re.sub(r"\s+", " ", html.unescape(children))
            if value:
                lines[-1].append((value, bold))
        elif name == "br":
            lines.append([])
        else:
            sub = inline_run_lines(children, bold or name in ("b", "strong"))
            lines[-1].extend(sub[0])
            lines.extend(sub[1:])
    return lines


def classic_markups(html_text):
    """Paragraph markups of the classic rich-text format (the split of parse_html_to_flowables, as strings)."""
    text = escape_html_except_tags((html_text or "").strip())
    if not any(tag in text for tag in ['<p>', '<li>', '<div>', '<h1>', '<h2>', '<h3>', '<h4>', '<h5>', '<h6>']):
        return [line.strip() for line in text.split('\n') if line.strip()]
    out = []
    for part in re.split(r'</?(?:p|li|div|h1|h2|h3|h4|h5|h6)>\s*', text):
        part = part.strip()
        if part and re.sub(r'<[^>]+>', '', part).strip():
            out.append(part.replace('\n', '<br/>') if '<' not in part else part)
    return out


NUMBERED_TITLE_RE = re.compile(r"^\s*(\d{1,2}[.)])\s+(.+)$", re.S)


class LogoBrandingDesign:
    """The Logo & Branding Proposal, recreated from the hand-made Meral Exports PDF (A4 portrait).

    Every position and size below is measured from that PDF (points; vertical positions from the top of the page,
    baseline to baseline). Text is placed on its line grid: each paragraph gets the space before it that puts its
    first baseline at the original distance from the previous baseline (ReportLab puts a paragraph's first baseline
    one font size below its top, and its last baseline leading - font size above its bottom).
    """

    ASSET_DIR = "proposal-designs/logo-branding"
    # Later pages: the text block from 97.1 pt below the top (first 12 pt baseline at 109.1) to 72 pt above the bottom
    BODY_TOP = 97.1
    BODY_BOTTOM = 72.0
    LEFT = 54.0
    # Colours of the original
    BODY_COLOR = '#0F243E'
    BLACK = '#000000'
    GREY_HEADING = '#434343'
    TERMS_RED = '#FF0000'
    CLOSING_BLUE = '#3D85C6'
    SIGNATORY_BLUE = '#0B5394'
    COVER_TITLE = '#00B050'
    COVER_LABEL = '#05044A'
    COVER_CLIENT = '#1AB728'
    COVER_BLUE = '#0753F6'

    def __init__(self, gen):
        self.gen = gen
        setup_design_fonts()
        self.assets = {name: self._asset(name) for name in ("header.jpg", "watermark.png", "cover-logo.jpg")}
        self.tail = None  # distance from the last baseline to the bottom of the last flowable; None: top of a page
        # Line breaking close to Word's: Word kerns Poppins, so its lines are about 0.6% narrower than ReportLab's
        # (median over the original's lines). Ragged text may therefore run 0.6% past the right edge (a negative
        # right indent); justified clauses keep the exact edge and may shrink their spaces instead. Lines also
        # break after an embedded hyphen ("non-" / "refundable"), as in Word.
        ragged_tolerance = -(A4[0] - 2 * self.LEFT) * 0.006
        base = ParagraphStyle('LBBase', fontName='Poppins', fontSize=12, leading=18, textColor=colors.HexColor(self.BLACK),
                              spaceBefore=0, spaceAfter=0, rightIndent=ragged_tolerance, embeddedHyphenation=1)
        self.body = ParagraphStyle('LBBody', parent=base, textColor=colors.HexColor(self.BODY_COLOR))
        self.item = ParagraphStyle('LBItem', parent=base)
        self.title = ParagraphStyle('LBTitle', parent=base, fontName='Poppins-Bold', fontSize=15.96, leading=22,
                                    keepWithNext=True)
        self.subheading = ParagraphStyle('LBSubheading', parent=base, fontName='Poppins', fontSize=14.04, leading=18,
                                         textColor=colors.HexColor(self.GREY_HEADING), leftIndent=18, keepWithNext=True)
        self.cost = ParagraphStyle('LBCost', parent=base, fontName='Poppins-Bold', fontSize=14.04, leading=18, leftIndent=18)
        self.terms_heading = ParagraphStyle('LBTermsHeading', parent=base, fontName='Carlito-Bold', fontSize=17.04,
                                            leading=21, textColor=colors.HexColor(self.TERMS_RED), keepWithNext=True)
        self.clause = ParagraphStyle('LBClause', parent=base, fontSize=11.04, leading=16.5, alignment=4, leftIndent=36,
                                     rightIndent=0, spaceShrinkage=0.3, bulletIndent=18, bulletFontName='Poppins',
                                     bulletFontSize=11.04)
        self.closing_heading = ParagraphStyle('LBClosingHeading', parent=base, fontName='Poppins-Light',
                                              textColor=colors.HexColor(self.CLOSING_BLUE), keepWithNext=True)
        self.signatory = ParagraphStyle('LBSignatory', parent=base, fontName='Poppins-Light',
                                        textColor=colors.HexColor(self.SIGNATORY_BLUE))
        self.inline_text = StructuredText(gen, base)  # inline markup only (bold in Poppins-Bold, glyph fallbacks)

    def _asset(self, name):
        path = find_asset(self.gen.media_root, f"{self.ASSET_DIR}/{name}")
        if not path:
            raise BlockRenderError("document_design", f"The design asset {self.ASSET_DIR}/{name} is missing.")
        return path

    # ------------------------------------------------------------------ line grid

    def space_before(self, distance, font_size):
        return 0 if self.tail is None else max(0.0, distance - self.tail - font_size)

    def place(self, story, markup, style, distance, bullet=None, bullet_font=None, bullet_size=None, **overrides):
        """A paragraph whose first baseline is `distance` below the previous baseline (at a page top: its top).

        A bullet (list glyph or number) hangs at bulletIndent; it is given as a <bullet> fragment with its own font
        and a near-zero bulletFontSize, because ReportLab otherwise pushes the text right when the bullet plus
        0.6 x bulletFontSize is wider than the indent (the original's text is at a fixed tab: 72 / 90 pt).
        """
        placed = ParagraphStyle(f'{style.name}Placed', parent=style, spaceBefore=self.space_before(distance, style.fontSize),
                                **overrides)
        markup = re.sub(r"^(\s|<br/>)+|(\s|<br/>)+$", "", markup)
        if bullet:
            placed.bulletFontSize = 0.01
            font = bullet_font or style.fontName
            size = bullet_size or style.fontSize
            markup = f'<bullet><font name="{font}" size="{size}">{plain_text(bullet)}</font></bullet>{markup}'
        story.append(safe_paragraph(markup, placed))
        self.tail = placed.leading - placed.fontSize

    def blank_line(self, story):
        """An empty paragraph of the original (a 12 pt line of 18 pt)."""
        space = 0 if self.tail is None else max(0.0, 18 - self.tail - 12)
        story.append(Spacer(1, space + 18))
        self.tail = 6.0

    def inline(self, nodes):
        return self.inline_text.inline(nodes)

    def inline_text_markup(self, text):
        """Inline rich text (deliverables, descriptions): b/i/u/br only, bold in Poppins-Bold."""
        return self.inline(_structured_tree(text)) if structured_markup_problem(text, "body") is None \
            else glyph_fallbacks(escape_inline(text))

    # ------------------------------------------------------------------ pages

    def draw_watermark(self, canv):
        width, height = canv._pagesize
        canv.drawImage(ImageReader(self.assets["watermark.png"]), 177.8, height - 310.2 - 244.6, width=240.1,
                       height=244.6, mask='auto')

    def draw_first_page(self, canv, doc):
        self.draw_watermark(canv)

    def draw_later_page(self, canv, doc):
        self.draw_watermark(canv)
        width, height = canv._pagesize
        canv.drawImage(ImageReader(self.assets["header.jpg"]), -0.8, height + 0.6 - 84.7, width=600.4, height=84.7)

    def build(self, filename, story):
        width, height = A4
        doc = _BaseDocTemplate(filename, pagesize=A4, leftMargin=self.LEFT, rightMargin=self.LEFT,
                               topMargin=self.BODY_TOP, bottomMargin=self.BODY_BOTTOM)
        padding = dict(leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        body_width = width - 2 * self.LEFT
        first = Frame(self.LEFT, self.BODY_BOTTOM, body_width, height - self.BODY_BOTTOM - 54, id='lb_first', **padding)
        later = Frame(self.LEFT, self.BODY_BOTTOM, body_width, height - self.BODY_TOP - self.BODY_BOTTOM, id='lb_later',
                      **padding)
        doc.addPageTemplates([
            _PageTemplate(id='First', frames=[first], onPage=self.draw_first_page, pagesize=A4, autoNextPageTemplate='Later'),
            _PageTemplate(id='Later', frames=[later], onPage=self.draw_later_page, pagesize=A4),
        ])
        doc.build(story, canvasmaker=NumberedCanvas)

    # ------------------------------------------------------------------ cover

    def cover(self):
        return [AbsoluteDrawing(self.paint_cover)]

    def paint_cover(self, canv):
        conf = self.gen.builder_config.get('cover_page') or {}
        design = conf.get('design') or {}
        width, height = canv._pagesize
        body_width = width - 2 * self.LEFT
        canv.drawImage(ImageReader(self.assets["cover-logo.jpg"]), 176.3, height - 95.3 - 117.0, width=243.0, height=117.0)

        def put(markup, style, baseline):
            """Draws a paragraph with its first baseline `baseline` below the top; returns its last baseline."""
            para = safe_paragraph(markup, style)
            _, h = para.wrap(body_width, height)
            para.drawOn(canv, self.LEFT, height - (baseline - style.fontSize) - h)
            lines = max(1, int(round(h / style.leading)))
            return baseline + (lines - 1) * style.leading

        def semibold(text):
            # Cover lines are all SemiBold: <b> only marks the label part (sized separately below)
            return glyph_fallbacks(escape_inline(text)).replace("<b>", "").replace("</b>", "")

        base = ParagraphStyle('LBCover', fontName='Poppins-SemiBold', fontSize=12, leading=18, spaceBefore=0, spaceAfter=0)
        title_lines = [plain_text(line.strip()) for line in (design.get("title") or "").splitlines() if line.strip()]
        title = "<br/>".join(title_lines)
        if title and design.get("title_underline") is not False:
            title = f"<u>{title}</u>"
        title_style = ParagraphStyle('LBCoverTitle', parent=base, fontSize=26.04, leading=34, alignment=1,
                                     textColor=colors.HexColor(self.COVER_TITLE))
        y = put(title, title_style, 280.2) if title else 280.2

        underline = design.get("label_underline") is not False
        label_style = ParagraphStyle('LBCoverLabel', parent=base, fontName='Carlito', fontSize=15.96, leading=20,
                                     textColor=colors.HexColor(self.COVER_LABEL))
        label = lambda text: f"<u>{text}</u>" if underline else text

        y = put(label("Prepared For:"), label_style, y + 66.6)
        client_style = ParagraphStyle('LBCoverClient', parent=base, fontSize=24, leading=32,
                                      textColor=colors.HexColor(self.COVER_CLIENT))
        for i, line in enumerate(design.get("prepared_for") or []):
            y = put(semibold(line.get("text") or ""), client_style, y + (31.9 if i == 0 else 32))

        y = put(label("Prepared By:"), label_style, y + 79.2)
        blue = colors.HexColor(self.COVER_BLUE)
        big = ParagraphStyle('LBCoverBig', parent=base, fontSize=18, leading=27, textColor=blue)
        labelled = ParagraphStyle('LBCoverLabelled', parent=base, fontSize=15.96, leading=24, textColor=blue)
        small = ParagraphStyle('LBCoverSmall', parent=base, fontSize=14.04, leading=24, textColor=blue)
        previous = None
        for i, line in enumerate(design.get("prepared_by") or []):
            text = (line.get("text") or "").strip()
            match = re.match(r"^<b>(.*?)</b>(.*)$", text, re.S)
            if match and not match.group(2).strip():
                kind, markup, style = "big", semibold(match.group(1)), big
            elif match:
                kind, style = "labelled", labelled
                markup = f'{semibold(match.group(1))}<font size="14.04">{semibold(match.group(2))}</font>'
            else:
                kind, markup, style = "small", semibold(text), small
            distance = 24.9 if i == 0 else 27 if kind == previous == "big" else 24.8 if previous == "big" else 24.0
            y = put(markup, style, y + distance)
            previous = kind

        doc_date = conf.get('proposalDate', '')
        doc_date = doc_date.strip() if isinstance(doc_date, str) else ''
        if not doc_date:
            import datetime
            doc_date = datetime.date.today().strftime("%d-%m-%Y")
        place = conf.get('place', '')
        place = (place.strip() if isinstance(place, str) else '') or "Kochi"
        meta = ParagraphStyle('LBCoverMeta', parent=base, fontName='Poppins', fontSize=12, leading=18,
                              textColor=colors.HexColor(self.COVER_LABEL))

        def meta_line(name, value):
            return (f'{name}<font name="Carlito">:&nbsp;&nbsp;</font>'
                    f'<font name="Carlito" color="{self.COVER_BLUE}">{plain_text(value)}</font>')

        y = put(meta_line("DATE", doc_date), meta, y + 52.4)
        put(meta_line("PLACE", place), meta, y + 18)

    # ------------------------------------------------------------------ blocks

    def renderer(self, block_type):
        return {"RICH_TEXT": self.rich_text, "TEXT": self.text, "PACKAGE": self.package,
                "TERMS_LIST": self.terms}.get(block_type)

    def other_content(self):
        """Before a block or section this design has no renderer for (drawn in the classic look)."""
        self.tail = 0.0

    def block_title(self, story, block, distance):
        title = (block.get("title") or "").strip()
        if block.get("hide_title") is True or not title:
            return False
        match = NUMBERED_TITLE_RE.match(title)
        if match:
            self.place(story, plain_text(match.group(2)), self.title, distance, bullet=match.group(1),
                       leftIndent=18, bulletIndent=0, bullet_font='Poppins-Bold')
        else:
            self.place(story, plain_text(title), self.title, distance)
        return True

    def list_items(self, story, name, items, depth, first_distance):
        """List items: the bullet at 72 pt (18 pt deeper per level), the text 18 pt further, a line of 18 pt."""
        number = 0
        for item_name, children in items:
            if item_name != "li":
                continue
            number += 1
            if name == "ol":
                bullet, font, size = _ordinal(number, depth), 'Poppins', 12
            else:
                bullet, font, size = ("•", 'Symbol', 9.96) if depth == 1 else (LIST_BULLETS[min(depth, 3) - 1], 'Poppins', 12)
            inline_nodes = [c for c in children if c[0] not in STRUCTURED_LIST_TAGS]
            self.place(story, self.inline(inline_nodes), self.item, first_distance if number == 1 else 18, bullet=bullet,
                       leftIndent=18 * (depth + 1), bulletIndent=18 * depth, bullet_font=font, bullet_size=size)
            for sub_name, sub_children in children:
                if sub_name in STRUCTURED_LIST_TAGS:
                    self.list_items(story, sub_name, sub_children, depth + 1, 18)

    def structured_flow(self, story, text, first_distance):
        """Structured rich text on the line grid: paragraphs (an empty paragraph is a blank line), lists, headings."""
        distance = first_distance
        run = []

        def has_text(markup):
            return bool(re.sub(r"<br/>|\s", "", markup))

        def flush():
            nonlocal distance
            markup = self.inline(run)
            run.clear()
            if has_text(markup):
                self.place(story, markup, self.body, distance)
                distance = 18

        for name, children in _structured_tree(text):
            if name in ("text", "br") or name in STRUCTURED_INLINE_TAGS:
                run.append((name, children))
                continue
            flush()
            if name in ("p", "div"):
                markup = self.inline(children)
                if has_text(markup):
                    self.place(story, markup, self.body, distance)
                else:
                    self.blank_line(story)
                distance = 18
            elif name in ("h1", "h2"):
                self.place(story, self.inline(children), self.title, 37.2)
                distance = 33.5
            elif name in HEADING_NAMES:
                self.place(story, self.inline(children), self.subheading, 39.7, leftIndent=0)
                distance = 32.8
            elif name in STRUCTURED_LIST_TAGS:
                self.list_items(story, name, children, 1, distance)
                distance = 18
        flush()

    def rich_text(self, gen, block, blocks, starts_page):
        if starts_page:
            self.tail = None
        story = []
        titled = self.block_title(story, block, 43.2)
        data = block["data"]
        if data.get("format") == STRUCTURED_TEXT_FORMAT:
            self.structured_flow(story, data["html"], 33.5 if titled else 18)
        else:
            # The classic rich-text format: one paragraph per <p>/<li>/line, on the same grid
            distance = 33.5 if titled else 18
            for markup in classic_markups(data["html"]):
                self.place(story, markup, self.body, distance)
                distance = 18
        return story

    def text(self, gen, block, blocks, starts_page):
        if starts_page:
            self.tail = None
        story = []
        distance = 33.5 if self.block_title(story, block, 43.2) else 18
        for para in re.split(r"\n\s*\n", block["data"]["text"].replace("\r\n", "\n")):
            if para.strip():
                self.place(story, plain_lines(para.strip()), self.body, distance)
                distance = 18
        return story

    def package(self, gen, block, blocks, starts_page):
        """Title ("1. Logo Design Package", the number hanging), description, "Deliverables", the deliverables as
        bullets, then "Cost: ₹5000,    4–7 working days" in bold (Cost one size larger)."""
        if starts_page:
            self.tail = None
        data = block["data"]
        story = []
        # A package at the top of a page is slightly tighter under its title, as in the original (37.8 / 32.6 pt
        # instead of 39.7 / 32.8 pt)
        page_top = self.tail is None
        titled = self.block_title(story, block, 37.2)
        distance = 33.5 if titled else 18
        if (data.get("description") or "").strip():
            self.place(story, self.inline_text_markup(data["description"]), self.body, distance, leftIndent=18)
            distance = 37.8
        heading = (data.get("deliverables_heading") or "").strip()
        if heading:
            under_title = (37.8 if page_top else 39.7) if distance == 33.5 else distance
            self.place(story, plain_text(heading), self.subheading, under_title)
            distance = 32.6 if page_top else 32.8
        items = [item for item in data["deliverables"] if item.strip()]
        for item in items:
            self.place(story, self.inline_text_markup(item), self.item, distance, bullet="•", leftIndent=36,
                       bulletIndent=18, bullet_font='Symbol', bullet_size=9.96)
            distance = 18
        price = (data.get("price") or "").strip()
        days = (data.get("working_days") or "").strip()
        if price or days:
            self.cost_line(story, price, days, 34.3 if items else distance)
        return story

    def cost_line(self, story, price, days, distance):
        """"Cost: ₹5000,    4–7 working days": "Cost" in 14.04 pt, the rest in 12 pt, all Poppins Bold, with the
        original's spacing (measured: 4.6 pt more after "Cost: ", 2.4 pt between ₹ and the amount, the working
        days 15 pt after the comma). Text that does not fit on one line (or needs a fallback glyph) wraps as a
        paragraph instead."""
        runs = [("Cost", 14.04, 0.0), (": ", 12, 0.0)]
        if price:
            if re.match(r"^₹\d", price):
                runs += [("₹", 12, 4.6), (price[1:], 12, 2.4)]
            else:
                runs.append((price, 12, 4.6))
        if price and days:
            runs.append((",", 12, 0.0))
            runs.append((days, 12, 15.0 - pdfmetrics.stringWidth(",", 'Poppins-Bold', 12)))
        elif days:
            runs.append((days, 12, 4.6))
        width = sum(pdfmetrics.stringWidth(text, 'Poppins-Bold', size) + gap for text, size, gap in runs)
        available = A4[0] - 2 * self.LEFT - 18
        if width > available or re.search(f"[{SYMBOL_FONT_CHARS}\u2011]", price + days):
            rest = f"{glyph_fallbacks(plain_text(price))}, {glyph_fallbacks(plain_text(days))}" if price and days \
                else glyph_fallbacks(plain_text(price or days))
            self.place(story, f'Cost<font size="12">: {rest}</font>', self.cost, distance)
            return
        story.append(TextRunsLine(runs, 'Poppins-Bold', colors.HexColor(self.BLACK), indent=18, leading=18,
                                  ascent=14.04, space_before=self.space_before(distance, 14.04)))
        self.tail = 18 - 14.04

    def terms(self, gen, block, blocks, starts_page):
        """"TERMS AND CONDITIONS:" (Calibri bold, red, underlined), the clauses justified with the number hanging at
        72 pt, then the closing (heading and signatory in Poppins Light, blue)."""
        if starts_page:
            self.tail = None
        data = block["data"]
        story = []
        title = (block.get("title") or "").strip()
        distance = 27.2
        if block.get("hide_title") is not True and title:
            self.place(story, f"<u>{plain_text(title)}</u>", self.terms_heading, 49.2)
        else:
            distance = 18
        numbered = data["numbered"] is True
        structured = data.get("format") == STRUCTURED_TEXT_FORMAT
        for index, clause in enumerate(data["clauses"], start=1):
            number = f"{index}." if numbered else None
            body = render_tokens(clause["body"], gen, blocks, markup=True)
            clause_title = (clause.get("title") or "").strip()
            paragraphs = []
            if clause_title:
                paragraphs.append(f'<font name="Poppins-Bold">{render_tokens(plain_text(clause_title), gen, blocks, markup=False)}</font>')
            if structured:
                for name, children in _structured_tree(body):
                    if name in STRUCTURED_LIST_TAGS:
                        paragraphs.extend(self.inline([c for c in li if c[0] not in STRUCTURED_LIST_TAGS])
                                          for li_name, li in children if li_name == "li")
                    else:
                        markup = self.inline(children if name not in ("text", "br") and name not in STRUCTURED_INLINE_TAGS
                                             else [(name, children)])
                        if re.sub(r"<br/>|\s", "", markup):
                            paragraphs.append(markup)
            else:
                paragraphs.extend(classic_markups(body))
            for i, markup in enumerate(paragraphs or [""]):
                # The number is always the regular face (also before a bold clause), as in the original
                self.place(story, markup, self.clause, distance, bullet=number if i == 0 else None, bullet_font='Poppins')
                distance = 16.5

        closing = data.get("closing")
        if closing:
            distance = 83.6
            heading = (closing.get("heading") or "").strip()
            if heading:
                # Poppins Light in Word's synthetic bold, light blue
                heading_text = html.unescape(render_tokens(plain_text(heading), gen, blocks, markup=False))
                self.run_line(story, [(heading_text, True)], self.CLOSING_BLUE, distance, keep_with_next=True)
                distance = 18
            signatory = render_tokens(closing.get("signatory_html") or "", gen, blocks, markup=True)
            lines = []
            if structured:
                for name, children in _structured_tree(signatory):
                    lines.extend(inline_run_lines(children if name in ("p", "div") else [(name, children)]))
            else:
                for markup in classic_markups(signatory):
                    lines.extend(inline_run_lines(_structured_tree(markup)))
            cover = gen.builder_config.get('cover_page') or {}
            if closing.get("show_place") is True:
                place = cover.get('place', '')
                lines.append([((place.strip() if isinstance(place, str) else '') or "Kochi", False)])
            if closing.get("show_date") is True:
                doc_date = cover.get('proposalDate', '')
                doc_date = doc_date.strip() if isinstance(doc_date, str) else ''
                if not doc_date:
                    import datetime
                    doc_date = datetime.date.today().strftime("%d-%m-%Y")
                lines.append([(doc_date, False)])
            for runs in lines:
                runs = [(text, bold) for text, bold in runs if text]
                if not "".join(text for text, _ in runs).strip():
                    continue
                # Signatory lines: Poppins Light, dark blue; <b> is Word's synthetic bold of Poppins Light
                self.run_line(story, runs, self.SIGNATORY_BLUE, distance)
                distance = 18
        return story

    def run_line(self, story, runs, color, distance, keep_with_next=False):
        """One closing line in Poppins Light 12 pt (runs of (text, synthetic bold)); a line too wide for the page,
        or needing a fallback glyph, is drawn as a paragraph (bold then in Poppins Bold)."""
        runs = [(runs[0][0].lstrip(), runs[0][1])] + runs[1:]
        runs[-1] = (runs[-1][0].rstrip(), runs[-1][1])
        text = "".join(t for t, _ in runs)
        width = pdfmetrics.stringWidth(text, 'Poppins-Light', 12)
        if width > A4[0] - 2 * self.LEFT or re.search(f"[{SYMBOL_FONT_CHARS}\u2011]", text):
            markup = "".join(f'<font name="Poppins-Bold">{glyph_fallbacks(plain_text(t))}</font>' if bold
                             else glyph_fallbacks(plain_text(t)) for t, bold in runs)
            self.place(story, markup, self.signatory, distance, textColor=colors.HexColor(color),
                       keepWithNext=keep_with_next)
            return
        line = TextRunsLine([(t, 12, 0.0, bold) for t, bold in runs], 'Poppins-Light', colors.HexColor(color), indent=0,
                            leading=18, ascent=12, space_before=self.space_before(distance, 12))
        line.keepWithNext = keep_with_next
        story.append(line)
        self.tail = 6.0


DOCUMENT_DESIGN_CLASSES = {"logo_branding": LogoBrandingDesign}


def main():
    if len(sys.argv) < 3:
        print("Usage: python generate_proposal_pdf.py <json_input_file> <output_pdf_file>", file=sys.stderr)
        sys.exit(1)
        
    input_file = sys.argv[1]
    output_file = sys.argv[2]
    
    with open(input_file, 'r', encoding='utf-8') as f:
        data = json.load(f)
        
    proposal_data = data.get('proposal', {})
    builder_config = data.get('builder_config', {})
    media_root = data.get('media_root', '')
    
    proposal_mock = ProposalMock(proposal_data)
    generator = ProposalPDFGenerator(proposal_mock, builder_config, media_root=media_root)

    try:
        pdf_temp_path = generator.generate_pdf()
    except BlockRenderError as e:
        # Invalid or unsupported typed block content: a controlled, recognisable error (no PDF is written)
        print(f"{BLOCK_ERROR_MARKER}: {e}", file=sys.stderr)
        sys.exit(2)
    shutil.copyfile(pdf_temp_path, output_file)
    try:
        os.remove(pdf_temp_path)
    except Exception:
        pass
    print("SUCCESS")

if __name__ == '__main__':
    main()
