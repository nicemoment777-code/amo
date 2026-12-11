import contextlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'ops'))
from printer_routing import normalize_routes, choose_printer, load_routes, PrinterRoutingError
from browser_bridge import BrowserBridge


class DeliveryPrintersTests(unittest.TestCase):
    def config(self):
        return normalize_routes({'mode':'delivery','slots':[
            {'printer':'Yandex printer','services':['yandex']},
            {'printer':'CDEK printer','services':['cdek']}],
            'routes':[{'printer':'obsolete','skus':['unused']}]} )

    def test_delivery_ignores_skus_and_routes_only_to_explicit_printer(self):
        config=self.config()
        self.assertEqual(config['routes'],[])
        for service,printer in [('yandex','Yandex printer'),('cdek','CDEK printer')]:
            for composition in ['(A)','(A); (B); (C); (D); (E); (F)','(A) - 2 шт.']:
                self.assertEqual(choose_printer({'composition':composition,'deliveryService':service},config,'another'),printer)
        with self.assertRaisesRegex(PrinterRoutingError,'этой доставки'):
            choose_printer({'composition':'(A)','deliveryService':'unknown'},config,'Yandex printer')
        with self.assertRaises(ValueError):
            choose_printer({'composition':'','deliveryService':'cdek'},config,'CDEK printer')

    def test_missing_service_does_not_fall_back_or_block_other_service(self):
        config=normalize_routes({'mode':'delivery','slots':[{'printer':'P','services':['yandex']}]})
        self.assertEqual(choose_printer({'composition':'(A)','deliveryService':'yandex'},config,'other'),'P')
        with self.assertRaisesRegex(PrinterRoutingError,'этой доставки'):
            choose_printer({'composition':'(A)','deliveryService':'cdek'},config,'P')
        self.assertEqual(len(config['slots']),2)

    def test_one_printer_may_handle_both_services_without_duplicate_submission(self):
        config=normalize_routes({'mode':'delivery','slots':[{'printer':'P','services':['yandex']},{'printer':'P','services':['cdek']}]})
        for service in ('yandex','cdek'):
            self.assertEqual(choose_printer({'composition':'(A)','deliveryService':service},config,'other'),'P')
        same=normalize_routes({'mode':'delivery','slots':[{'printer':'P','services':['yandex','cdek']}]})
        self.assertEqual(same['deliveryPrinters'],config['deliveryPrinters'])

    def test_ambiguous_or_tampered_configuration_is_rejected(self):
        for config in [
            {'mode':'delivery','slots':[{'printer':'P','services':['yandex']},{'printer':'Q','services':['yandex']}]},
            {'mode':'delivery','slots':[{'printer':'','services':['cdek']}]},
            {'mode':'delivery','slots':[{'printer':'P','services':['other']}]},
            {'mode':'delivery','slots':[],'deliveryPrinters':{'cdek':'P'}},
            {'mode':'delivery','slots':[{}, {}, {}]},
        ]:
            with self.subTest(config=config),self.assertRaises(PrinterRoutingError): normalize_routes(config)

    def test_bridge_validates_and_saves_without_changing_protected_history(self):
        from app import App
        from auto_print import set_auto_print
        with tempfile.TemporaryDirectory() as folder:
            data=Path(folder)
            worker=SimpleNamespace(DATA=data,PRINTER='old',agent_lock=contextlib.nullcontext,
                atomic_json=lambda path,value:path.write_text(json.dumps(value),encoding='utf-8'))
            app=SimpleNamespace(worker=worker,busy=False,operation_lock=threading.Lock(),
                printer_names=['Yandex printer','CDEK printer'],printer=Mock(),save=Mock(),render=Mock())
            app.configure_delivery_printers=lambda config:App.configure_delivery_printers(app,config)
            bridge=BrowserBridge(app);bridge.ui=lambda fn:fn()
            set_auto_print(data,True,enabled_from=123)
            for name in ['state.json','server-history.json','manual-preparation-errors.json']:
                (data/name).write_text('{"printed":{"1":{}},"uncertain":{"2":{}}}')
            protected={path.name:path.read_bytes() for path in data.iterdir()}
            bridge.plans['old']={'printers':{'1':'old'}}
            bridge.execute('settings',{'routes':self.config()})
            self.assertEqual(load_routes(data),self.config())
            self.assertFalse(bridge.plans)
            app.save.assert_called_once();app.render.assert_called_once()
            for name,value in protected.items(): self.assertEqual((data/name).read_bytes(),value)
            before=(data/'printer-routes.json').read_bytes()
            app.printer_names=['CDEK printer']
            with self.assertRaisesRegex(ValueError,'не установлен'):
                bridge.execute('settings',{'routes':self.config()})
            self.assertEqual((data/'printer-routes.json').read_bytes(),before)
            self.assertFalse(app.operation_lock.locked())

    def test_cached_order_refresh_preserves_old_fields_and_orders(self):
        from orders_model import merge_catalog,catalog_for_view
        values=merge_catalog([{'id':1,'snapshot':{'saved':True},'hasLabel':False},{'id':2,'composition':'(OLD)'}],
            [{'id':1,'hasLabel':True},{'id':3,'composition':'(NEW)'}])
        self.assertEqual({item['id'] for item in values},{1,2,3})
        self.assertEqual(values[0],{'id':1,'snapshot':{'saved':True},'hasLabel':True})
        rows=[{'id':1,'createdAt':100},{'id':2,'createdAt':101},{'id':3,'createdAt':50}]
        self.assertEqual([item['id'] for item in catalog_for_view(rows,{'from':100,'ids':[2]})],[2,3])
        self.assertEqual([item['id'] for item in catalog_for_view(rows,{'from':100,'ids':[]})],[3])
        self.assertEqual(catalog_for_view(rows,{}),rows)

    def test_catalog_ttl_skips_network_until_five_minutes_and_keeps_last_scope_on_error(self):
        from app import App
        with tempfile.TemporaryDirectory() as folder:
            data=Path(folder)
            worker=SimpleNamespace(DATA=data,request=Mock(return_value=b'{"items":[{"id":2,"createdAt":101}]}'),
                sync_history=Mock(),atomic_json=lambda path,value:path.write_text(json.dumps(value)))
            app=SimpleNamespace(worker=worker,period=lambda:(100,200),history_start_timestamp=lambda:100,
                operation_lock=threading.Lock(),catalog=[{'id':1,'createdAt':100,'snapshot':'saved'}],catalog_scope={'from':100,'ids':[1]},
                note=Mock(),render=Mock(),set_loading=Mock(),board=Mock(),connection=Mock(),connection_label=Mock(),
                config={'paired':True},smoke=True,busy=False,background=lambda fn:fn(),ui=lambda fn:fn())
            (data/'order-catalog-cache.json').write_text(json.dumps({'at':int(time.time()),'from':100,'ids':[1]}))
            App.reload(app)
            worker.request.assert_not_called();app.render.assert_called_once_with(False)
            (data/'order-catalog-cache.json').write_text(json.dumps({'at':int(time.time())-301,'from':100,'ids':[1]}))
            App.reload(app)
            worker.request.assert_called_once_with('leads?from=100&details=1')
            self.assertEqual({item['id'] for item in app.catalog},{1,2})
            self.assertEqual(app.catalog_scope['ids'],[2])
            App.reload(app);self.assertEqual(worker.request.call_count,1)
            before=(data/'order-catalog-cache.json').read_bytes()
            worker.request.side_effect=OSError('offline')
            App.reload(app,force=True)
            self.assertEqual((data/'order-catalog-cache.json').read_bytes(),before)
            self.assertEqual(app.catalog_scope['ids'],[2])

    def test_startup_resume_keeps_existing_cutoff_history_and_delivery_choices(self):
        from app import App
        from auto_print import set_auto_print
        with tempfile.TemporaryDirectory() as folder:
            data=Path(folder);set_auto_print(data,True,enabled_from=100)
            (data/'printer-routes.json').write_text(json.dumps(self.config()))
            (data/'state.json').write_text('{"printed":{"1":{}},"uncertain":{"2":{}},"activatedAt":100}')
            protected={path.name:path.read_bytes() for path in data.iterdir()}
            app=SimpleNamespace(running=False,thread=None,worker=SimpleNamespace(DATA=data),routes=self.config(),
                printer=Mock(),printer_names=['Yandex printer','CDEK printer'],auto_print=Mock(),stop_event=threading.Event(),
                save=Mock(),note=Mock(),pass_once=Mock(),sync_power_state=Mock())
            app.printer.get.return_value='Yandex printer'
            with patch('app.threading.Thread'): App.start(app,resume=True)
            self.assertTrue(app.running)
            for name,value in protected.items(): self.assertEqual((data/name).read_bytes(),value)


if __name__=='__main__': unittest.main()
