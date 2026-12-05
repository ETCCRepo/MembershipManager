"""Makes copies of one-page ETCC renewal/waiver scans with the payment section blacked out.

    python App/sync/waivers_redact.py <pdf> [<pdf> ...] --out <folder> [--sheet <png>]

Each page is rendered to a picture, painted over and saved as a new picture-only PDF, so nothing of the covered
area (or any hidden text) survives in the copy. The covered band is fixed to the 2027 renewal form: LOOK AT EVERY
COPY (--sheet makes an overview) before uploading it anywhere. Needs PyMuPDF.
"""
import argparse
import io
import os

import fitz
from PIL import Image, ImageDraw

TOP, BOTTOM = 0.705, 0.852  # payment heading through the card fields, as fractions of page height
DPI = 200


def redact(src, dest):
    with fitz.open(src) as doc:
        if doc.page_count != 1:
            raise ValueError(f"{src}: expected one page, found {doc.page_count}")
        pix = doc[0].get_pixmap(dpi=DPI, colorspace=fitz.csRGB)
        size = doc[0].rect
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    ImageDraw.Draw(img).rectangle([0, int(img.height * TOP), img.width, int(img.height * BOTTOM)], fill="black")
    jpg = io.BytesIO()
    img.save(jpg, "JPEG", quality=80)
    with fitz.open() as out:
        out.new_page(width=size.width, height=size.height).insert_image(size, stream=jpg.getvalue())
        out.save(dest, deflate=True)
    return img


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
        pages.append(redact(src, dest))
        print("redacted copy:", dest)
    if args.sheet:
        w, h, cols = 425, 550, 5
        sheet = Image.new("RGB", (w * cols, h * ((len(pages) + cols - 1) // cols)), "red")
        for i, page in enumerate(pages):
            sheet.paste(page.resize((w - 6, h - 6)), (w * (i % cols), h * (i // cols)))
        sheet.save(args.sheet)


if __name__ == "__main__":
    main()
