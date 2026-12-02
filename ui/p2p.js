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
 * ФАЙЛЫ (по желанию): у комнаты есть sendFile, у приёма — событие 'file-offer'.
 *   var tx = room.sendFile(file, { to: guestId });      // хозяин → гостю
 *   var tx = mem.sendFile(file);                        // гость → хозяину
 *   room.on('file-offer', function (rx) {               // пришло предложение файла
 *     rx.name, rx.size, rx.from;                        //   что, сколько, от кого
 *     rx.accept();                                      //   взять (спросит, куда писать)
 *     rx.decline();                                     //   или отказаться
 *   });
 * Файл идёт кусками по 64 КБ по своему каналу и НЕ читается в память целиком:
 * 2 ГБ проходят потоком. Своё у tx: sent, size, speed, state, cancel(); у rx: got,
 * size, speed, state, cancel() и события 'start', 'progress', 'done', 'fail',
 * 'decline', 'paused'. На приёме куски сразу уходят на диск (File System Access),
 * а в браузерах без него копятся в Blob и в конце отдаются ссылкой на скачивание.
 *
 * ПРОДОЛЖЕНИЕ: если связь оборвалась, приём не выбрасывается — он замирает
 * ('paused') с уже открытым файлом, и когда те же двое сойдутся снова и тот же файл
 * предложат заново (то же имя, размер и дата), приёмник отвечает «у меня уже есть N
 * байт» (в ответе fa едет back), а отправитель начинает с этого места. Пока окно
 * открыто — ничего не теряется; после перезагрузки страницы продолжения нет.
 *
 * Передача идёт по прямому пути: гость ↔ хозяин (гость гостю — не через третьего).
 *
 * КОРОТКИЙ КОД (когда сервер включён). Рукопожатие — это ~300 знаков на двоих, а на
 * пятерых уже нет. Если сервер проекта жив, страница говорит P2P.signal(адрес) — тогда
 * приглашение и ответ ходят через него, а человеку остаётся 6 знаков:
 *   хозяин: var inv = await room.invite();   // inv.short === 'AB23CD', гость ждёт сам
 *   гость:  var g  = await P2P.join('AB23CD');   // ответ уходит на сервер сам
 * Данные по-прежнему идут напрямую, мимо сервера: через него проходит только рукопожатие
 * (~3 КБ) и сразу забывается. Сервера нет — P2P.signal(''), и всё как раньше, кодами.
 *
 * ОГРАНИЧЕНИЯ (честно)
 *   * без TURN мобильный интернет (CGNAT) и строгий NAT могут не пропустить прямой путь —
 *     соединение не сложится; P2P.diagnose() объяснит причину (P2P.turn(...) добавляет ретранслятор);
 *   * звезда: что гость шлёт другому гостю, идёт через хозяина (один лишний прыжок);
 *   * код одноразовый: новое соединение — новое приглашение;
 *   * при обрыве связи рукопожатие нужно повторить (коды снова).
 *
 * ОШИБКИ: Error с полем .code ('not-code', 'bad-code', 'not-offer', 'not-answer',
 * 'no-invites', 'many-invites', 'timeout', 'no-rtc', 'no-unzip', 'no-room', 'no-signal')
 * и .message по-русски.
 */

