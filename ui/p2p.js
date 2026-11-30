/* p2p.js — прямой канал между браузерами (WebRTC), БЕЗ сервера.
 *
 * Зачем: два (или несколько) человека соединяются напрямую — данные идут из браузера
 * в браузер; ни сервер проекта, ни вход не нужны. Рукопожатие передаётся вручную:
 * строкой-кодом (~300 знаков) или ссылкой с этим кодом в конце (#j=…). Сервер может быть
 * выключен: страница открывается с GitHub Pages или прямо из файла.
 *
 * ДВЕ РОЛИ
 *   хозяин (host)  — создаёт приглашение на каждого гостя, держит список участников,
 *                    пересылает сообщения между гостями (звезда: гость ↔ хозяин ↔ гость);
 *   гость (join)   — разбирает приглашение, отдаёт код-ответ, дальше живёт в комнате.
 *
 * БЫСТРЫЙ СТАРТ
 *   var room = P2P.host({ name: 'Стол' });
 *   var inv  = await room.invite();          // inv.code — отдать гостю (QR / ссылка / текст)
 *   var g    = await P2P.join(inv.code);     // у гостя: g.code — код-ответ
 *   var peer = await room.accept(g.code);    // у хозяина: гость вошёл
 *   room.send('всем привет');   peer.send('лично');   g.send('всем');
 *
 * СОБЫТИЯ
 *   хозяин: 'peer' (гость вошёл), 'leave' (вышел), 'message' {from,data,to,fast}, 'roster', 'closed'
 *   гость:  'open', 'closed', 'failed', 'message' {from,data,fast}, 'roster', 'track'
 *   у обоих: 'track' — пришёл звук/видео от собеседника (если включали)
 *
 * ЗВУК И ВИДЕО (по желанию): room.invite({ stream: stream }) и P2P.join(code, { stream: s }).
 * Тогда в коде едет полное описание соединения (код длиннее, ~700 знаков) — это нормально.
 *
 * ОГРАНИЧЕНИЯ (честно)
 *   * без TURN мобильный интернет (CGNAT) и строгий NAT могут не пропустить прямой путь —
 *     соединение не сложится; P2P.diagnose() объяснит причину (P2P.turn(...) добавляет ретранслятор);
 *   * звезда: что гость шлёт другому гостю, идёт через хозяина (один лишний прыжок);
 *   * код одноразовый: новое соединение — новое приглашение;
 *   * при обрыве связи рукопожатие нужно повторить (коды снова).
 *
 * ОШИБКИ: Error с полем .code ('not-code', 'bad-code', 'not-offer', 'not-answer',
 * 'no-invites', 'many-invites', 'timeout', 'no-rtc', 'no-unzip') и .message по-русски.
 */

