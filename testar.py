"""Maus-tratos na ponte: protocolo quebrado, excesso e gente demais. Uso: python3 testar.py 127.0.0.1 8080"""
import base64, json, os, socket, struct, sys, time
H, P = sys.argv[1], int(sys.argv[2])
falhas = []
def ok(c, n):
    print("ok   " if c else "FALHA", n)
    if not c: falhas.append(n)
def cru(): s = socket.create_connection((H, P), 5); s.settimeout(4); return s
class WS:
    def __init__(self, caminho="/ws"):
        self.s = cru(); self.b = b""
        self.s.sendall(f"GET {caminho} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\n\r\n".encode())
        while b"\r\n\r\n" not in self.b:
            d = self.s.recv(4096)
            if not d: break
            self.b += d
        self.cabeca, _, self.b = self.b.partition(b"\r\n\r\n")
    def quadro(self, d, op=1, fim=True, mascara=True):
        n = len(d); m = os.urandom(4)
        c = bytes([(128 if fim else 0) | op]) + (bytes([(128 if mascara else 0) | n]) if n < 126 else bytes([(128 if mascara else 0) | 126]) + struct.pack("!H", n) if n < 65536 else bytes([(128 if mascara else 0) | 127]) + struct.pack("!Q", n))
        return c + (m + bytes(x ^ m[i % 4] for i, x in enumerate(d)) if mascara else d)
    def manda(self, d, **k): self.s.sendall(self.quadro(d if isinstance(d, bytes) else json.dumps(d).encode(), **k))
    def precisa(self, n):
        while len(self.b) < n:
            d = self.s.recv(65536)
            if not d: raise EOFError
            self.b += d
        r, self.b = self.b[:n], self.b[n:]; return r
    def le(self):
        while True:
            a, n = self.precisa(2); n &= 127
            if n == 126: n = struct.unpack("!H", self.precisa(2))[0]
            elif n == 127: n = struct.unpack("!Q", self.precisa(8))[0]
            d = self.precisa(n)
            if a & 15 in (9, 10): continue
            return a & 15, d
    def codigo(self):
        try:
            while True:
                t, d = self.le()
                if t == 8: return struct.unpack("!H", d[:2])[0]
        except (EOFError, ConnectionError): return 0
        except socket.timeout: return -1
def dono(**k):
    w = WS(); w.manda({"tipo": "hospedar", "ponte": 1, **k}); return w, json.loads(w.le()[1])

s = cru(); s.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n"); ok(b"Cova Rasa: ponte" in s.recv(4096), "pagina de saude")
s = cru(); s.sendall(b"GET /outra HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\n\r\n"); ok(b"404" in s.recv(4096), "caminho errado")
w = WS(); w.manda(b"{}", mascara=False); ok(w.codigo() == 1002, "quadro sem mascara")
w = WS(); w.manda(b"x" * 5000); ok(w.codigo() == 1009, "primeira mensagem gigante")
w = WS(); w.s.sendall(bytes([0x82, 0xFF]) + b"\xff" * 8 + b"aaaa"); ok(w.codigo() in (1002, 1009), "tamanho impossivel")
w = WS(); w.manda(b"nao e json"); ok(json.loads(w.le()[1])["tipo"] == "erro", "texto que nao e pedido")
w = WS(); w.manda(b"[" * 900); ok(json.loads(w.le()[1])["tipo"] == "erro", "json fundo demais")
d, q = dono(); cod = q["codigo"]; ok(len(cod) == 6, "sala " + cod)
g = WS(); t = json.dumps({"tipo": "entrar", "codigo": cod.lower(), "nome": "é"}).encode()
g.s.sendall(g.quadro(t[:9], fim=False)); g.s.sendall(g.quadro(b"", op=9)); g.s.sendall(g.quadro(t[9:], op=0))
a, b = d.le()[1], d.le()[1]; ok(a[:1] == b"E" and b[2:] == t, "mensagem em pedacos, com ping no meio"); v = b[1]
for i in range(20): g.manda({"tipo": "mover", "n": i})
ok([json.loads(d.le()[1][2:])["n"] for _ in range(20)] == list(range(20)), "ordem mantida")
d.manda(bytes([1, v]) + b"oi" * 40000, op=2); ok(g.le()[1] == b"oi" * 40000, "80 KB do dono ao convidado")
d.manda(bytes([3, v, 99, 200]) + b"!", op=2); ok(g.le()[1] == b"!", "vaga que nao existe e ignorada")
ladrao, r = dono(codigo=cod, chave="errada"); ok(r["codigo"] != cod, "codigo de sala viva nao se rouba")
novo, r = dono(codigo=cod, chave=q["chave"]); ok(r["codigo"] == cod and g.codigo() == 4002, "dono com a chave retoma o codigo")
g = WS(); g.manda({"tipo": "entrar", "codigo": cod}); novo.le(); v = novo.le()[1][1]
novo.manda(bytes([0, 88, v]) + struct.pack("!H", 1000), op=2); ok(g.codigo() == 1000, "dono derruba convidado")
ok(novo.le()[1][:1] == b"S", "dono sabe que ele saiu")
g = WS(); g.manda({"tipo": "entrar", "codigo": cod}); novo.le(); novo.le()
try:
    for i in range(400): g.manda(b"{}")
except OSError: pass
ok(g.codigo() in (1008, 0), "enxurrada de mensagens")
g = WS(); g.manda({"tipo": "entrar", "codigo": cod}); time.sleep(.3)
novo.s.sendall(novo.quadro(struct.pack("!H", 1000), op=8)); ok(g.codigo() == 4001, "dono sai e a sala acaba")
for x in (ladrao, d, novo): x.s.close()
muitos = [WS() for _ in range(64)]; ok(any(b"429" in x.cabeca for x in muitos) and b"101" in muitos[0].cabeca, "limite por endereco")
for x in muitos: x.s.close()
time.sleep(.3)
s = cru(); s.sendall(b"GET / HTTP/1.1\r\n\r\n"); ok(b" 0 sala" in s.recv(4096), "nada sobrou aberto")
print("Falhas", falhas); sys.exit(bool(falhas))
