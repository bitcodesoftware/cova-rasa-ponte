// Ponte do Cova Rasa: cria salas e repassa mensagens. Quem calcula a partida é o jogo de quem abriu a sala.
// Um arquivo só, sem pacotes. Rode com: node ponte.js [porta]
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const VERSAO = 1;
const MAX_CONEXOES = 200;
const MAX_POR_IP = 60;               // folgado: algumas hospedagens mostram o mesmo endereço para todos
const MAX_SALAS = 40;
const MAX_CONVIDADOS = 8;
const MAX_CONVIDADO = 1024;          // maior mensagem que um convidado manda
const MAX_DONO = 262144;             // maior mensagem que o dono manda
const MAX_FILA = 1048576;            // saída acumulada antes de derrubar quem não acompanha
const FILA_VELHA = 49152;            // acima disso, estado novo espera a fila andar em vez de atrasar mais
const MENSAGENS_POR_SEGUNDO = 150;
const ESPERA = 15000;                // tempo para se apresentar
const PING = 10000;
const MORTE = 30000;

const conexoes = new Set();
const salas = new Map();
const segredo = crypto.randomBytes(32);
const chaveDe = (cod) => crypto.createHmac('sha256', segredo).update(cod).digest('hex');
const diz = (s) => console.log(new Date().toISOString().slice(11, 19), s);
const texto = (v) => (typeof v === 'string' ? v : '');

