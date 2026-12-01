import ssl,threading,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock,MagicMock,patch

class ManualLifecycleTests(unittest.TestCase):
    def test_tray_exit_stops_process_and_keeps_auto_print_preference(self):
        from app import App
        with tempfile.TemporaryDirectory() as folder:
            root=Mock();tray=Mock();stop=threading.Event();closing=threading.Event();lock=threading.Lock()
            gate=Path(folder)/'auto-print.json';gate.write_bytes(b'{"enabled":true,"enabledFrom":100}')
            app=SimpleNamespace(exit_requested=False,stop_event=stop,closing=closing,busy=False,operation_lock=lock,command_running=False,worker=SimpleNamespace(DATA=Path(folder)),printer_panel=None,tray=tray,root=root,note=Mock())
            App.exit_agent(app)
            self.assertTrue(stop.is_set());self.assertTrue(closing.is_set());root.destroy.assert_called_once();tray.close.assert_called_once()
            self.assertEqual(gate.read_bytes(),b'{"enabled":true,"enabledFrom":100}')
    def test_tray_exit_waits_for_inflight_driver_and_requests_cancellation(self):
        from app import App
        app=SimpleNamespace(exit_requested=False,stop_event=threading.Event(),closing=threading.Event(),busy=True,root=Mock(),note=Mock(),exit_agent=Mock())
        App.exit_agent(app)
        self.assertTrue(app.stop_event.is_set());app.root.destroy.assert_not_called();self.assertFalse(app.closing.is_set());app.root.after.assert_called_once()
    def test_old_autorun_entry_is_removed_only_for_this_app(self):
        import startup_policy
        registry=MagicMock();registry.OpenKey.return_value.__enter__.return_value='KEY'
        with patch.object(startup_policy,'winreg',registry):startup_policy.remove_startup()
        registry.DeleteValue.assert_called_once_with('KEY','SnowbrickPrinter');registry.SetValueEx.assert_not_called()
    def test_bundled_ca_keeps_tls_hostname_and_certificate_verification(self):
        from tls_context import verified_context
        context=verified_context();self.assertTrue(context.check_hostname);self.assertEqual(context.verify_mode,ssl.CERT_REQUIRED)
        self.assertGreater(context.cert_store_stats()['x509_ca'],0);self.assertGreaterEqual(context.minimum_version,ssl.TLSVersion.TLSv1_2)
