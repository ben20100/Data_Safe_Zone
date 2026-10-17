from __future__ import annotations

import argparse
import json
import traceback
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from engine import Engine, ROOT, clean


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--data', default=None)
    args = parser.parse_args()
    engine = Engine(args.data)
    engine.geography()

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=str(ROOT / 'dist'), **kw)

        def send_json(self, body, status=200):
            data = json.dumps(clean(body), ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            url = urlparse(self.path)
            if not url.path.startswith('/api/'):
                return super().do_GET()
            p = {k: v[0] for k, v in parse_qs(url.query).items()}
            try:
                if url.path == '/api/meta':
                    result = engine.metadata()
                elif url.path == '/api/geography':
                    result = engine.geography()
                elif url.path == '/api/category':
                    result = engine.category(p.get('mid', '22'), p.get('aggregate', 'percentile'))
                elif url.path == '/api/detail':
                    result = engine.detail(p['origin'], p.get('mid', '22'), p.get('aggregate', 'percentile'))
                elif url.path == '/api/candidates':
                    result = engine.candidates(p['origin'], p.get('mid', '22'))
                else:
                    return self.send_json({'error': '존재하지 않는 API입니다.'}, 404)
                self.send_json(result)
            except (ValueError, KeyError) as exc:
                self.send_json({'error': str(exc)}, 400)
            except Exception:
                traceback.print_exc()
                self.send_json({'error': '자료를 읽는 중 문제가 생겼습니다. 서버 기록을 확인하세요.'}, 500)

        def do_POST(self):
            if self.path != '/api/simulate':
                return self.send_json({'error': '존재하지 않는 API입니다.'}, 404)
            # This server is local-only; reject cross-origin browser writes.
            origin = self.headers.get('Origin')
            if origin and origin != f'http://{self.headers.get("Host")}':
                return self.send_json({'error': '다른 출처의 요청은 허용하지 않습니다.'}, 403)
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 16384:
                    raise ValueError('요청 크기가 올바르지 않습니다.')
                body = json.loads(self.rfile.read(length))
                result = engine.simulate(str(body['origin']), str(body['mid']), str(body['market']), str(body['shop']), body['count'], float(body['attractiveness']))
                self.send_json(result)
            except (ValueError, KeyError, TypeError) as exc:
                self.send_json({'error': str(exc)}, 400)
            except Exception:
                traceback.print_exc()
                self.send_json({'error': '시뮬레이션을 완료하지 못했습니다. 서버 기록을 확인하세요.'}, 500)

    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'Dashboard ready: http://127.0.0.1:{args.port} / baseline {engine.manifest["run_id"]}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == '__main__':
    main()
