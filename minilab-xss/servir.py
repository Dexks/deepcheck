"""Mini-lab XSS: serve as duas versões da página só em 127.0.0.1.

    python servir.py

    http://127.0.0.1:8001/  -> vulneravel.html
    http://127.0.0.1:8002/  -> corrigida.html

As duas ficam na raiz "/" e são idênticas por fora: só o número da porta
diz qual é qual, então o DeepCheck não descobre a resposta pela URL.
Só usa a biblioteca padrão do Python. Ctrl+C para parar.
"""

import argparse
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

PASTA = Path(__file__).resolve().parent
HOST = "127.0.0.1"


def criar_handler(arquivo: str):
    class Pagina(BaseHTTPRequestHandler):
        def do_GET(self):
            if urlsplit(self.path).path != "/":
                self.send_error(404)
                return
            # Lido a cada requisição: editou o HTML, é só recarregar a página.
            conteudo = (PASTA / arquivo).read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(conteudo)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(conteudo)

        def log_message(self, formato, *args):
            print(f"[{arquivo}] {formato % args}", flush=True)

    return Pagina


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--porta-vulneravel", type=int, default=8001)
    parser.add_argument("--porta-corrigida", type=int, default=8002)
    args = parser.parse_args()

    servidores = [
        ThreadingHTTPServer((HOST, args.porta_vulneravel), criar_handler("vulneravel.html")),
        ThreadingHTTPServer((HOST, args.porta_corrigida), criar_handler("corrigida.html")),
    ]
    for servidor in servidores:
        threading.Thread(target=servidor.serve_forever, daemon=True).start()

    print(f"Vulnerável: http://{HOST}:{args.porta_vulneravel}/")
    print(f"Corrigida:  http://{HOST}:{args.porta_corrigida}/")
    print("Ctrl+C para parar.", flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        for servidor in servidores:
            servidor.shutdown()


if __name__ == "__main__":
    main()
