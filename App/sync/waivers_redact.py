"""Makes copies of one-page ETCC renewal/waiver scans with ONLY the credit card fields blacked out.

    python App/sync/waivers_redact.py <pdf> [<pdf> ...] --out <folder> [--sheet <png>]

Everything else on the form (names, addresses, waiver text, signatures, dates, payment method) must stay readable for
legal reasons. The "Credit Card Information" box is found on each page by matching a picture of the empty box
(waiver-card-template.png), so it does not matter how the form was scanned or scaled. A page where the box cannot be
found for certain (or that cannot be read) gets an UNCHANGED copy of the original: the owner's rule is that every form is
attached to the member as it was received. Where a box IS found, only the card fields are blacked out. Each copy is a picture-only PDF, so nothing of the covered area (or hidden text) survives in it.
Needs PyMuPDF, Pillow and OpenCV (opencv-python-headless).
"""
import argparse
import io
import os
import shutil

import cv2
import fitz
import numpy as np
from PIL import Image, ImageDraw

TEMPLATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "waiver-card-template.png")
WIDTH = 1700       # every page is rendered this wide; the template was cut from such a render
MIN_SCORE = 0.55   # below this the box was not found for certain
# What is covered, as fractions of the template (left, top, right, bottom): the fields below the red heading, and the
# blank strip to the right of that heading. Both run past the right edge, because people write long numbers over it.
COVER = ((0.0, 0.24, 1.08, 1.0), (0.37, 0.0, 1.08, 0.24))


def render(src):
    with fitz.open(src) as doc:
        if doc.page_count != 1:
            raise ValueError(f"expected one page, found {doc.page_count}")
        page = doc[0]
        zoom = WIDTH / page.rect.width
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), colorspace=fitz.csRGB)
        return Image.frombytes("RGB", (pix.width, pix.height), pix.samples), page.rect


def find_card_fields(img):
    """-> (score, [(left, top, right, bottom), ...]) to cover on the page picture."""
    gray = np.asarray(img.convert("L"))
    offset = gray.shape[0] // 2  # the box is in the lower half of the form
    lower = gray[offset:]
    tpl = np.asarray(Image.open(TEMPLATE).convert("L"))
    best = (0.0, None)

    def attempt(scale):
        nonlocal best
        t = cv2.resize(tpl, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        h, w = t.shape
        if h > lower.shape[0] or w > lower.shape[1]:
            return
        _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(lower, t, cv2.TM_CCOEFF_NORMED))
        if score > best[0]:
            best = (score, (scale, x, y + offset, w, h))

    for step in range(70, 121):
        attempt(step / 100)
    if best[1]:
        around = best[1][0]
        for step in range(-9, 10):
            attempt(around + step / 1000)
    if not best[1]:
        return 0.0, []
    _, x, y, w, h = best[1]
    pad = max(4, h // 20)  # for a slightly tilted scan or writing that runs over the box edge
    return best[0], [(max(0, x + int(w * left) - pad), y + int(h * top),
                      min(img.width, x + int(w * right)), min(img.height, y + int(h * bottom) + (pad if bottom == 1.0 else 0)))
                     for left, top, right, bottom in COVER]


def redact(src, dest):
    if os.path.exists(dest):
        os.remove(dest)
    img, size = render(src)
    score, boxes = find_card_fields(img)
    if score < MIN_SCORE:
        raise ValueError(f"the credit card box was not found for certain (match {score:.2f})")
    draw = ImageDraw.Draw(img)
    for box in boxes:
        draw.rectangle(box, fill="black")
    jpg = io.BytesIO()
    img.save(jpg, "JPEG", quality=80)
    with fitz.open() as out:
        out.new_page(width=size.width, height=size.height).insert_image(size, stream=jpg.getvalue())
        out.save(dest, deflate=True)
    return img, score


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("pdfs", nargs="+")
    ap.add_argument("--out", required=True)
    ap.add_argument("--sheet")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    pages = []
    for src in args.pdfs:
        dest = os.path.join(args.out, os.path.basename(src))
        if os.path.abspath(dest) == os.path.abspath(src):
            raise SystemExit("The output folder must differ from the source folder.")
        try:
            img, score = redact(src, dest)
        except Exception as e:  # one unreadable form must not stop the others
            # Owner's rule (2026-12-08): a form is ALWAYS saved to the member's profile in whatever state it was given to
            # the club (unsigned, a form version with no credit card box, ...). When the card box cannot be found, the
            # original is copied unchanged instead of being held back.
            if os.path.exists(dest):
                os.remove(dest)
            shutil.copy2(src, dest)
            print(f"NOT redacted, attached AS RECEIVED: {os.path.basename(src)}: {e}")
            continue
        pages.append(img)
        print(f"redacted copy (match {score:.2f}): {dest}")
    if args.sheet and pages:
        w, h, cols = 425, 550, 5
        sheet = Image.new("RGB", (w * cols, h * ((len(pages) + cols - 1) // cols)), "red")
        for i, page in enumerate(pages):
            sheet.paste(page.resize((w - 6, h - 6)), (w * (i % cols), h * (i // cols)))
        sheet.save(args.sheet)


if __name__ == "__main__":
    main()