(function (global) {
  'use strict';

  var TAG = 'P2P1.';              // метка формата кода: P2P1.<режим><данные>
  var CH_MSG = 'msg';             // надёжный канал (с повторами, по порядку)
  var CH_FAST = 'fast';           // быстрый: без повторов и без порядка (игры)
  var T_OPEN = 20000;             // сколько ждём открытия канала после обмена кодами
  var T_HI = 8000;                // сколько ждём «здравствуй» от гостя
  var PING = 5000;                // пульс, чтобы NAT не забыл про нас

  // вместимость QR (байты, уровень исправления M): версия → сколько влезает
  var QRCAP = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412,
    450, 504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370,
    1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331];

  // настройки сети: меняются через P2P.setIce / P2P.turn
  var ice = {
    servers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' }
    ],
    gather: 4000,                 // сколько ждём сбора адресов перед выпуском кода
    udpOnly: true,                // в код кладём только UDP: TCP-кандидаты почти не нужны
    policy: 'all'                 // 'relay' — ходить только через TURN
  };
  var conf = { name: '', page: '' };

  /* ------------------------------------------------------------------ мелочи */

  function rid(n) {
    var s = '', i, a;
    n = n || 8;
    if (global.crypto && crypto.getRandomValues) {
      a = new Uint8Array(Math.ceil(n / 2));
      crypto.getRandomValues(a);
      for (i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    } else {
      for (i = 0; i < n; i++) s += ((Math.random() * 16) | 0).toString(16);
    }
    return s.slice(0, n);
  }

  function fail(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  function emitter(obj) {
    var h = {};
    obj.on = function (ev, fn) { (h[ev] = h[ev] || []).push(fn); return obj; };
    obj.off = function (ev, fn) {
      var l = h[ev] || [], i = l.indexOf(fn);
      if (i >= 0) l.splice(i, 1);
      return obj;
    };
    obj.emit = function (ev, a) {
      var l = (h[ev] || []).slice(), i;
      for (i = 0; i < l.length; i++) {
        try { l[i](a); } catch (e) { if (global.console) console.error('p2p: обработчик ' + ev, e); }
      }
      return obj;
    };
    return obj;
  }

  /* ------------------------------------------------------ код: base64 и сжатие */

  function b64enc(bytes) {
    var s = '', i, CH = 0x8000;
    for (i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64dec(str) {
    var s = String(str).replace(/-/g, '+').replace(/_/g, '/'), b, i, u;
    while (s.length % 4) s += '=';
    b = atob(s);
    u = new Uint8Array(b.length);
    for (i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    return u;
  }

  // прокачать байты через поток сжатия/разжатия
  function pump(bytes, stream) {
    var w = stream.writable.getWriter();
    w.write(bytes);
    w.close();
    return new Response(stream.readable).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  function zipTry(bytes, format) {
    if (!global.CompressionStream) return Promise.resolve(null);
    try {
      return pump(bytes, new CompressionStream(format)).then(null, function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function unzip(bytes, format) {
    if (!global.DecompressionStream) return Promise.reject(fail('no-unzip', 'браузер не умеет распаковывать такие коды'));
    return pump(bytes, new DecompressionStream(format));
  }

  // объект → строка-код
  function pack(obj) {
    var bytes = new TextEncoder().encode(JSON.stringify(obj));
    return zipTry(bytes, 'deflate-raw').then(function (z) {
      if (z && z.length < bytes.length) return TAG + 'r' + b64enc(z);
      return zipTry(bytes, 'deflate').then(function (z2) {
        if (z2 && z2.length < bytes.length) return TAG + 'z' + b64enc(z2);
        return TAG + 'n' + b64enc(bytes);            // без сжатия (старые браузеры)
      });
    });
  }

  // строка-код (или ссылка с #j=код) → объект
  function unpack(code) {
    var s = String(code == null ? '' : code).replace(/\s+/g, ''), m, i, mode, bytes, p;
    m = s.match(/[#?&]j=([^&]+)/);
    if (m) s = m[1];
    i = s.indexOf(TAG);
    if (i < 0) return Promise.reject(fail('not-code', 'это не код: в нём нет начала ' + TAG));
    s = s.slice(i);
    mode = s.charAt(TAG.length);
    try {
      bytes = b64dec(s.slice(TAG.length + 1));
    } catch (e) {
      return Promise.reject(fail('bad-code', 'код повреждён — скопируйте его целиком'));
    }
    if (mode === 'n') p = Promise.resolve(bytes);
    else if (mode === 'r') p = unzip(bytes, 'deflate-raw');
    else if (mode === 'z') p = unzip(bytes, 'deflate');
    else return Promise.reject(fail('bad-code', 'неизвестный формат кода (' + mode + ')'));
    return p.then(function (u) { return JSON.parse(new TextDecoder().decode(u)); });
  }

  /* -------------------------------------------------- описание соединения (SDP) */

  // строка кандидата без балласта: generation, network-cost, network-id не нужны
  function candTrim(s) {
    var p = String(s).split(' ').filter(function (x) { return x !== ''; }), out, i;
    if (p.length < 8) return '';
    if (ice.udpOnly && p[2] !== 'udp') return '';
    out = [p[0], p[1], p[2], p[3], p[4], p[5], 'typ', p[7]];
    for (i = 8; i < p.length - 1; i++) {
      if (p[i] === 'raddr' || p[i] === 'rport') out.push(p[i], p[i + 1]);
    }
    if ((p[7] === 'srflx' || p[7] === 'prflx') && out.indexOf('raddr') < 0) {
      out.push('raddr', '0.0.0.0', 'rport', '0');     // так же делает Chrome
    }
    return out.join(' ');
  }

  // SDP → короткое описание; null — если в нём есть звук/видео (тогда везём его целиком)
  function sdpMini(sdp) {
    var L = String(sdp).split(/\r?\n/), ms = 0, o = { c: [] }, i, l, m;
    for (i = 0; i < L.length; i++) {
      l = L[i];
      if (/^m=/.test(l)) { ms++; if (!/^m=application/.test(l)) return null; continue; }
      if ((m = l.match(/^a=ice-ufrag:(\S+)/))) o.u = m[1];
      else if ((m = l.match(/^a=ice-pwd:(\S+)/))) o.p = m[1];
      else if ((m = l.match(/^a=fingerprint:sha-256 (\S+)/))) o.f = m[1].replace(/:/g, '');
      else if ((m = l.match(/^a=setup:(\S+)/))) o.s = m[1];
      else if ((m = l.match(/^a=mid:(\S+)/))) o.mid = m[1];
      else if ((m = l.match(/^a=candidate:(\S.*)$/))) { m = candTrim(m[1]); if (m) o.c.push(m); }
    }
    if (ms !== 1 || !o.u || !o.p || !o.f) return null;
    return o;
  }

  // короткое описание → SDP (канал данных одной строкой m=application)
  function miniSdp(o) {
    var mid = o.mid || '0', out = [
      'v=0',
      'o=- ' + (Date.now() * 1000 + Math.floor(Math.random() * 1000)) + ' 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE ' + mid,
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0'
    ], i;
    for (i = 0; i < (o.c || []).length; i++) out.push('a=candidate:' + o.c[i]);
    out.push(
      'a=ice-ufrag:' + o.u,
      'a=ice-pwd:' + o.p,
      'a=fingerprint:sha-256 ' + String(o.f).replace(/(.{2})(?!$)/g, '$1:'),
      'a=setup:' + (o.s || 'actpass'),
      'a=mid:' + mid,
      'a=sctp-port:5000',
      'a=max-message-size:262144',
      ''
    );
    return out.join('\r\n');
  }

  function payload(type, sdp, extra) {
    var o = sdpMini(sdp) || { r: String(sdp) }, k;
    o.t = type;
    if (extra) for (k in extra) if (extra[k] != null) o[k] = extra[k];
    return o;
  }

  function payloadSdp(o) { return o.r ? o.r : miniSdp(o); }

  /* ----------------------------------------------------------- одно соединение */

  function Link() {
    this.pc = null;
    this.msg = null;
    this.fast = null;
    this.queue = [];
    this.opened = false;
    this.state = 'new';
    this.inviteId = '';
    this.handlers = {};
    emitter(this);
  }

  Link.prototype.build = function () {
    var self = this, pc;
    if (this.pc) return this;
    if (!global.RTCPeerConnection) throw fail('no-rtc', 'браузер не умеет WebRTC');
    pc = this.pc = new RTCPeerConnection({
      iceServers: ice.servers,
      iceCandidatePoolSize: 0,
      bundlePolicy: 'max-bundle',
      iceTransportPolicy: ice.policy
    });
    pc.onconnectionstatechange = function () {
      var st = pc.connectionState;
      self.state = st;
      self.emit('state', st);
      if (st === 'connected') self.emit('connected', self);
      else if (st === 'failed') self.emit('failed', st);
      else if (st === 'closed') self.emit('closed', st);
    };
    pc.ondatachannel = function (e) { self.wire(e.channel); };
    pc.ontrack = function (e) {
      self.emit('track', { stream: (e.streams && e.streams[0]) || null, track: e.track });
    };
    return this;
  };

  Link.prototype.wire = function (dc) {
    var self = this, fast = dc.label === CH_FAST;
    if (fast) this.fast = dc; else this.msg = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = function () {
      if (self.opened) return;
      self.opened = true;
      self.flush();
      self.emit('open', self);
    };
    dc.onclose = function () { self.emit('closed', 'канал закрыт'); };
    dc.onmessage = function (e) {
      var v = e.data, p;
      if (typeof v === 'string') {
        try { p = JSON.parse(v); } catch (err) { p = { t: 'd', v: v }; }
      } else {
        p = { t: 'd', v: v };
      }
      self.emit(fast ? 'fast' : 'packet', p);
    };
    return this;
  };

  // звук/видео: свой поток (до предложения/ответа)
  Link.prototype.addStream = function (stream) {
    var i, tr = stream && stream.getTracks ? stream.getTracks() : [];
    for (i = 0; i < tr.length; i++) this.pc.addTrack(tr[i], stream);
    return this;
  };

  // звук/видео без своего потока: только приём (или приём-передача, когда свой появится)
  Link.prototype.addKinds = function (kinds) {
    var i;
    for (i = 0; i < (kinds || []).length; i++) this.pc.addTransceiver(kinds[i], { direction: 'sendrecv' });
    return this;
  };

  // ждать, пока соберутся адреса (без этого код неполный)
  Link.prototype.gather = function () {
    var pc = this.pc, ms = Math.max(500, ice.gather);
    if (!pc || pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise(function (res) {
      var done = false, tm;
      function fin() {
        if (done) return;
        done = true;
        clearTimeout(tm);
        pc.removeEventListener('icegatheringstatechange', ch);
        res();
      }
      function ch() { if (pc.iceGatheringState === 'complete') fin(); }
      tm = setTimeout(fin, ms);
      pc.addEventListener('icegatheringstatechange', ch);
    });
  };

  // хозяин: канал + предложение → код приглашения
  Link.prototype.offer = function (extra) {
    var self = this;
    this.build();
    this.wire(this.pc.createDataChannel(CH_MSG, { ordered: true }));
    this.wire(this.pc.createDataChannel(CH_FAST, { ordered: false, maxRetransmits: 0 }));
    return this.pc.createOffer()
      .then(function (o) { return self.pc.setLocalDescription(o); })
      .then(function () { return self.gather(); })
      .then(function () { return pack(payload('offer', self.pc.localDescription.sdp, extra)); });
  };

  // гость: предложение → код ответа (само соединение ещё не открыто)
  Link.prototype.answer = function (remote, extra) {
    var self = this;
    this.build();
    return this.pc.setRemoteDescription({ type: 'offer', sdp: payloadSdp(remote) })
      .then(function () { return self.pc.createAnswer(); })
      .then(function (a) { return self.pc.setLocalDescription(a); })
      .then(function () { return self.gather(); })
      .then(function () { return pack(payload('answer', self.pc.localDescription.sdp, extra)); });
  };

  // хозяин: принять код ответа гостя
  Link.prototype.accept = function (remote) {
    return this.pc.setRemoteDescription({ type: 'answer', sdp: payloadSdp(remote) });
  };

  Link.prototype.send = function (pkt, fast) {
    var dc = fast ? this.fast : this.msg;
    if (!dc || dc.readyState !== 'open') {
      if (!fast && this.queue.length < 512) this.queue.push(pkt);
      return false;
    }
    try { dc.send(JSON.stringify(pkt)); return true; } catch (e) { return false; }
  };

  Link.prototype.flush = function () {
    var q = this.queue, i;
    this.queue = [];
    for (i = 0; i < q.length; i++) this.send(q[i], false);
  };

  Link.prototype.close = function () {
    try { if (this.msg) this.msg.close(); } catch (e) {}
    try { if (this.fast) this.fast.close(); } catch (e) {}
    try { if (this.pc) this.pc.close(); } catch (e) {}
    this.state = 'closed';
    return this;
  };

  /* ------------------------------------------------------------------ комната */

  // хозяин: приглашения, список гостей, пересылка сообщений
  function Host(o) {
    o = o || {};
    this.host = true;
    this.id = 'host';
    this.name = o.name || conf.name || ('host-' + rid(4));
    this.peers = [];
    this.members = [];
    this.invites = {};
    this.handlers = {};
    this.closed = false;
    this.timer = setInterval(this.tick.bind(this), PING);
    emitter(this);
  }

  Host.prototype.tick = function () {
    var i;
    for (i = 0; i < this.peers.length; i++) this.peers[i].link.send({ t: 'p' }, false);
  };

  // новое приглашение: Promise<Invite>; o = { stream, av:[ 'audio','video' ] }
  Host.prototype.invite = function (o) {
    var self = this, link = new Link(), id = rid(8), inv;
    o = o || {};
    inv = emitter({
      id: id,
      code: '',
      link: link,
      room: this,
      createdAt: Date.now(),
      accept: function (code) { return self.accept(code, inv); },
      cancel: function () { delete self.invites[id]; link.close(); }
    });
    this.invites[id] = inv;
    link.inviteId = id;
    this.watch(link, inv);
    if (o.stream || o.av) {                     // звук/видео: своё или хотя бы приём
      link.build();
      if (o.stream) link.addStream(o.stream);
      if (o.av) link.addKinds(o.av === true ? ['audio', 'video'] : o.av);
    }
    return link.offer({ i: id, n: this.name })
      .then(function (code) { inv.code = code; return inv; });
  };

  // принять код ответа: найдёт, к какому приглашению он относится
  Host.prototype.accept = function (code, inv) {
    var self = this;
    return unpack(code).then(function (o) {
      var keys;
      if (o.t !== 'answer') throw fail('not-answer', 'это не ответ, а код приглашения');
      inv = inv || self.invites[o.i || ''];
      if (!inv) {
        keys = Object.keys(self.invites);
        if (keys.length === 1) inv = self.invites[keys[0]];
        else if (!keys.length) throw fail('no-invites', 'нет ожидающих приглашений — создайте новое');
        else throw fail('many-invites', 'не понять, к какому приглашению этот ответ');
      }
      return inv.link.accept(o)
        .then(function () { return waitPeer(self, inv.link); })
        .then(function (peer) { delete self.invites[inv.id]; return peer; });
    });
  };

  function waitPeer(host, link) {
    return new Promise(function (res, rej) {
      var tm, done = false, i;
      function fin(p, e) {
        if (done) return;
        done = true;
        clearTimeout(tm);
        host.off('link-peer', onPeer);
        if (p) res(p); else rej(e);
      }
      function onPeer(p) { if (p.link === link) fin(p); }
      host.on('link-peer', onPeer);
      for (i = 0; i < host.peers.length; i++) if (host.peers[i].link === link) fin(host.peers[i]);
      tm = setTimeout(function () {
        fin(null, fail('timeout', 'канал не открылся за ' + Math.round(T_OPEN / 1000) + ' с — сеть не пропускает прямой путь'));
      }, T_OPEN);
    });
  }

  // обвязка соединения с гостем
  Host.prototype.watch = function (link, inv) {
    var self = this, peer = null, hi = null;

    link.on('packet', function (p) {
      if (!peer) {
        if (p.t !== 'hi') return;                     // до «здравствуй» ничего не слушаем
        clearTimeout(hi);
        peer = new Peer(self, link, String(p.i || rid(8)), String(p.n || 'guest'));
        self.peers.push(peer);
        self.emit('link-peer', peer);
        self.emit('peer', peer);
        self.roster();
        return;
      }
      if (p.t === 'd') {
        self.emit('message', { from: peer.id, data: p.v, to: p.to || '', fast: false, peer: peer });
        self.relay(peer, p, false);
      } else if (p.t === 'bye') {
        peer.close();
      }
    });
    link.on('fast', function (p) {
      if (peer && p.t === 'd') {
        self.emit('message', { from: peer.id, data: p.v, to: p.to || '', fast: true, peer: peer });
        self.relay(peer, p, true);
      }
    });
    link.on('track', function (e) { self.emit('track', { peer: peer, stream: e.stream, track: e.track }); });
    link.on('open', function () {
      hi = setTimeout(function () {
        if (!peer) { link.close(); delete self.invites[inv.id]; }
      }, T_HI);
    });
    link.on('closed', function () { if (peer) peer.close(); });
    link.on('failed', function () { if (peer) peer.close(); });
  };

  // переслать пакет гостя остальным (или одному адресату)
  Host.prototype.relay = function (from, p, fast) {
    var i, one = p.to ? String(p.to) : '', q = { t: 'd', v: p.v, f: from.id };
    if (one && one !== 'host' && one !== from.id) q.to = one;
    for (i = 0; i < this.peers.length; i++) {
      if (this.peers[i] === from) continue;
      if (one && one !== 'host' && this.peers[i].id !== one) continue;
      this.peers[i].link.send(q, fast);
    }
  };

  Host.prototype.roster = function () {
    var list = [{ i: 'host', n: this.name, h: 1 }], i;
    for (i = 0; i < this.peers.length; i++) list.push({ i: this.peers[i].id, n: this.peers[i].name, h: 0 });
    this.members = list;
    this.emit('roster', list);
    for (i = 0; i < this.peers.length; i++) this.peers[i].link.send({ t: 'ro', m: list }, false);
    return list;
  };

  Host.prototype.send = function (v) {
    var i;
    for (i = 0; i < this.peers.length; i++) this.peers[i].link.send({ t: 'd', v: v, f: 'host' }, false);
    return this;
  };

  Host.prototype.sendTo = function (id, v) {
    var i;
    for (i = 0; i < this.peers.length; i++) {
      if (this.peers[i].id === id) this.peers[i].link.send({ t: 'd', v: v, f: 'host' }, false);
    }
    return this;
  };

  Host.prototype.close = function () {
    var i, k;
    clearInterval(this.timer);
    for (i = 0; i < this.peers.length; i++) this.peers[i].link.send({ t: 'bye' }, false);
    for (i = 0; i < this.peers.length; i++) this.peers[i].link.close();
    for (k in this.invites) this.invites[k].link.close();
    this.peers = [];
    this.invites = {};
    this.closed = true;
    this.emit('closed');
    return this;
  };

  // гость со стороны хозяина
  function Peer(host, link, id, name) {
    this.room = host;
    this.link = link;
    this.id = id;
    this.name = name;
    this.since = Date.now();
    this.handlers = {};
    emitter(this);
  }
  Peer.prototype.send = function (v) { return this.link.send({ t: 'd', v: v, f: this.id }, false); };
  Peer.prototype.sendFast = function (v) { return this.link.send({ t: 'd', v: v, f: this.id }, true); };
  Peer.prototype.close = function () {
    var room = this.room, i = room.peers.indexOf(this);
    try { this.link.send({ t: 'bye' }, false); } catch (e) {}
    this.link.close();
    if (i >= 0) room.peers.splice(i, 1);
    if (this.link.inviteId) delete room.invites[this.link.inviteId];
    room.emit('leave', this);
    room.roster();
    return this;
  };

  // гость: своё соединение с хозяином
  function Member(link, o) {
    o = o || {};
    this.host = false;
    this.link = link;
    this.id = o.id || rid(8);
    this.name = o.name || conf.name || ('guest-' + this.id.slice(0, 4));
    this.code = '';
    this.inviteId = '';
    this.members = [];
    this.closed = false;
    this.handlers = {};
    emitter(this);
    this.bind();
  }

  Member.prototype.bind = function () {
    var self = this;
    this.link.on('open', function () {
      self.link.send({ t: 'hi', i: self.id, n: self.name }, false);
      self.emit('open', self);
    });
    this.link.on('packet', function (p) {
      if (p.t === 'd') self.emit('message', { from: p.f || 'host', data: p.v, fast: false });
      else if (p.t === 'ro') { self.members = p.m || []; self.emit('roster', self.members); }
      else if (p.t === 'bye') self.emit('closed', 'хозяин закрыл комнату');
    });
    this.link.on('fast', function (p) {
      if (p.t === 'd') self.emit('message', { from: p.f || 'host', data: p.v, fast: true });
    });
    this.link.on('track', function (e) { self.emit('track', { peer: 'host', stream: e.stream, track: e.track }); });
    this.link.on('closed', function (e) { self.emit('closed', e); });
    this.link.on('failed', function () { self.emit('failed', 'сеть разорвала канал'); });
  };

  Member.prototype.send = function (v) { return this.link.send({ t: 'd', v: v }, false); };
  Member.prototype.sendFast = function (v) { return this.link.send({ t: 'd', v: v }, true); };
  Member.prototype.sendTo = function (id, v) { return this.link.send({ t: 'd', v: v, to: id }, false); };
  Member.prototype.close = function () {
    try { this.link.send({ t: 'bye' }, false); } catch (e) {}
    this.link.close();
    this.closed = true;
    return this;
  };

  /* ------------------------------------------------------------ проверка сети */

  function diagnose(t) {
    var pc = t && t.pc ? t.pc : t;
    if (!pc || !pc.getStats) return Promise.resolve({ err: 'нет соединения' });
    return pc.getStats().then(function (st) {
      var d = { local: {}, remote: {}, pairs: [], ice: pc.iceConnectionState, conn: pc.connectionState };
      st.forEach(function (r) {
        var k, box;
        if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
          k = r.candidateType || '?';
          box = r.type === 'local-candidate' ? d.local : d.remote;
          box[k] = (box[k] || 0) + 1;
        } else if (r.type === 'candidate-pair' && (r.selected || r.state === 'succeeded')) {
          d.pairs.push({ state: r.state, nominated: !!r.nominated, bytes: r.bytesSent || 0 });
        }
      });
      d.hint = hintOf(d);
      return d;
    });
  }

  function hintOf(d) {
    if (d.pairs && d.pairs.length) return 'ok';
    if (!d.local || !Object.keys(d.local).length) return 'no-addresses';
    if (!d.local.srflx && !d.local.relay && !d.remote.srflx && !d.remote.relay) return 'no-stun';
    if (d.local.relay || d.remote.relay) return 'turn-failed';
    return 'cgnat';
  }

  // сколько знаков в коде и в какой QR он влезает
  function measure(code) {
    var n = String(code || '').length, v = 0, i;
    for (i = 1; i < QRCAP.length; i++) if (QRCAP[i] >= n) { v = i; break; }
    return { chars: n, qr: v, qrSize: v ? 17 + 4 * v : 0, fits: v > 0 };
  }

  /* ------------------------------------------------------------------- наружу */

  var P2P = {
    version: '1.1.0',
    TAG: TAG,
    Link: Link,

    // хозяин комнаты (и на двоих тоже: приглашений можно сделать сколько нужно)
    host: function (o) { return new Host(o); },

    // гость: разобрать приглашение и получить свой код-ответ
    join: function (code, o) {
      o = o || {};
      return unpack(code).then(function (remote) {
        var link, mem;
        if (remote.t !== 'offer') throw fail('not-offer', 'это не приглашение — нужен код хозяина комнаты');
        link = new Link();
        mem = new Member(link, o);
        mem.inviteId = remote.i || '';
        mem.hostName = remote.n || '';
        link.inviteId = mem.inviteId;
        if (o.stream || o.av) {
          link.build();
          if (o.stream) link.addStream(o.stream);
          if (o.av) link.addKinds(o.av === true ? ['audio', 'video'] : o.av);
        }
        return link.answer(remote, { i: mem.inviteId }).then(function (txt) {
          mem.code = txt;
          return Promise.resolve(mem);
        });
      });
    },

    // низкий уровень: одно соединение, два канала
    link: function () { return new Link(); },

    pack: pack,
    unpack: unpack,
    diagnose: diagnose,
    hint: hintOf,
    measure: measure,

    setIce: function (o) {
      if (!o) return { servers: ice.servers.slice(), gather: ice.gather, udpOnly: ice.udpOnly, policy: ice.policy };
      if (o.servers) ice.servers = o.servers.slice();
      if (o.gather) ice.gather = o.gather;
      if (o.udpOnly != null) ice.udpOnly = !!o.udpOnly;
      if (o.policy) ice.policy = o.policy;
      return P2P;
    },

    // ретранслятор для сетей, где прямой путь не проходит (мобильный интернет, строгий NAT)
    turn: function (urls, user, pass) {
      if (!urls) return ice.servers.filter(function (s) { return /^turns?:/.test(s.urls); });
      ice.servers.push({ urls: urls, username: user || '', credential: pass || '' });
      return P2P;
    },

    setName: function (n) { conf.name = String(n || ''); return P2P; },
    setPage: function (p) { conf.page = String(p || ''); return P2P; },

    // ссылка на страницу с кодом в конце — удобно отправить в мессенджере
    link_to: function (code, page) {
      var base = String(page || conf.page || (global.location && location.href) || '').split('#')[0];
      return base + '#j=' + code;
    },

    support: function () {
      return {
        rtc: !!global.RTCPeerConnection,
        zip: !!global.CompressionStream,
        unzip: !!global.DecompressionStream,
        media: !!(global.navigator && navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
      };
    }
  };

  global.P2P = P2P;
})(window);
