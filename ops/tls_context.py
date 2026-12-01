"""Проверяемый HTTPS с комплектными CA; системное хранилище не меняется."""
import ssl
import certifi
from functools import lru_cache
@lru_cache(maxsize=1)
def verified_context():
    context=ssl.create_default_context()
    context.load_verify_locations(cafile=certifi.where())
    context.minimum_version=ssl.TLSVersion.TLSv1_2
    return context
