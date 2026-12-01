import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from auto_print import auto_print_enabled, auto_print_scope, set_auto_print


def worker(folder,mock_browser=True):
    spec=importlib.util.spec_from_file_location('test_auto_worker',Path(__file__).with_name('print-agent.py'))
    module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    module.DATA=Path(folder)
    if mock_browser:module.browser_permission=lambda expected=None: "test-lease"
    return module


class AutoPrintTests(unittest.TestCase):
    def test_browser_guard_blocks_background_before_state_claim_or_driver(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder,mock_browser=False);set_auto_print(folder,True,enabled_from=1)
            gate=(w.DATA/'auto-print.json').read_bytes()
            w.request=lambda *_:b'{"active":false}'
            with contextlib.redirect_stdout(io.StringIO()):result=w.run_once()
            self.assertTrue(result['paused']);self.assertTrue(result['browserInactive'])
            self.assertFalse((w.DATA/'state.json').exists());self.assertEqual((w.DATA/'auto-print.json').read_bytes(),gate)
            with patch.object(w.subprocess,'run') as driver:
                with self.assertRaises(w.BrowserInactiveError):w.print_label(None,{'browserLease':'old'})
                driver.assert_not_called()
            w.request=lambda *_:b'{"active":true,"lease":"new"}'
            with self.assertRaises(w.BrowserInactiveError):w.browser_permission('old')
            self.assertEqual(w.browser_permission('new'),'new')

    def test_missing_label_waits_and_prints_once_when_label_appears(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder);set_auto_print(folder,True,enabled_from=1)
            item={'id':1,'createdAt':10,'composition':'(A)','hasLabel':False}
            scans=[0];sent=[];w.sync_history=lambda:None
            def request(path,body=None):
                if path.startswith('leads?'):
                    scans[0]+=1
                    return json.dumps({'items':[item] if scans[0]==1 else []}).encode()
                if path.startswith('item/'):return json.dumps(item).encode()
                return b'{"claimed":true}'
            w.request=request;w.prepare=lambda *_args,**_kw:(None,None,{})
            w.print_label=lambda *_:sent.append(1)
            with contextlib.redirect_stdout(io.StringIO()):first=w.run_once()
            self.assertEqual(first['missingLabels'],1);self.assertEqual(sent,[])
            item['hasLabel']=True
            with contextlib.redirect_stdout(io.StringIO()):second=w.run_once()
            self.assertEqual(second['submitted'],1);self.assertEqual(sent,[1])
            with contextlib.redirect_stdout(io.StringIO()):w.run_once()
            self.assertEqual(sent,[1])

    def test_printer_check_is_read_only_and_requires_positive_ack(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder)
            with patch.object(w.subprocess,'run',return_value=SimpleNamespace(returncode=0,stdout='PRINTER_READY')) as run:
                w.check_printer('Assigned printer')
                command=run.call_args.args[0]
                self.assertIn('--check',command);self.assertNotIn('--print',command);self.assertTrue(command[0].endswith('PrintHelper.exe'))
            with patch.object(w.subprocess,'run',return_value=SimpleNamespace(returncode=1,stdout='')):
                with self.assertRaises(w.PrinterUnavailableError):w.check_printer('Assigned printer')
            self.assertFalse((Path(folder)/'state.json').exists())

    def test_exit_request_stops_after_current_label_without_changing_gate(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder);set_auto_print(folder,True,enabled_from=1)
            gate=(w.DATA/'auto-print.json').read_bytes();cancel=[False];sent=[]
            w.cancel_requested=lambda:cancel[0];w.sync_history=lambda:None
            items=[{'id':n,'createdAt':n,'composition':'(A)','hasLabel':True} for n in (1,2)]
            def request(path,body=None):
                if path.startswith('leads?'):return json.dumps({'items':items}).encode()
                if path.startswith('item/'):return json.dumps(items[int(path.split('/')[1])-1]).encode()
                return b'{"claimed":true}'
            w.request=request;w.prepare=lambda *_args,**_kw:(None,None,{})
            def driver(*_):sent.append(1);cancel[0]=True
            w.print_label=driver
            with contextlib.redirect_stdout(io.StringIO()):result=w.run_once()
            self.assertEqual(sent,[1]);self.assertEqual(result['submitted'],1)
            state=json.loads((w.DATA/'state.json').read_text());self.assertIn('2',state['pending']);self.assertFalse(state['uncertain'])
            self.assertEqual((w.DATA/'auto-print.json').read_bytes(),gate)

    def test_timing_preserves_gate_and_history(self):
        from auto_print import print_interval,set_print_interval
        with tempfile.TemporaryDirectory() as folder:
            data=Path(folder);set_auto_print(data,True,enabled_from=100)
            gate=(data/'auto-print.json').read_bytes()
            (data/'state.json').write_text('{"printed":{"1":{}},"uncertain":{"2":{}}}')
            history=(data/'state.json').read_bytes()
            self.assertEqual(print_interval(data),300)
            for seconds in (300,600,1800,3600):
                set_print_interval(data,seconds);self.assertEqual(print_interval(data),seconds)
                self.assertEqual((data/'auto-print.json').read_bytes(),gate)
                self.assertEqual((data/'state.json').read_bytes(),history)
            for seconds in (True,0,301,'600'):
                with self.assertRaises(ValueError):set_print_interval(data,seconds)
            (data/'print-timing.json').write_text('broken');self.assertEqual(print_interval(data),300)

    def test_missing_corrupt_and_disabled_switch_never_requests_or_changes_history(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder); state=w.DATA/'state.json'; original=b'{"activatedAt":17,"printed":{"1":{}},"uncertain":{"2":{}}}'
            state.write_bytes(original)
            w.request=lambda *_:self.fail('Disabled worker must not request CRM')
            for content in (None,'broken','{"enabled":"true"}','{"enabled":false}'):
                if content is not None: (w.DATA/'auto-print.json').write_text(content)
                with contextlib.redirect_stdout(io.StringIO()): result=w.run_once()
                self.assertTrue(result['paused']); self.assertEqual(state.read_bytes(),original)
                self.assertFalse((w.DATA/'last-run.json').exists())
    def test_switch_off_stops_between_orders_without_losing_pending_or_activation(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder); set_auto_print(folder,True,enabled_from=1)
            items=[{'id':n,'createdAt':n,'composition':'(A)','hasLabel':True} for n in (1,2)]
            w.atomic_json(w.DATA/'state.json',{'activatedAt':0,'scanFrom':0,'pending':{},'printed':{},'uncertain':{}})
            def request(path,body=None):
                if path=='history': return b'{"printed":{},"uncertain":{}}'
                if path.startswith('leads?'): return json.dumps({'items':items}).encode()
                if path.startswith('item/'): return json.dumps(items[int(path.split('/')[1])-1]).encode()
                return b'{"claimed":true}'
            w.request=request; w.prepare=lambda *_args,**_kw:(None,None,{})
            submitted=[]
            def print_one(*_): submitted.append(1); set_auto_print(folder,False)
            w.print_label=print_one
            with contextlib.redirect_stdout(io.StringIO()): w.run_once()
            state=json.loads((w.DATA/'state.json').read_text())
            self.assertEqual(len(submitted),1); self.assertEqual(set(state['printed']),{'1'})
            self.assertEqual(set(state['pending']),{'2'}); self.assertEqual(state['activatedAt'],0)
            self.assertFalse(state['uncertain']); self.assertFalse(auto_print_enabled(folder))

    def test_each_enable_records_a_new_scope_and_restart_reads_the_same_scope(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch('auto_print.time.time',return_value=100.25): set_auto_print(folder,True)
            first=auto_print_scope(folder);self.assertEqual(first[0],101)
            self.assertEqual(auto_print_scope(folder),first)
            set_auto_print(folder,False);self.assertIsNone(auto_print_scope(folder))
            set_auto_print(folder,True,enabled_from=200.5)
            second=auto_print_scope(folder);self.assertEqual(second[0],201);self.assertNotEqual(first[1],second[1])

    def test_old_pending_and_late_label_on_old_order_are_not_printed_history_is_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder);set_auto_print(folder,True,enabled_from=100.25)
            items={n:{'id':n,'createdAt':at,'composition':'(A)','hasLabel':True} for n,at in [(1,50),(2,100),(3,101),(4,102),(5,103)]}
            printed={'5':{'status':'submitted','at':90}};uncertain={'4':{'status':'submitting','at':91}}
            w.atomic_json(w.DATA/'state.json',{'activatedAt':17,'scanFrom':20,'pending':{'1':items[1]},'printed':printed,'uncertain':uncertain})
            paths=[];prepared=[];submitted=[]
            def request(path,body=None):
                paths.append(path)
                if path.startswith('leads?'):return json.dumps({'items':list(items.values())}).encode()
                if path.startswith('item/'):return json.dumps(items[int(path.split('/')[1])]).encode()
                return b'{"claimed":true}'
            w.request=request;w.sync_history=lambda:None
            def prepare(item,**_):prepared.append(item['id']);return None,item['id'],{}
            w.prepare=prepare;w.print_label=lambda image,*_:submitted.append(image)
            with contextlib.redirect_stdout(io.StringIO()),self.assertRaises(SystemExit):w.run_once()
            state=json.loads((w.DATA/'state.json').read_text())
            self.assertEqual(prepared,[3]);self.assertEqual(submitted,[3]);self.assertIn('leads?from=101',paths)
            self.assertNotIn('item/1',paths);self.assertNotIn('item/2',paths)
            self.assertEqual(state['activatedAt'],17);self.assertEqual(state['printed']['5'],printed['5']);self.assertEqual(state['uncertain'],uncertain)
            self.assertIn('1',state['pending'])

    def test_old_or_invalid_enabled_file_requires_explicit_reenable_without_printing(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder);w.request=lambda *_:self.fail('No historical scan without a new scope')
            for value in ({'enabled':True},{'enabled':True,'enabledFrom':'bad','generation':'a'*32}):
                w.atomic_json(w.DATA/'auto-print.json',value)
                with contextlib.redirect_stdout(io.StringIO()):result=w.run_once()
                self.assertTrue(result['requiresActivation']);self.assertFalse((w.DATA/'state.json').exists())

    def test_changed_scope_during_preparation_never_prints_the_preceding_batch(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder);set_auto_print(folder,True,enabled_from=1)
            item={'id':1,'createdAt':10,'composition':'(A)','hasLabel':True}
            w.atomic_json(w.DATA/'state.json',{'activatedAt':0,'scanFrom':0,'pending':{},'printed':{},'uncertain':{}})
            w.sync_history=lambda:None
            w.request=lambda path,body=None:json.dumps({'items':[item]} if path.startswith('leads?') else item).encode()
            def prepare(*_,**__):
                set_auto_print(folder,False);set_auto_print(folder,True,enabled_from=20)
                return None,None,{}
            w.prepare=prepare;w.print_label=lambda *_:self.fail('Previous activation must stop')
            with contextlib.redirect_stdout(io.StringIO()):result=w.run_once()
            self.assertEqual(result['submitted'],0)

    def test_first_scan_after_a_delay_uses_click_time_and_not_process_start_time(self):
        with tempfile.TemporaryDirectory() as folder:
            w=worker(folder);set_auto_print(folder,True,enabled_from=100)
            paths=[];w.sync_history=lambda:None
            def request(path,body=None):paths.append(path);return b'{"items":[]}'
            w.request=request
            with contextlib.redirect_stdout(io.StringIO()):w.run_once()
            self.assertIn('leads?from=100',paths)
            self.assertEqual(json.loads((w.DATA/'state.json').read_text())['activatedAt'],100)


if __name__=='__main__': unittest.main()
