import json,threading,unittest
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from local_identity import identity_server,ORIGIN
class LocalIdentityTests(unittest.TestCase):
 def test_loopback_identity_has_no_credentials_and_rejects_other_origins_and_writes(self):
  server=identity_server('a'*32,port=0);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
  url=f'http://127.0.0.1:{server.server_port}/identity'
  try:
   with urlopen(Request(url,headers={'Origin':ORIGIN})) as r:
    self.assertEqual(json.load(r),{'client':'a'*32,'version':2});self.assertEqual(r.headers['Access-Control-Allow-Origin'],ORIGIN)
   for origin in ('https://evil.test','null'):
    with self.assertRaises(HTTPError) as raised:urlopen(Request(url,headers={'Origin':origin}))
    self.assertEqual(raised.exception.code,403)
   with self.assertRaises(HTTPError):urlopen(Request(url,data=b'{}',headers={'Origin':ORIGIN}))
  finally:server.shutdown();server.server_close();thread.join()
