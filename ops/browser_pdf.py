"""Prepare a browser batch without sending anything to a printer."""
import json
import subprocess
import shutil
import sys
from pathlib import Path
from pypdf import PdfReader, PdfWriter
from label_pdf import prepare_label
from print_order import grouped_print_order,group_key


def codes(pdf, prefix):
    subprocess.run(['pdftoppm', '-r', '203', '-singlefile', '-png', str(pdf), str(prefix)], check=True, capture_output=True, timeout=40)
    if not shutil.which('zbarimg'):
        from PIL import Image
        import zxingcpp
        values={value.bytes for value in zxingcpp.read_barcodes(Image.open(str(prefix)+'.png'))}
        if not values:raise ValueError('Не удалось проверить штрихкоды')
        return values
    result = subprocess.run(['zbarimg', '--quiet', '--raw', str(prefix)+'.png'], capture_output=True, timeout=30)
    values = set(result.stdout.splitlines())
    if result.returncode or not values:
        raise ValueError('Не удалось проверить штрихкоды')
    return values


def main(folder):
    folder = Path(folder)
    items = json.loads((folder/'items.json').read_text(encoding='utf-8'))
    writer = PdfWriter()
    results=[];errors=[];valid=[]
    for index,item in enumerate(items):
        try:group_key(item);valid.append({**item,'id':item.get('id',index),'_index':index})
        except Exception:errors.append({'id':item.get('id',index),'message':'В заявке нет корректного артикула.'})
    for item in grouped_print_order(valid):
        index=item['_index']
        source, target = folder/f'{index}.pdf', folder/f'{index}-ready.pdf'
        try:
            prepare_label(source, target, item['composition'], item['deliveryService'], item.get('packageWeight'))
            if codes(source, folder/f'{index}-source') != codes(target, folder/f'{index}-output'):
                raise ValueError('Штрихкоды изменились')
            writer.add_page(PdfReader(target).pages[0]);results.append(item.get('id',index))
        except Exception:
            errors.append({'id':item.get('id',index),'message':'Не удалось подготовить этикетку или проверить штрихкоды.'})
    (folder/'result.json').write_text(json.dumps({'ids':results,'errors':errors}),encoding='utf-8')
    if not results:raise ValueError('Нет готовых этикеток')
    with (folder/'batch.pdf').open('wb') as output:
        writer.write(output)


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except Exception:
        sys.exit(1)  # No private PDF content or order fields in logs.
