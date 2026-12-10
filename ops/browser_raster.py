"""Render the checked PDF at label resolution for the browser's native print engine."""
import json
import subprocess
import sys
from pathlib import Path
from pypdf import PdfReader

def main(folder):
    folder=Path(folder);reader=PdfReader(folder/'labels.pdf');pages=[]
    for index,page in enumerate(reader.pages):
        if page.get('/Rotate',0):raise ValueError('Unexpected page rotation')
        width,height=float(page.mediabox.width)*25.4/72,float(page.mediabox.height)*25.4/72
        if not 20<=width<=500 or not 20<=height<=1000:raise ValueError('Invalid page size')
        subprocess.run(['pdftoppm','-r','203','-f',str(index+1),'-l',str(index+1),'-singlefile','-png',str(folder/'labels.pdf'),str(folder/f'page-{index}')],check=True,capture_output=True,timeout=40)
        (folder/f'page-{index}.png').chmod(0o600)
        pages.append({'widthMm':width,'heightMm':height})
    (folder/'pages.json').write_text(json.dumps({'pages':pages}),encoding='utf-8')
    (folder/'pages.json').chmod(0o600)
if __name__=='__main__':
    try:main(sys.argv[1])
    except Exception:sys.exit(1)
