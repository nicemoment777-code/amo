import unittest
from power_awake import ES_CONTINUOUS, ES_SYSTEM_REQUIRED, execution_state_flags, set_system_awake

class PowerAwakeTests(unittest.TestCase):
    def test_enabled_requests_system_only_and_allows_display_off(self):
        self.assertEqual(execution_state_flags(True), ES_CONTINUOUS | ES_SYSTEM_REQUIRED)

    def test_disabled_clears_continuous_request(self):
        self.assertEqual(execution_state_flags(False), ES_CONTINUOUS)

    def test_enable_and_disable_call_windows_api(self):
        calls=[]
        api=lambda flags: calls.append(flags) or 1
        self.assertTrue(set_system_awake(True,api))
        self.assertTrue(set_system_awake(False,api))
        self.assertEqual(calls,[ES_CONTINUOUS | ES_SYSTEM_REQUIRED,ES_CONTINUOUS])

    def test_api_failure_is_reported(self):
        with self.assertRaises(OSError):
            set_system_awake(True,lambda flags:0)

if __name__ == '__main__':
    unittest.main()
