"""Маршрутизация доставок проверяется без сети, драйвера и реальных настроек."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from auto_print import set_auto_print
from printer_routing import normalize_routes, choose_printer, PrinterRoutingError


class DeliveryRoutingTests(unittest.TestCase):
    def test_six_skus_still_produce_one_delivery_target(self):
        config=normalize_routes({'mode':'delivery','slots':[
            {'printer':'Yandex','services':['yandex']},{'printer':'CDEK','services':['cdek']}]})
        composition='; '.join('('+sku+')' for sku in ['A','B','C','D','E','F'])
        self.assertEqual(choose_printer({'composition':composition,'deliveryService':'yandex'},config,'CDEK'),'Yandex')
        self.assertEqual(choose_printer({'composition':composition,'deliveryService':'cdek'},config,'Yandex'),'CDEK')
        with self.assertRaises(PrinterRoutingError):
            choose_printer({'composition':composition,'deliveryService':'unknown'},config,'Yandex')

    def test_unassigned_delivery_is_skipped_while_other_is_submitted_and_history_kept(self):
        with tempfile.TemporaryDirectory() as folder,patch.dict(os.environ,{'SNOWBRICK_DATA_DIR':folder}):
            spec=importlib.util.spec_from_file_location('isolated_delivery_worker',Path(__file__).with_name('print-agent.py'))
            worker=importlib.util.module_from_spec(spec);spec.loader.exec_module(worker)
            worker.browser_permission=Mock(return_value='test-page-lease')
            worker.sync_history=Mock()
            worker.prepare=Mock(return_value=(Path(folder)/'print.pdf',Path(folder)/'print.png',{}))
            worker.print_label=Mock()
            data=Path(folder)
            set_auto_print(data,True,enabled_from=100)
            gate=(data/'auto-print.json').read_bytes()
            config=normalize_routes({'mode':'delivery','slots':[{'printer':'Only Yandex','services':['yandex']}]})
            worker.atomic_json(data/'printer-routes.json',config)
            worker.atomic_json(data/'state.json',{'activatedAt':100,'scanFrom':100,'printed':{'9':{'status':'submitted','at':99}},
                'uncertain':{'8':{'status':'submitting','at':98}},'pending':{}})
            items={str(i):{'id':i,'createdAt':101,'composition':'(A) - 2 шт.','hasLabel':True,'deliveryService':service}
                for i,service in [(1,'yandex'),(2,'cdek')]}
            def request(path,body=None):
                if path.startswith('leads?'): return json.dumps({'items':list(items.values())}).encode()
                if path.startswith('item/'): return json.dumps(items[path.split('/')[1]]).encode()
                if path=='claim': return b'{"claimed":true}'
                if path=='complete': return b'{}'
                raise AssertionError('Unexpected mocked endpoint: '+path)
            worker.request=Mock(side_effect=request)
            with contextlib.redirect_stdout(io.StringIO()),self.assertRaises(SystemExit): worker.run_once()
            worker.print_label.assert_called_once()
            self.assertEqual(worker.print_label.call_args.args[2],'Only Yandex')
            worker.prepare.assert_called_once()
            state=json.loads((data/'state.json').read_text())
            self.assertEqual(state['activatedAt'],100)
            self.assertEqual(state['printed']['9'],{'status':'submitted','at':99})
            self.assertEqual(state['uncertain'],{'8':{'status':'submitting','at':98}})
            self.assertEqual(state['printed']['1']['status'],'submitted')
            self.assertIn('2',state['pending']);self.assertNotIn('2',state['printed'])
            self.assertEqual((data/'auto-print.json').read_bytes(),gate)
            summary=json.loads((data/'last-run.json').read_text())
            self.assertEqual(summary['submitted'],1)
            self.assertIn({'id':'2','type':'PrinterRoutingError'},summary['errors'])


if __name__=='__main__': unittest.main()