(function (global) {
  'use strict';

  var TAG = 'P2P1.';              // метка формата кода: P2P1.<режим><данные>
  var CH_MSG = 'msg';             // надёжный канал (с повторами, по порядку)
  var CH_FAST = 'fast';           // быстрый: без повторов и без порядка (игры)
  var CH_FILE = 'file';           // файлы: надёжно и по порядку, двоичными кусками
  var T_OPEN = 20000;             // сколько ждём открытия канала после обмена кодами
  var T_HI = 8000;                // сколько ждём «здравствуй» от гостя
  var PING = 5000;                // пульс, чтобы NAT не забыл про нас

  // файлы: кусок, сколько держим в буфере канала, сколько ждём «принимаю»
  var XHEAD = 9;                  // вид (1) + номер передачи (4) + номер куска (4)
  var XCHUNK = 64 * 1024;         // SCTP пропускает до 256 КБ на сообщение
  var XHI = 4 * 1024 * 1024;      // больше этого в буфер канала не льём
  var XLO = 1 * 1024 * 1024;      // и ждём, пока он не спустится сюда
  var XWAIT = 120000;             // сколько ждём ответа на предложение файла
  var xid = 0;                    // номера передач
  var FRES = {};                  // что принято не до конца: ключ — имя|размер|дата, значение — Recv

  // подпись файла: одинаковый файл — одна подпись, даже в новом соединении
  function sigOf(p) {
    return String(p.n || '') + '|' + String(p.s || 0) + '|' + String(p.lm || 0) + '|' + String(p.m || '');
  }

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

  // сервер для короткого кода: адрес моста (пусто — коды передаются руками)
  var SIG = { url: '' };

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

  /* --------------------------------------------- короткий код через сервер */

  // код комнаты на сервере — 6 знаков без похожих друг на друга (как в signal.cs)
  function isRoomCode(c) {
    c = String(c || '').trim().toUpperCase();
    return c.length === 6 && /^[A-HJ-NP-Z2-9]{6}$/.test(c);
  }

  // запрос к серверу: обычный текст с JSON — так нет предварительного запроса браузера
  // (localhost.run рубит preflight, а с text/plain его не бывает)
  function sigCall(method, path, data, ms) {
    if (!SIG.url) return Promise.reject(fail('no-signal', 'сервер выключен — коды передаются руками'));
    var ctl = global.AbortController ? new global.AbortController() : null;
    var init = {
      method: method, cache: 'no-store', credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      signal: ctl ? ctl.signal : undefined
    };
    if (data) init.body = JSON.stringify(data);
    var req = global.fetch(SIG.url + path, init).then(function (r) {
      return r.text().then(function (t) {
        var j = {};
        try { j = JSON.parse(t || '{}'); } catch (e) { j = {}; }
        j.status = r.status;
        j.ok = r.status >= 200 && r.status < 300;
        return j;
      });
    }, function () { return { status: 0, ok: false }; });
    if (!ms) return req;
    return Promise.race([req, new Promise(function (res) {
      setTimeout(function () { res({ status: 0, ok: false, late: 1 }); }, ms);
    })]);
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
    this.file = null;
    this.xfer = null;              // счёт файлов (Xfer) — заводится вместе с каналом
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
    var self = this, fast = dc.label === CH_FAST, isFile = dc.label === CH_FILE;
    if (isFile) { this.file = dc; xferOf(this); }
    else if (fast) this.fast = dc;
    else this.msg = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = function () {
      if (self.opened) return;
      self.opened = true;
      self.flush();
      self.emit('open', self);
    };
    dc.onclose = function () { self.emit('closed', 'канал закрыт'); };
    dc.onmessage = function (e) {
      var v = e.data, p, c;
      if (isFile) {                                   // файлы: строки — служебные, байты — куски
        if (typeof v === 'string') {
          try { p = JSON.parse(v); } catch (err) { return; }
          self.emit('file-ctl', p);
        } else {
          c = chunkOf(v);
          if (c) self.emit('chunk', c);
        }
        return;
      }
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
    this.wire(this.pc.createDataChannel(CH_FILE, { ordered: true }));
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

  /* -------------------------------------------------------------------- файлы
   *
   * Третий канал (CH_FILE) — только под файлы: строки в нём служебные (JSON),
   * байты — куски файла с девятибайтным заголовком. Файл читается слайсами
   * по 64 КБ и никогда не лежит в памяти целиком: принимающая сторона сразу
   * пишет на диск. Канал держит не больше XHI байт, поэтому скорость подстраивается
   * под медленную сторону сама (bufferedAmount / bufferedamountlow).
   */

  // двоичное сообщение → кусок файла (без копирования байтов)
  function chunkOf(ab) {
    var u, v;
    if (!ab || ab.byteLength <= XHEAD) return null;
    u = new Uint8Array(ab);
    if (u[0] !== 1) return null;
    v = new DataView(ab);
    return { x: v.getUint32(1), i: v.getUint32(5), data: u.subarray(XHEAD) };
  }

  function xferOf(link) {
    return link.xfer || (link.xfer = new Xfer(link));
  }

  // счёт файлов одного соединения: что я отдаю (out) и что принимаю (inc)
  function Xfer(link) {
    var self = this;
    this.link = link;
    this.out = {};
    this.inc = {};
    link.on('file-ctl', function (p) { self.ctlIn(p); });
    link.on('chunk', function (c) { self.chunk(c); });
    link.on('closed', function () { self.pauseAll('closed'); });
    link.on('failed', function () { self.pauseAll('closed'); });
  }

  // соединение кончилось: отдачи — в ошибку, приёмы — на паузу (их можно продолжить)
  Xfer.prototype.pauseAll = function (why) {
    var k;
    for (k in this.out) this.fail(k, why || 'closed', false);
    for (k in this.inc) if (this.inc[k] && this.inc[k].state === 'run') this.inc[k].pause(why || 'closed');
  };

  // служебный пакет — по тому же каналу, что и куски
  Xfer.prototype.ctl = function (p) {
    var dc = this.link.file;
    if (!dc || dc.readyState !== 'open') return false;
    try { dc.send(JSON.stringify(p)); return true; } catch (e) { return false; }
  };

  Xfer.prototype.ctlIn = function (p) {
    var id = p.x, tx = this.out[id], rx = this.inc[id];
    if (p.t === 'fo') {                              // предлагают файл
      if (rx) return;
      rx = resumeOf(this, p);                        // тот же файл, часть уже принята
      if (!rx) { rx = new Recv(this, id, p); this.inc[id] = rx; }
      this.link.emit('file-offer', rx);
    } else if (p.t === 'fa') {                        // приняли — льём (с продолжения, если back)
      if (tx) this.run(tx, Number(p.back) || 0);
    } else if (p.t === 'fno') {                       // отказались
      if (tx) this.fail(id, 'declined', false);
    } else if (p.t === 'fd') {                        // всё дошло
      if (rx) rx.finish();
    } else if (p.t === 'fx') {                        // отменили
      if (tx) this.fail(id, p.w || 'cancelled', false);
      if (rx) rx.abort(p.w || 'cancelled');
    }
  };

  // то же самое имя, размер и дата и часть уже на диске — отдадим этот приём заново
  function resumeOf(xfer, p) {
    var rx = FRES[sigOf(p)], old, size = Number(p.s) || 0;
    if (!rx || !rx.sink || !rx.got || rx.got >= size) return null;
    old = rx.id;
    delete xfer.inc[old];                            // старый номер был из другого соединения
    rx.xfer = xfer;
    rx.id = p.x;
    rx.resume = 1;
    xfer.inc[p.x] = rx;
    return rx;
  }

  Xfer.prototype.chunk = function (c) {
    var rx = this.inc[c.x];
    if (rx) rx.push(c);
  };

  // закончить неудачей: сказать собеседнику (если tell) и забыть передачу
  Xfer.prototype.fail = function (id, why, tell) {
    var tx = this.out[id];
    if (tell !== false) this.ctl({ t: 'fx', x: id, w: why || '' });
    if (!tx) return;
    delete this.out[id];
    clearTimeout(tx.timer);
    tx.state = 'fail';
    tx.why = why || '';
    if (tx.onFail) tx.onFail(why || '');
  };

  // отдать файл: сперва предложение, льём только после «принимаю»
  Xfer.prototype.send = function (file, o) {
    var self = this, id = ++xid, tx;
    o = o || {};
    tx = {
      id: id, file: file, name: String(file.name || 'file'),
      size: Number(file.size) || 0, type: file.type || '',
      lm: Number(file.lastModified) || 0,
      peer: o.peer || null, sent: 0, back: 0, speed: 0, state: 'offer', why: '',
      onProgress: o.onProgress || null, onDone: o.onDone || null, onFail: o.onFail || null,
      cancel: function () { self.fail(id, 'cancelled'); }
    };
    this.out[id] = tx;
    this.ctl({ t: 'fo', x: id, n: tx.name, s: tx.size, m: tx.type, lm: tx.lm });
    tx.timer = setTimeout(function () { self.fail(id, 'no-answer', false); }, XWAIT);
    return tx;
  };

  // чтение и отправка кусков; from — сколько собеседник уже принял (продолжение)
  Xfer.prototype.run = function (tx, from) {
    var self = this, off = 0, seq = 0, last = 0, lastT = 0, started = 0, startOff = 0;
    if (tx.state !== 'offer') return;
    clearTimeout(tx.timer);
    off = Math.max(0, Math.min(Math.floor((Number(from) || 0) / XCHUNK) * XCHUNK, tx.size));
    seq = off / XCHUNK;
    startOff = off;
    tx.back = off;
    tx.sent = off;
    tx.state = 'run';
    started = Date.now();
    function step() {
      var dc = self.link.file, now;
      if (tx.state !== 'run') return;
      if (off >= tx.size) {                          // всё отдано
        self.ctl({ t: 'fd', x: tx.id });
        tx.state = 'done';
        tx.sent = tx.size;
        delete self.out[tx.id];
        if (tx.onProgress) tx.onProgress(tx);
        if (tx.onDone) tx.onDone(tx);
        return;
      }
      if (!dc || dc.readyState !== 'open') { self.fail(tx.id, 'closed'); return; }
      if (dc.bufferedAmountLowThreshold !== XLO) dc.bufferedAmountLowThreshold = XLO;
      if (dc.bufferedAmount > XHI) {                 // канал полон — ждём разгрузки
        dc.addEventListener('bufferedamountlow', function once() {
          dc.removeEventListener('bufferedamountlow', once);
          setTimeout(step, 0);
        });
        return;
      }
      tx.file.slice(off, Math.min(off + XCHUNK, tx.size)).arrayBuffer().then(function (ab) {
        if (tx.state !== 'run') return;
        if (!self.frame(tx.id, seq, ab)) { self.fail(tx.id, 'closed'); return; }
        seq++;
        off += ab.byteLength;
        tx.sent = off;
        now = Date.now();
        if (now - lastT > 250 && now - started > 400) {
          tx.speed = now > started ? (off - startOff) * 1000 / (now - started) : 0;
          last = off; lastT = now;
          if (tx.onProgress) tx.onProgress(tx);
        }
        step();
      }, function () { self.fail(tx.id, 'read'); });
    }
    step();
  };

  // кусок в канал: 9 байт заголовка + байты файла
  Xfer.prototype.frame = function (id, seq, buf) {
    var dc = this.link.file, u, v;
    if (!dc || dc.readyState !== 'open') return false;
    u = new Uint8Array(XHEAD + buf.byteLength);
    v = new DataView(u.buffer);
    u[0] = 1;
    v.setUint32(1, id);
    v.setUint32(5, seq);
    u.set(new Uint8Array(buf), XHEAD);
    try { dc.send(u); return true; } catch (e) { return false; }
  };

  /* ------------------------------------------------------------- приём файла */

  function Recv(xfer, id, p) {
    this.xfer = xfer;
    this.id = id;
    this.name = String(p.n || 'file');
    this.size = Number(p.s) || 0;
    this.type = String(p.m || '');
    this.lm = Number(p.lm) || 0;
    this.sig = sigOf(p);                             // тот же файл узнаём по имени, размеру и дате
    this.from = String(p.f || '');
    this.fromName = '';
    this.got = 0;
    this.speed = 0;
    this.state = 'offer';
    this.resume = 0;
    this.why = '';
    this.url = '';
    this.sink = null;
    this.parts = null;
    this.chain = Promise.resolve();
    emitter(this);
  }

  // принять: сразу выбираем куда писать (окно выбора файла или память)
  Recv.prototype.accept = function (o) {
    var self = this;
    o = o || {};
    if (this.state === 'paused' && this.sink) {      // продолжаем: приёмник уже открыт
      this.state = 'run';
      this.speed = 0;
      this.last = this.got;
      this.lastT = Date.now();
      this.t0 = Date.now();
      this.xfer.ctl({ t: 'fa', x: this.id, back: this.got });
      this.emit('start', this);
      return Promise.resolve(this);
    }
    if (this.state !== 'offer') return Promise.resolve(this);
    this.state = 'open';
    return this.sinkFor(o).then(function () {
      self.state = 'run';
      self.t0 = Date.now();
      self.xfer.ctl({ t: 'fa', x: self.id, back: 0 });
      self.emit('start', self);
      return self;
    }, function (e) {
      self.state = 'offer';
      self.decline('nosink');
      throw e;
    });
  };

  // куда писать: выбранный файл на диске, свой приёмник или память браузера
  // (showSaveFilePicker вызывается сразу из нажатия — иначе браузер не даст окна)
  Recv.prototype.sinkFor = function (o) {
    var self = this;
    if (o.sink) { this.sink = o.sink; return Promise.resolve(); }
    if (global.showSaveFilePicker) {
      return global.showSaveFilePicker({ suggestedName: this.name }).then(function (h) {
        return h.createWritable();
      }).then(function (w) {
        self.sink = {
          file: 1,
          write: function (b) { return w.write(b); },
          close: function () { return w.close(); },
          abort: function () { try { return w.abort ? w.abort() : w.close(); } catch (e) {} }
        };
      });
    }
    this.parts = [];
    this.sink = {
      file: 0,
      write: function (b) { self.parts.push(b.slice ? new Blob([b]) : b); return Promise.resolve(); },
      close: function () { return Promise.resolve(); },
      abort: function () {}
    };
    return Promise.resolve();
  };

  // пришёл кусок: пишем по очереди, чтобы не набивать память
  Recv.prototype.push = function (c) {
    var self = this, now;
    if (this.state !== 'run') return;
    this.got += c.data.byteLength;
    this.chain = this.chain.then(function () { return self.sink.write(c.data); })
      .then(null, function () { self.abort('write'); });
    now = Date.now();
    if (now - (this.lastT || 0) > 250) {
      this.speed = this.lastT ? (this.got - (this.last || 0)) * 1000 / (now - this.lastT) : 0;
      this.last = this.got;
      this.lastT = now;
      this.emit('progress', this);
    }
  };

  // соединение оборвалось: не теряем принятое — ставим на паузу и помним в FRES
  Recv.prototype.pause = function (why) {
    if (this.state !== 'run') return this;
    this.state = 'paused';
    this.why = why || 'closed';
    this.speed = 0;
    FRES[this.sig] = this;
    this.emit('paused', this);
    return this;
  };

  // собеседник сказал, что всё отдал: дописываем, закрываем, отдаём ссылку
  Recv.prototype.finish = function () {
    var self = this;
    if (this.state !== 'run') return this;
    if (this.got < this.size) { this.pause('short'); return this; }
    this.chain = this.chain.then(function () { return self.sink.close(); })
      .then(function () {
        delete self.xfer.inc[self.id];
        delete FRES[self.sig];
        self.state = 'done';
        self.save();
        self.emit('done', self);
      }, function () { self.abort('write'); });
    return this;
  };

  // с диска файл уже лежит; из памяти — делаем ссылку на скачивание
  Recv.prototype.save = function () {
    var blob;
    if (!this.sink || this.sink.file) return this;
    blob = new Blob(this.parts || [], { type: this.type || 'application/octet-stream' });
    this.parts = null;
    if (blob.size) this.size = blob.size;
    this.url = URL.createObjectURL(blob);
    return this;
  };

  Recv.prototype.decline = function (why) {
    if (this.state !== 'offer') return this;
    this.state = 'no';
    delete this.xfer.inc[this.id];
    this.xfer.ctl({ t: 'fno', x: this.id, w: why || '' });
    this.emit('decline', why || '');
    return this;
  };

  Recv.prototype.cancel = function () {
    this.xfer.ctl({ t: 'fx', x: this.id, w: 'cancelled' });
    return this.abort('cancelled');
  };

  Recv.prototype.abort = function (why) {
    if (this.state === 'done' || this.state === 'fail') return this;
    this.state = 'fail';
    this.why = why || '';
    delete this.xfer.inc[this.id];
    delete FRES[this.sig];                              // отменили — продолжать не с чего
    try { if (this.sink && this.sink.abort) this.sink.abort(); } catch (e) {}
    this.emit('fail', this.why);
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
      .then(function (code) {
        inv.code = code;
        if (!SIG.url || o.manual) return inv;      // сервер выключен — коды руками
        return sigCall('POST', '/__sig/offer', { sdp: code }, 12000).then(function (r) {
          if (!r || !r.room) return inv;
          inv.short = String(r.room).toUpperCase();   // inv.room занято самой комнатой
          inv.quick = true;
          self.watchRoom(inv);                    // ответ гостя придёт сам
          return inv;
        }, function () { return inv; });
      });
  };

  // хозяин ждёт, когда гость пришлёт ответ через сервер, и сразу вводит его в дело
  Host.prototype.watchRoom = function (inv) {
    var self = this, stop = false;
    inv.stopRoom = function () { stop = true; };
    function again() {
      if (stop || self.closed || !inv.short) return Promise.resolve(null);
      return sigCall('GET', '/__sig/answer?room=' + encodeURIComponent(inv.short) + '&wait=20', null, 26000)
        .then(function (r) {
          if (r && r.status === 404) {            // комната ушла (сервер перезапустился)
            stop = true;
            self.emit('room-gone', inv);
            return null;
          }
          if (r && r.sdp) {
            stop = true;
            return self.accept(r.sdp, inv).then(function (peer) { return peer; }, function (e) {
              self.emit('room-fail', { inv: inv, err: e });
              return null;
            });
          }
          return again();
        }, function () { return again(); });
    }
    inv.pickup = again();
    return inv.pickup;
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
    link.on('file-offer', function (rx) {            // гость предлагает файл
      rx.from = peer ? peer.id : '';
      rx.fromName = peer ? peer.name : '';
      self.emit('file-offer', rx);
    });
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

  // файл гостю: to — id гостя; без to — единственному (или первому)
  Host.prototype.sendFile = function (file, o) {
    var peer = null, i;
    o = o || {};
    if (o.to) {
      for (i = 0; i < this.peers.length; i++) if (this.peers[i].id === o.to) peer = this.peers[i];
    } else {
      peer = this.peers[0] || null;
    }
    if (!peer) throw fail('no-peer', 'нет живого соединения с этим человеком');
    return peer.sendFile(file, o);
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
  Peer.prototype.sendFile = function (file, o) {
    o = o || {};
    o.peer = this.id;
    return xferOf(this.link).send(file, o);
  };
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
    this.link.on('file-offer', function (rx) {        // хозяин предлагает файл
      rx.from = 'host';
      rx.fromName = self.hostName || 'host';
      self.emit('file-offer', rx);
    });
    this.link.on('closed', function (e) { self.emit('closed', e); });
    this.link.on('failed', function () { self.emit('failed', 'сеть разорвала канал'); });
  };

  Member.prototype.send = function (v) { return this.link.send({ t: 'd', v: v }, false); };
  Member.prototype.sendFast = function (v) { return this.link.send({ t: 'd', v: v }, true); };
  Member.prototype.sendTo = function (id, v) { return this.link.send({ t: 'd', v: v, to: id }, false); };
  Member.prototype.sendFile = function (file, o) {
    o = o || {};
    o.peer = 'host';
    return xferOf(this.link).send(file, o);
  };
  Member.prototype.close = function () {
    try { this.link.send({ t: 'bye' }, false); } catch (e) {}
    this.link.close();
    this.closed = true;
    return this;
  };

  // гость: долгий код приглашения → код-ответ (одно соединение на одну попытку)
  function joinCode(code, o) {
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
  }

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
    version: '1.3.1',
    TAG: TAG,
    Link: Link,

    // хозяин комнаты (и на двоих тоже: приглашений можно сделать сколько нужно)
    host: function (o) { return new Host(o); },

    // гость: разобрать приглашение и получить свой код-ответ.
    // Вместо длинного кода можно дать короткий код комнаты (6 знаков) — тогда
    // приглашение и ответ ходят через сервер, если он включён (P2P.signal).
    join: function (code, o) {
      var c = String(code || '').trim();
      if (!SIG.url || !isRoomCode(c)) return joinCode(c, o);
      return sigCall('GET', '/__sig/offer?room=' + encodeURIComponent(c.toUpperCase()), null, 20000)
        .then(function (r) {
          if (!r || !r.sdp) throw fail('no-room', 'комната ' + c.toUpperCase() + ' не нашлась — хозяин закрыл страницу или код устарел');
          return joinCode(r.sdp, o).then(function (mem) {
            mem.short = c.toUpperCase();
            mem.posted = sigCall('POST', '/__sig/answer', { room: mem.short, sdp: mem.code }, 20000);
            mem.posted.then(function (x) {
              if (x && x.status === 409) mem.emit('busy');   // в эту комнату уже вошли
            }, function () {});
            return mem;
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

    // сервер для короткого кода: адрес моста или '' — тогда только коды руками
    signal: function (url) {
      if (url === undefined) return SIG.url;
      SIG.url = String(url || '').replace(/\/+$/, '');
      return P2P;
    },

    // ссылка на страницу с кодом в конце — удобно отправить в мессенджере
    // (короткий код комнаты — #r=…, длинное приглашение — #j=…)
    link_to: function (code, page) {
      var base = String(page || conf.page || (global.location && location.href) || '').split('#')[0];
      var c = String(code || '').trim();
      return base + (isRoomCode(c) ? '#r=' : '#j=') + c;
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
