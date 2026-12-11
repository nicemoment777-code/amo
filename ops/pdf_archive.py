"""Постоянный архив исходных PDF, независимый от очереди печати."""
import ctypes
import hashlib
import io
import json
import os
import re
from pathlib import Path
import tempfile
from urllib.error import HTTPError, URLError


FOLDERS={'cdek':'СДЭК','yandex':'Яндекс'}


def archive_directory():
    # Системный путь учитывает перенос рабочего стола, в том числе в OneDrive.
    desktop=ctypes.create_unicode_buffer(32768)
    result=ctypes.windll.shell32.SHGetFolderPathW(None,0x10,None,0,desktop)
    if result or not desktop.value:
        raise OSError('Не удалось определить папку рабочего стола')
    return Path(desktop.value)/'Этикетки доставка'


def validate_pdf(content):
    from pypdf import PdfReader
    if len(content)>10_000_000 or not content.startswith(b'%PDF-'):
        raise ValueError('Получен некорректный PDF')
    reader=PdfReader(io.BytesIO(content))
    if reader.is_encrypted or not len(reader.pages): raise ValueError('PDF не читается')


def _revision(item):
    value=item.get('labelRevision')
    if value is None: return None
    if not isinstance(value,str) or not re.fullmatch(r'[a-f0-9]{64}',value):
        raise ValueError('Некорректная версия этикетки')
    return value


def _atomic_write(target,content):
    temp=None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent,prefix='.',suffix='.tmp',delete=False) as output:
            temp=Path(output.name); output.write(content); output.flush(); os.fsync(output.fileno())
        os.replace(temp,target)
    finally:
        if temp is not None: temp.unlink(missing_ok=True)


def _source_index(folder,key):
    try:
        content=(folder/(key+'-sources.json')).read_bytes()
        if len(content)>1_000_000: return {}
        data=json.loads(content)
        return data.get('revisions',{}) if isinstance(data,dict) and isinstance(data.get('revisions'),dict) else {}
    except (OSError,ValueError,TypeError):
        return {}


def cached_pdf(root,item):
    """Версия ссылки должна соответствовать содержимому; старые файлы не удаляются."""
    service=item.get('deliveryService'); key=str(item['id']); revision=_revision(item)
    if service not in FOLDERS: raise ValueError('Не определена служба доставки')
    if not key.isascii() or not key.isdigit(): raise ValueError('Некорректный ID заявки')
    folder=Path(root)/FOLDERS[service]
    expected_hash=None
    if revision is not None:
        expected_hash=_source_index(folder,key).get(revision)
        if not isinstance(expected_hash,str) or not re.fullmatch(r'[a-f0-9]{64}',expected_hash): return None
        candidates=[folder/(key+'-'+expected_hash[:16]+'.pdf')]
    else:
        # Compatibility with older servers which did not expose a source revision.
        candidates=sorted(folder.glob(key+'-*.pdf'),key=lambda path:path.stat().st_mtime_ns,reverse=True)
    for path in candidates:
        try:
            if path.stat().st_size>10_000_000: continue
            content=path.read_bytes(); digest=hashlib.sha256(content).hexdigest()
            if path.name!=key+'-'+digest[:16]+'.pdf' or expected_hash is not None and digest!=expected_hash: continue
            validate_pdf(content)
            return content
        except Exception:
            continue
    return None


def load_pdf(root,item,download):
    """Сначала проверенный исходник нужной доставки; иначе загрузка и архивирование."""
    service=item.get('deliveryService'); key=str(item['id'])
    if service not in FOLDERS: raise ValueError('Не определена служба доставки')
    if not key.isascii() or not key.isdigit(): raise ValueError('Некорректный ID заявки')
    content=cached_pdf(root,item)
    if content is not None: return content
    content=download('label/'+key)
    save_pdf(root,item,content)
    return content


def save_pdf(root,item,content):
    service=item.get('deliveryService')
    if service not in FOLDERS: raise ValueError('Не определена служба доставки')
    key=str(item['id'])
    if not key.isascii() or not key.isdigit(): raise ValueError('Некорректный ID заявки')
    revision=_revision(item)
    validate_pdf(content)
    folder=Path(root)/FOLDERS[service]; folder.mkdir(parents=True,exist_ok=True)
    digest=hashlib.sha256(content).hexdigest();target=folder/(key+'-'+digest[:16]+'.pdf')
    if not target.exists() or target.read_bytes()!=content: _atomic_write(target,content)
    if revision is not None:
        revisions=_source_index(folder,key);revisions[revision]=digest
        _atomic_write(folder/(key+'-sources.json'),json.dumps({'revisions':revisions},ensure_ascii=True).encode('ascii'))
    return target


def archive_labels(root,items,download,stopped=lambda:False,progress=lambda result:None):
    root=Path(root)
    for name in FOLDERS.values(): (root/name).mkdir(parents=True,exist_ok=True)
    result={'saved':0,'existing':0,'waiting':0,'errors':0}
    unique={str(item['id']):item for item in items}
    for key,item in sorted(unique.items(),key=lambda pair:pair[1].get('createdAt',0),reverse=True):
        if stopped(): break
        service=item.get('deliveryService')
        if not item.get('hasLabel') or service not in FOLDERS:
            result['waiting']+=1; continue
        if not key.isascii() or not key.isdigit():
            result['errors']+=1; continue
        try:
            if cached_pdf(root,item) is not None:
                result['existing']+=1; continue
            save_pdf(root,item,download('label/'+key)); result['saved']+=1
        except HTTPError as error:
            result['errors']+=1
            if error.code>=500:
                progress(dict(result)); break
        except URLError:
            result['errors']+=1; progress(dict(result)); break
        except (OSError,ValueError):
            result['errors']+=1
        except Exception:
            result['errors']+=1
        progress(dict(result))
    progress(dict(result))
    return result