function quadro(d, tipo) {
  const n = d.length;
  let c;
  if (n < 126) c = Buffer.from([0x80 | tipo, n]);
  else if (n < 65536) { c = Buffer.alloc(4); c[0] = 0x80 | tipo; c[1] = 126; c.writeUInt16BE(n, 2); }
  else { c = Buffer.alloc(10); c[0] = 0x80 | tipo; c[1] = 127; c.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([c, d]);
}

class Conexao {
  constructor(socket, ip) {
    this.s = socket;
    this.ip = ip;
    this.entrada = Buffer.alloc(0);
    this.partes = [];
    this.tamPartes = 0;
    this.tipoPartes = 0;
    this.fechando = false;
    this.papel = '';                 // '', 'dono', 'convidado' ou 'recusado'
    this.sala = null;
    this.vaga = 0;
    this.nasceu = this.visto = this.pingou = Date.now();
    this.conta = 0;
    this.segundo = 0;
    conexoes.add(this);
    socket.setNoDelay(true);
    socket.setTimeout(0);
    socket.on('data', (b) => this.chegou(b));
    socket.on('error', () => this.largar());
    socket.on('end', () => this.largar());
    socket.on('close', () => this.largar());
  }

  // Recebe quadros já prontos: o estado é montado uma vez e serve para todos.
  escrever(q) {
    if (this.s.destroyed || this.s.writableEnded) return;
    this.s.write(q);
    if (this.s.writableLength > MAX_FILA) this.largar();
  }
  json(o) { this.escrever(quadro(Buffer.from(JSON.stringify(o)), 1)); }

  chegou(b) {
    if (this.fechando) return;
    this.visto = Date.now();
    this.entrada = this.entrada.length ? Buffer.concat([this.entrada, b]) : b;
    while (!this.fechando && this.proximo());
  }

  proximo() {
    const e = this.entrada;
    if (e.length < 2) return false;
    const fim = (e[0] & 128) !== 0;
    let tipo = e[0] & 15;
    let n = e[1] & 127;
    let p = 2;
    if (n === 126) { if (e.length < 4) return false; n = e.readUInt16BE(2); p = 4; }
    else if (n === 127) { if (e.length < 10) return false; n = Number(e.readBigUInt64BE(2)); p = 10; }
    // Cliente sempre mascara; quadro de controle é curto e inteiro.
    if (!(e[1] & 128) || (e[0] & 0x70) || (tipo >= 8 && (n > 125 || !fim))) { this.fechar(1002, 'Protocolo'); return false; }
    const max = this.papel === 'dono' ? MAX_DONO : MAX_CONVIDADO;
    if (n + (tipo < 8 ? this.tamPartes : 0) > max) { this.fechar(1009, 'Mensagem grande demais'); return false; }
    if (e.length < p + 4 + n) return false;
    let d = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) d[i] = e[p + 4 + i] ^ e[p + (i & 3)];
    this.entrada = e.subarray(p + 4 + n);
    if (tipo === 8) { this.fechar(n >= 2 ? d.readUInt16BE(0) : 1000, ''); return false; }
    if (tipo === 9) { this.escrever(quadro(d, 10)); return true; }
    if (tipo === 10) return true;
    if (tipo > 2 || (tipo === 0) !== (this.tipoPartes !== 0)) { this.fechar(1002, 'Protocolo'); return false; }
    if (tipo !== 0) this.tipoPartes = tipo;
    this.partes.push(d);
    this.tamPartes += n;
    if (this.partes.length > 64) { this.fechar(1008, 'Pedacos demais'); return false; }
    if (!fim) return true;
    if (this.partes.length > 1) d = Buffer.concat(this.partes);
    this.partes = [];
    this.tamPartes = this.tipoPartes = 0;
    const s = Math.floor(this.visto / 1000);
    if (s !== this.segundo) { this.segundo = s; this.conta = 0; }
    if (++this.conta > MENSAGENS_POR_SEGUNDO * (this.papel === 'dono' ? 6 : 1)) { this.fechar(1008, 'Mensagens demais'); return false; }
    if (this.papel === '') this.apresentar(d);
    else if (this.papel === 'dono') this.doDono(d);
    else if (this.papel === 'convidado') this.paraDono('M', d);
    return true;
  }

  // ---------- salas ----------
  // Da ponte para o dono: [letra][vaga][conteúdo]. E entrou, M mensagem, S saiu.
  paraDono(letra, d = Buffer.alloc(0)) {
    this.sala.dono.escrever(quadro(Buffer.concat([Buffer.from([letra.charCodeAt(0), this.vaga]), d]), 2));
  }

  apresentar(bruto) {
    let d = null;
    try { d = JSON.parse(bruto.toString('utf8')); } catch { /* cai em "Pedido desconhecido" */ }
    const tipo = d && typeof d === 'object' ? d.tipo : '';
    if (tipo === 'hospedar') {
      if (d.ponte !== VERSAO) return this.recusar('Atualize o jogo para criar salas nesta ponte.');
      // Voltando de uma queda, o dono pede o mesmo código. Se a conexão antiga ainda parece viva, só a chave toma o lugar.
      let cod = /^[0-9A-F]{6}$/.test(texto(d.codigo)) ? d.codigo : '';
      if (salas.has(cod)) {
        if (texto(d.chave) === chaveDe(cod)) salas.get(cod).dono.largar();
        else cod = '';
      }
      if (salas.size >= MAX_SALAS) return this.recusar('A ponte está cheia. Tente daqui a pouco.');
      while (cod === '' || salas.has(cod)) cod = crypto.randomBytes(3).toString('hex').toUpperCase();
      this.papel = 'dono';
      this.sala = { codigo: cod, dono: this, convidados: new Map(), proxima: 1 };
      salas.set(cod, this.sala);
      this.json({ tipo: 'hospedada', codigo: cod, chave: chaveDe(cod) });
      diz(`Sala aberta, total ${salas.size}`);
      return;
    }
    if (tipo === 'entrar' || tipo === 'retomar') {
      const s = salas.get(texto(d.codigo).toUpperCase());
      // Quem volta de uma queda insiste até o dono voltar também.
      if (!s && tipo === 'retomar') return this.fechar(4002, 'Sala sem conexao');
      if (!s) return this.recusar('Sala não encontrada.');
      if (s.convidados.size >= MAX_CONVIDADOS) return this.recusar('Sala cheia.');
      do { this.vaga = s.proxima; s.proxima = (this.vaga % 250) + 1; } while (s.convidados.has(this.vaga));
      this.papel = 'convidado';
      this.sala = s;
      s.convidados.set(this.vaga, this);
      this.paraDono('E');
      this.paraDono('M', bruto);
      return;
    }
    this.recusar('Pedido desconhecido.');
  }

  recusar(msg) {
    this.json({ tipo: 'erro', msg });
    // O jogo perde o que chega junto com o fechamento: primeiro a resposta, depois o adeus (rondar).
    this.papel = 'recusado';
    this.nasceu = Date.now();
  }

  // Do dono para a ponte: [quantos, +128 se pode ser descartado][vaga…][conteúdo].
  // Zero vagas: 'X'[vaga][código] derruba um convidado, 'P' só mostra que a sala está viva.
  doDono(d) {
    if (d.length < 2) return;
    const g = this.sala.convidados;
    const velho = (d[0] & 128) !== 0;
    const n = d[0] & 127;
    if (n === 0) {
      if (d[1] === 88 && d.length > 2) g.get(d[2])?.fechar(d.length > 4 ? d.readUInt16BE(3) : 1000, '');
      return;
    }
    if (d.length < 1 + n) return;
    const q = quadro(d.subarray(1 + n), 2);
    for (let i = 1; i <= n; i++) {
      const c = g.get(d[i]);
      if (c && !(velho && c.s.writableLength > FILA_VELHA)) c.escrever(q);
    }
  }

  sair(codigo) {
    const s = this.sala;
    if (!s) return;
    if (this.papel === 'convidado') {
      s.convidados.delete(this.vaga);
      if (salas.get(s.codigo) === s) this.paraDono('S', Buffer.from([codigo >> 8, codigo & 255]));
      this.sala = null;
      return;
    }
    this.sala = null;
    salas.delete(s.codigo);
    for (const g of [...s.convidados.values()]) {
      if (codigo === 1000) g.fechar(4001, 'Quem criou a sala saiu');
      else g.fechar(4002, 'Sala sem conexao');
    }
    diz(`Sala fechada, total ${salas.size}`);
  }

  fechar(codigo, motivo) {
    if (this.fechando) return;
    if (codigo < 1000 || codigo > 4999 || [1004, 1005, 1006, 1015].includes(codigo)) codigo = 1000;
    this.fechando = true;
    this.sair(codigo);
    this.escrever(quadro(Buffer.concat([Buffer.from([codigo >> 8, codigo & 255]), Buffer.from(motivo)]), 8));
    this.s.end();
    this.visto = Date.now();
  }

  largar() {
    if (!conexoes.delete(this)) return;
    this.fechando = true;
    this.sair(1006);
    this.s.destroy();
  }
}

