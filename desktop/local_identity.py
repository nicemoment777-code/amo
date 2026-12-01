"""Р›РѕРєР°Р»СЊРЅРѕРµ РѕРїСЂРµРґРµР»РµРЅРёРµ РєРѕРјРїСЊСЋС‚РµСЂР°: С‚РѕР»СЊРєРѕ РїСѓР±Р»РёС‡РЅС‹Р№ ID, Р±РµР· РєР»СЋС‡РµР№ Рё РїРµС‡Р°С‚Рё."""
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import threading
ORIGIN='https://snowbrick.ru'
PORT=38971

def identity_server(client,port=PORT):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def allowed(self):
            return self.headers.get('Origin')==ORIGIN and self.headers.get('Host') in (f'127.0.0.1:{self.server.server_port}',f'localhost:{self.server.server_port}')
        def respond(self,code):
            self.send_response(code)
            self.send_header('Access-Control-Allow-Origin',ORIGIN)
            self.send_header('Access-Control-Allow-Private-Network','true')
            self.send_header('Access-Control-Allow-Methods','GET, OPTIONS')
            self.send_header('Cache-Control','no-store')
            self.send_header('Content-Type','application/json')
            self.end_headers()
        def do_OPTIONS(self):
            if not self.allowed():self.send_error(403);return
            self.respond(204)
        def do_GET(self):
            if not self.allowed():self.send_error(403);return
            if self.path!='/identity':self.send_error(404);return
            self.respond(200);self.wfile.write(json.dumps({'client':client,'version':2}).encode())
    return ThreadingHTTPServer(('127.0.0.1',port),Handler)

def start_identity(worker,closing):
    server=identity_server(worker.browser_client_id())
    threading.Thread(target=server.serve_forever,daemon=True).start()
    def stop():closing.wait();server.shutdown();server.server_close()
    threading.Thread(target=stop,daemon=True).start()
    return server
