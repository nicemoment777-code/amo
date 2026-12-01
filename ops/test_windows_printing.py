import unittest
from types import SimpleNamespace
from unittest.mock import patch
import windows_printing as printing
class WindowsPrintingTests(unittest.TestCase):
    def test_submission_keeps_exact_dimensions_and_one_helper_without_shell(self):
        with patch.object(printing,'run_helper',return_value=SimpleNamespace(returncode=0,stdout='PRINT_SUBMITTED')) as helper:
            printing.submit_image('label.png',{'widthMm':74,'heightMm':125},'Assigned printer')
        self.assertEqual(helper.call_args.args[0],['--print','Assigned printer','label.png','74','125'])
    def test_missing_or_offline_printer_does_not_submit_any_image(self):
        with patch.object(printing,'run_helper',return_value=SimpleNamespace(returncode=1,stdout='')) as helper:
            with self.assertRaises(printing.PrinterUnavailableError):printing.check_printer('P')
        self.assertEqual(helper.call_args.args[0],['--check','P'])
