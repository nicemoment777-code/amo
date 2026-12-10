import json
import tempfile
import unittest
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.graphics.barcode import code128
from PIL import Image
import zxingcpp
from browser_raster import main

class BrowserRasterTests(unittest.TestCase):
    def test_exact_page_geometry_and_barcode_survive_html_print_images(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory)
            c=canvas.Canvas(str(folder/'labels.pdf'))
            for width,height in ((75,115),(100,170)):
                c.setPageSize((width*72/25.4,height*72/25.4))
                code128.Code128('123456789012',barHeight=40,barWidth=1).drawOn(c,20,60)
                c.showPage()
            c.save();main(folder)
            result=json.loads((folder/'pages.json').read_text())
            for index,(width,height) in enumerate(((75,115),(100,170))):
                self.assertAlmostEqual(result['pages'][index]['widthMm'],width,places=4)
                self.assertAlmostEqual(result['pages'][index]['heightMm'],height,places=4)
                image=Image.open(folder/f'page-{index}.png')
                self.assertLess(abs(image.width-width*203/25.4),1)
                self.assertLess(abs(image.height-height*203/25.4),1)
                self.assertEqual({value.text for value in zxingcpp.read_barcodes(image)},{'123456789012'})
