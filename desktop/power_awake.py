"""Keep Windows from idling into sleep while automatic printing is enabled."""
import ctypes
import os

ES_SYSTEM_REQUIRED = 0x00000001
ES_CONTINUOUS = 0x80000000

def execution_state_flags(enabled):
    return ES_CONTINUOUS | (ES_SYSTEM_REQUIRED if enabled else 0)

def set_system_awake(enabled, api=None):
    if api is None:
        if os.name != 'nt':
            return False
        kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        api = kernel32.SetThreadExecutionState
        api.argtypes = [ctypes.c_uint]
        api.restype = ctypes.c_uint
    result = api(execution_state_flags(enabled))
    if not result:
        get_last_error = getattr(ctypes, 'get_last_error', lambda: 0)
        raise OSError(get_last_error(), 'SetThreadExecutionState failed')
    return True
