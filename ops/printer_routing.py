"""Назначения артикулов и доставок принтерам Windows."""
import json
from pathlib import Path
from print_order import group_key

class PrinterRoutingError(ValueError):
    pass


def primary_printer(item, printer):
    """Все доставки и артикулы печатаются на одном выбранном принтере."""
    if not isinstance(printer,str) or not printer.strip():
        raise PrinterRoutingError('Выберите принтер на главной странице')
    group_key(item)
    return printer.strip()

def normalize_routes(config):
    result=_normalize_article_routes(config)
    if isinstance(config,dict) and 'deliveryPrinters' in config:
        values=config['deliveryPrinters']
        if not isinstance(values,dict) or any(k not in ('cdek','yandex') or not (isinstance(v,str) and len(v)<=256 or isinstance(v,list) and all(isinstance(p,str) and p.strip() and len(p)<=256 for p in v)) for k,v in values.items()):
            raise PrinterRoutingError('Некорректные принтеры доставок')
        result['deliveryPrinters']={key:(list(dict.fromkeys(p.strip() for p in value)) if isinstance(value,list) else value.strip()) for key,value in values.items()}
    return result


def _normalize_article_routes(config):
    if isinstance(config,dict) and 'slots' in config:
        if not isinstance(config['slots'],list): raise PrinterRoutingError('Некорректные строки принтеров')
        slots=[]; selected_printers=set()
        for slot in config['slots']:
            if not isinstance(slot,dict): raise PrinterRoutingError('Некорректная строка принтера')
            printer=slot.get('printer',''); skus=slot.get('skus',[])
            if not isinstance(printer,str) or not isinstance(skus,list) or any(not isinstance(s,str) or not s.strip() for s in skus):
                raise PrinterRoutingError('Некорректные артикулы принтера')
            printer=printer.strip(); skus=sorted(set(s.strip() for s in skus))
            if not printer and skus: raise PrinterRoutingError('Для артикулов не выбран принтер')
            if printer and printer in selected_printers: raise PrinterRoutingError('Принтер уже выбран в другой строке')
            if printer: selected_printers.add(printer)
            slots.append({'printer':printer,'skus':skus})
        derived=[slot for slot in slots if slot['printer'] and slot['skus']]
        result=normalize_routes({'enabled':config.get('enabled',bool(derived)),'routes':derived})
        if 'routes' in config and normalize_routes({'routes':config['routes']})['routes']!=result['routes']:
            raise PrinterRoutingError('Назначения не совпадают со строками принтеров')
        return {**result,'slots':slots}
    if not isinstance(config,dict) or not isinstance(config.get('routes',[]),list):
        raise PrinterRoutingError('Повреждены назначения принтеров. Проверьте верхнюю панель.')
    routes=[]; printers=set()
    for route in config.get('routes',[]):
        if not isinstance(route,dict): raise PrinterRoutingError('Некорректное назначение принтера')
        printer=route.get('printer','')
        skus=route.get('skus',[])
        if not isinstance(printer,str) or not printer.strip() or not isinstance(skus,list) or any(not isinstance(s,str) or not s.strip() for s in skus):
            raise PrinterRoutingError('Выберите принтер и артикулы')
        printer=printer.strip(); skus=sorted(set(s.strip() for s in skus))
        if not skus: raise PrinterRoutingError('Выберите хотя бы один артикул')
        if printer in printers: raise PrinterRoutingError('Принтер уже есть в списке назначений')
        printers.add(printer)
        routes.append({'printer':printer,'skus':skus})
    enabled=config.get('enabled',bool(routes))
    if not isinstance(enabled,bool): raise PrinterRoutingError('Некорректный режим назначений принтеров')
    return {'enabled':enabled,'routes':routes}

def load_routes(folder):
    path=Path(folder)/'printer-routes.json'
    try: return normalize_routes(json.loads(path.read_text(encoding='utf-8')))
    except FileNotFoundError: return {'enabled':False,'routes':[]}
    except json.JSONDecodeError: raise PrinterRoutingError('Не удалось прочитать назначения принтеров') from None

def choose_printer(item, config, default):
    config=normalize_routes(config)
    service=item.get('deliveryService')
    delivery=config.get('deliveryPrinters',{})
    if service in delivery:
        if not delivery[service]:
            raise PrinterRoutingError('Для доставки не назначен принтер. Проверьте настройки.')
        group_key(item)  # Даже маршрут доставки не разрешает печать без артикула.
        if isinstance(delivery[service],str): return delivery[service]
        candidates=delivery[service]
        routes={route['printer']:set(route['skus']) for route in config['routes']}
        skus=set(group_key(item))
        candidates=[printer for printer in candidates if printer not in routes or skus<=routes[printer]]
        if not candidates: raise PrinterRoutingError('Для доставки и всех артикулов заявки нет общего принтера. Проверьте настройки.')
        return default if default in candidates else candidates[0]
    tagged={printer for value in delivery.values() for printer in ([value] if isinstance(value,str) else value)}
    routes=[route for route in config['routes'] if route['printer'] not in tagged]
    if not config['enabled']:
        if default in tagged: raise PrinterRoutingError('Основной принтер назначен другой доставке. Проверьте настройки.')
        return default
    skus=group_key(item)
    if any(not any(sku in route['skus'] for route in routes) for sku in skus):
        raise PrinterRoutingError('Для артикула не назначен принтер. Проверьте верхнюю панель.')
    selected=[route['printer'] for route in routes if set(skus)<=set(route['skus'])]
    if not selected:
        raise PrinterRoutingError('Артикулы одной заявки назначены разным принтерам. Перенесите их на один принтер.')
    return default if default in selected else selected[0]