const servidor = http.createServer((req, res) => {
  const corpo = `Cova Rasa: ponte ligada, ${salas.size} sala(s).\n`;
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(corpo), 'Cache-Control': 'no-store', Connection: 'close' });
  res.end(req.method === 'HEAD' ? '' : corpo);
});

servidor.on('upgrade', (req, socket, resto) => {
  socket.on('error', () => socket.destroy());
  const negar = (s) => socket.end(`HTTP/1.1 ${s}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  const chave = texto(req.headers['sec-websocket-key']);
  if (req.url.split('?')[0] !== '/ws') return negar('404 Not Found');
  if (texto(req.headers.upgrade).toLowerCase() !== 'websocket' || !chave) return negar('400 Bad Request');
  // Atrás da hospedagem, o endereço de verdade é o último que ela mesma anexou.
  const ip = texto(req.headers['x-forwarded-for']).split(',').pop().trim() || socket.remoteAddress;
  let iguais = 0;
  for (const c of conexoes) if (c.ip === ip) iguais++;
  if (conexoes.size >= MAX_CONEXOES || iguais >= MAX_POR_IP) return negar('429 Too Many Requests');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '
    + crypto.createHash('sha1').update(chave + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  const c = new Conexao(socket, ip);
  if (resto.length) c.chegou(resto);
});

setInterval(() => {
  const agora = Date.now();
  for (const c of conexoes) {
    if (c.fechando) { if (agora - c.visto > 5000) c.largar(); continue; }
    if (c.papel === '' && agora - c.nasceu > ESPERA) { c.largar(); continue; }
    if (c.papel === 'recusado' && agora - c.nasceu > 1500) { c.fechar(1000, ''); continue; }
    if (agora - c.visto > MORTE) { c.largar(); continue; }
    if (agora - c.pingou > PING) { c.pingou = agora; c.escrever(quadro(Buffer.alloc(0), 9)); }
  }
}, 1000);

for (const sinal of ['SIGTERM', 'SIGINT']) {
  process.on(sinal, () => {
    for (const c of [...conexoes]) c.fechar(1001, 'Ponte reiniciando');
    setTimeout(() => process.exit(0), 300);
  });
}

const porta = Number(process.argv[2] || process.env.PORT || 8080);
servidor.on('error', (e) => { console.error(`Não abri a porta ${porta}: ${e.message}`); process.exit(1); });
servidor.listen(porta, '0.0.0.0', () => diz(`Ponte ligada na porta ${porta}`));
