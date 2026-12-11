import json
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from server_history import sync_history,merge_history

class HistoryTests(unittest.TestCase):
    def test_browser_dispatch_is_read_only_uncertainty_and_never_driver_confirmation(self):
        from orders_model import print_status
        from order_diagnostics import error_reasons
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            original={'activatedAt':100,'printed':{'1':{'status':'submitted','at':10}},'uncertain':{'2':{'status':'submitting'}}}
            path=root/'state.json';path.write_text(json.dumps(original))
            remote={'printed':{'4':{'status':'owner-marked','at':20}},'uncertain':{
                '1':{'status':'browser-dispatched','at':30},'2':{'status':'browser-submitting','at':30},
                '3':{'status':'browser-dispatched','at':30},'4':{'status':'browser-dispatched','at':30},
                '5':{'status':'browser-submitting','at':30}},'events':[]}
            worker=SimpleNamespace(DATA=root,request=lambda *_:json.dumps(remote).encode(),atomic_json=lambda p,v:p.write_text(json.dumps(v)))
            before=path.read_bytes()
            sync_history(worker)
            merged=merge_history(root,original)
            self.assertEqual(path.read_bytes(),before)
            self.assertEqual(original,json.loads(before))
            self.assertEqual(merged['uncertain']['2'],{'status':'submitting'})
            self.assertNotIn('1',merged['uncertain']);self.assertNotIn('4',merged['uncertain'])
            self.assertEqual(merged['uncertain']['3']['source'],'browser')
            self.assertTrue(print_status(1,merged)[0]);self.assertTrue(print_status(4,merged)[0])
            self.assertEqual(print_status(3,merged),(False,'Передано браузеру; подтверждения драйвера нет'))
            self.assertEqual(print_status(5,merged),(False,'Отправка браузером не подтверждена'))
            reasons=error_reasons({'id':3,'composition':'(A)','deliveryService':'yandex','hasLabel':True},merged,{'routes':[]},'P')
            self.assertTrue(any('через браузер' in reason for reason in reasons))

    def test_retry_upload_deduplicates_and_merge_preserves_local_uncertainty(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);posts=[]
            (root/'state.json').write_text(json.dumps({'printed':{'1':{'status':'submitted','at':10,'printer':'P'}},'uncertain':{'2':{'status':'submitting'}}}))
            remote={'printed':{'2':{'status':'submitted','at':20}},'uncertain':{},'events':[]}
            def request(path,body=None):
                if body: posts.extend(body['entries'])
                return json.dumps(remote).encode()
            worker=SimpleNamespace(DATA=root,request=request,atomic_json=lambda p,v:p.write_text(json.dumps(v)))
            before=(root/'state.json').read_bytes()
            sync_history(worker);sync_history(worker)
            self.assertEqual(len(posts),1)
            self.assertEqual((root/'state.json').read_bytes(),before)
            state=merge_history(root,json.loads(before))
            self.assertIn('2',state['uncertain'])
            self.assertTrue(state['printed']['2']['serverConfirmed'])
