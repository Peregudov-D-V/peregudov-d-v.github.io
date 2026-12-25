/* ui.js — ОБЩИЙ ШАБЛОН СТРАНИЦ проекта: шапка (главная · тема · язык · аккаунт),
 * тема (тёмная/светлая/системная), язык и таблица надписей.
 *
 * ЛЕЖИТ ОДИН РАЗ — в репозитории главной страницы:
 *     site\ui\ui.js  →  https://peregudov-d-v.github.io/ui/ui.js
 * Его подключают ВСЕ страницы: главная (/), вход (/accounts/), аккаунт (/account/),
 * чат (/AI-Human-Messenger/), админка, мини-приложения и страница ошибки (/mini-apps/404.html).
 * Поэтому правка этого файла меняет вид всех страниц сразу. Второго экземпляра быть не должно —
 * раньше theme.js лежал в трёх репозиториях, и кнопки успели разойтись.
 *
 * ЧТО ДЕЛАЕТ
 *   * тема: атрибут data-theme на <html> (dark/light), auto разрешается через
 *     prefers-color-scheme; палитра страницы — её собственные переменные CSS;
 *   * язык: список в шапке, показывает две буквы (en, ru, …); словарь — столбцы в strings.tsv,
 *     сколько столбцов, столько языков в списке (новый язык = новый столбец, код не меняется);
 *     основной язык сайта — русский (DEF_LANG): его текст лежит прямо в разметке страниц, а если
 *     человек ничего не выбирал, берётся язык браузера, если такой столбец есть в таблице
 *     (незнакомый язык — английский, робот без языка — основной);
 *   * надписи страницы помечены ключами: data-i18n / data-i18n-ph / data-i18n-title /
 *     data-i18n-aria, в коде — t('ключ', 'запасной текст'); если таблица не загрузилась,
 *     виден текст из файла страницы (основной язык), а не ключи;
 *   * шапка: логотип-ссылка на главную, значки темы и языка, имя вошедшего (или «Войти»);
 *   * подвал: GitHub, изменения (сразу на последнее), вход или аккаунт, авторство
 *     и версия с датой последнего изменения того под-сайта, на странице которого он стоит
 *     (мини-приложение — его app.json, остальное — /site.json) — один на весь сайт;
 *   * выбор хранится в localStorage (ui.theme, ui.lang) и на сервере (data\users\<id>\prefs.json,
 *     маршруты GET|POST /__prefs) — серверные значения главнее кеша.
 *
 * КАК ПОДКЛЮЧИТЬ СТРАНИЦУ (в <head>, ДО своих стилей и разметки)
 *     <script src="/ui/ui.js" data-i18n="/путь/к/strings.tsv"></script>
 *   и в разметке, там где нужна шапка:
 *     <div class="uibar" data-ui="bar"></div>
 *   там, где нужен подвал сайта (в конце содержимого страницы):
 *     <div data-ui="foot"></div>
 *   когда страница нашла сервер и токен:
 *     UI.sync(адрес, токен)
 *
 * НАСТРОЙКИ НА ТЕГЕ <script> (все необязательны)
 *     data-i18n="/…/strings.tsv"   таблица надписей этой страницы (по умолчанию strings.tsv рядом)
 *     data-home="0"                не показывать логотип-ссылку на главную
 *     data-account="0"             не показывать кнопку аккаунта и строку входа в подвале
 *     data-foot="0"                не показывать подвал вовсе
 *     data-github="…"              адрес GitHub в подвале (по умолчанию — аккаунт проекта)
 *     data-home-href="/"           куда ведёт логотип
 *     data-account-href="/account/"  куда ведёт имя вошедшего
 *     data-signin-href="/accounts/"  куда ведёт «Войти»
 *     data-logo="/ui/logo.png"     какая картинка у логотипа (она же — значок вкладки:
 *                                  страницы без своего rel="icon" получают /favicon.png)
 *
 * НОВЫЙ ЭЛЕМЕНТ ШАБЛОНА (пусть будет на всех страницах)
 *     добавить функцию рядом с themeNode()/langNode() и вставить её в renderBar();
 *     если элемент нужен на одной странице, страница зовёт:
 *       UI.add({ icon:'…', text:t('ключ','…'), title:'…', href:'…', onClick:…, slot:'theme' })
 *
 * НАРУЖУ (window.UI)
 *     UI.theme() / UI.setTheme(v) / UI.resolved()   — тема
 *     UI.lang() / UI.langs() / UI.setLang(v)        — язык
 *     UI.t(ключ, запасной текст)                    — надпись
 *     UI.localize()                                 — перечитать разметку после правок DOM
 *     UI.refresh()                                  — перерисовать шапку (после входа/выхода)
 *     UI.foot()                                     — перерисовать подвал (после входа/выхода)
 *     UI.online(true|false|null)                    — точка «сервер отвечает» в кнопке аккаунта
 *     UI.sync(адрес, токен)                         — взять настройки человека с сервера
 *     UI.track(событие, {data, err})                — своё событие в телеметрию (UI.telemetry)
 *     UI.telemetry.off() / .on()                    — выключить/включить записи на устройстве
 *     UI.add({...})                                 — свой элемент в шапку
 *     UI.onChange / UI.onLang                       — свои обработчики (страница)
 *
 * САМОПРОВЕРКИ: tools\theme_test.js, tools\i18n_test.js
 */
(function () {
'use strict';

/* ---------- где лежит шаблон и что ему разрешено ---------- */
var CS = document.currentScript;
function cfg(n) { return (CS && CS.getAttribute && CS.getAttribute(n)) || ''; }
var SELF = (CS && CS.src) || '';
var BASE = SELF ? SELF.replace(/[?#].*$/, '').replace(/[^\/]*$/, '') : '/ui/';
var HOME = cfg('data-home-href') || 'https://peregudov-d-v.github.io/';
var LOGO = cfg('data-logo') || (BASE + 'logo.png');
var ACCP = cfg('data-account-href') || '/account/';
var SIGNP = cfg('data-signin-href') || '/accounts/';
var PAGE_TSV = cfg('data-i18n') || 'strings.tsv';
var SHARED_TSV = BASE + 'strings.tsv';
var NO_LOGO = cfg('data-home') === '0';
var NO_ACC = cfg('data-account') === '0';
var NO_FOOT = cfg('data-foot') === '0';
var GITHUB = cfg('data-github') || 'https://github.com/Peregudov-D-V';
var CHANGES = cfg('data-changes-href') || '/changes/';
// версия и дата последнего изменения СВОЕГО под-сайта (у каждого она своя):
// главная и её страницы — /site.json (его пишет publish_home.ps1),
// мини-приложение — app.json его папки (version, updated — паспорт приложения)
var SITE_JSON = cfg('data-version-href') || (BASE.replace(/ui\/$/, '') + 'site.json');

var THEMES = ['dark', 'light', 'auto'];
var KTH = 'ui.theme', KLG = 'ui.lang';
var TK = 'door.token', UK = 'door.user', KK = 'door.key';
// ОСНОВНОЙ язык сайта: на нём написан текст в разметке страниц и в нём же запасной
// столбец таблицы. Поисковик читает исходный HTML — поэтому разметка русская.
// Английский (и любой другой столбец) включается выбором в шапке или языком браузера.
var DEF_LANG = 'ru';
var SEL = '[data-ui="bar"],[data-ui="switch"]';
var FSEL = '[data-ui="foot"]';

var root = document.documentElement;
var mqL = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
var srv = { base: '', tok: '' };
var tbl = { langs: [], col: {}, rows: 0, ready: false, failed: false };
var appliedLang = '';
var online = null;            // null — неизвестно, true — сервер отвечает, false — нет
var extras = [];              // свои элементы страниц (UI.add)
var extras = [];              // свои элементы страниц (UI.add)
var siteVer = null;           // { version, updated:<мс>, dateOnly, name } своего под-сайта
var siteVerAsked = false;     // спрашивали один раз за загрузку страницы

/* ---------- мелочи ---------- */
function ls(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
function lss(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
function lsd(k) { try { localStorage.removeItem(k); } catch (e) {} }
function pick(v, list, def) {
  for (var i = 0; i < list.length; i++) if (list[i] === v) return v;
  return def;
}
function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
function hasClass(e, c) { return (' ' + (e.className || '') + ' ').indexOf(' ' + c + ' ') >= 0; }

/* ---------- тема ---------- */
function sysTheme() { return mqL && mqL.matches ? 'light' : 'dark'; }
function theme() { return pick(ls(KTH), THEMES, 'auto'); }
function resolved() { var v = theme(); return v === 'auto' ? sysTheme() : v; }

/* ---------- язык ---------- */
function sysLang() {
  var v = (navigator.languages && navigator.languages[0]) || navigator.language || '';
  return String(v).toLowerCase().slice(0, 2);
}
function allLangs() { return tbl.langs.length ? tbl.langs : [DEF_LANG]; }
function langNow() {
  var v = ls(KLG);
  if (!v || v === 'auto') return autoLang();
  return pick(v, allLangs(), DEF_LANG);
}
/* человек ничего не выбирал — смотрим язык браузера: если такой столбец есть в таблице,
   страница на нём; язык, которого нет в таблице, — английский (он понятнее гостю из-за
   рубежа); агент без языка (поисковый робот) — основной язык сайта */
function autoLang() {
  var s = sysLang();
  if (!s) return DEF_LANG;                        // агент без языка (робот) — основной язык
  if (s === DEF_LANG || tbl.langs.indexOf(s) >= 0) return s;   // язык браузера есть в таблице
  return pick('en', allLangs(), DEF_LANG);        // незнакомый — английский, если он есть
}
/* t('chat.send', 'Send') — надпись по ключу; без таблицы остаётся запасной текст из кода */
function t(key, fallback) {
  var c = tbl.col[langNow()];
  var v = c ? c[key] : null;
  if (v === undefined || v === null || v === '') v = null;
  if (v === null) { var e = tbl.col[DEF_LANG]; v = e ? e[key] : null; }
  if (v === undefined || v === null || v === '') v = null;
  return v !== null ? v : (fallback !== undefined && fallback !== null ? fallback : key);
}

/* ---------- применение темы и языка к странице ---------- */
function metaTheme() {
  var mc = document.querySelector('meta[name="theme-color"]');
  if (!mc) return;
  var c = '';
  try { c = window.getComputedStyle(root).getPropertyValue('--mtc'); } catch (e) {}
  c = String(c || '').replace(/\s+/g, '');
  if (c) mc.setAttribute('content', c);
}
function apply() {
  var th = resolved();
  if (root.getAttribute('data-theme') !== th) root.setAttribute('data-theme', th);
  root.setAttribute('data-theme-pref', theme());
  root.setAttribute('lang', langNow());
  metaTheme();
  paint();
}

/* ---------- таблицы надписей: общая шаблона + своя страницы ---------- */
function parseTable(text) {
  var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  var langs = [], col = {}, rows = 0, head = null, i, c;
  for (i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (!line || /^\s*#/.test(line)) continue;
    var cells = line.split('\t');
    if (!head) {
      head = cells;
      for (c = 1; c < cells.length; c++) langs.push(String(cells[c] || '').trim().toLowerCase());
      continue;
    }
    var key = (cells[0] || '').trim();
    if (!key) continue;
    rows++;
    for (c = 0; c < langs.length; c++) {
      var v = cells[c + 1];
      if (v === undefined || !langs[c]) continue;
      if (!col[langs[c]]) col[langs[c]] = {};
      col[langs[c]][key] = v.replace(/\\n/g, '\n');
    }
  }
  return { langs: langs, col: col, rows: rows };
}
function mergeTable(p) {
  if (!p || !p.rows) return false;
  var i, k;
  for (i = 0; i < p.langs.length; i++) {
    var lg = p.langs[i];
    if (!lg) continue;
    if (tbl.langs.indexOf(lg) < 0) tbl.langs.push(lg);
    if (!tbl.col[lg]) tbl.col[lg] = {};
    for (k in p.col[lg]) if (Object.prototype.hasOwnProperty.call(p.col[lg], k)) tbl.col[lg][k] = p.col[lg][k];
  }
  tbl.rows += p.rows;
  return true;
}
function fetchText(url) {
  if (!url || !window.fetch) return Promise.resolve('');
  return fetch(url, { cache: 'no-store' }).then(function (r) {
    return r.ok ? r.text() : '';
  }).catch(function () { return ''; });
}
function loadTables() {
  var jobs = [fetchText(SHARED_TSV)];
  if (PAGE_TSV && PAGE_TSV !== SHARED_TSV) jobs.push(fetchText(PAGE_TSV));
  Promise.all(jobs).then(function (txts) {
    var got = false, i;
    for (i = 0; i < txts.length; i++) if (mergeTable(parseTable(txts[i]))) got = true;
    if (!got) { tbl.failed = true; return; }
    tbl.ready = true;
    var cur = ls(KLG);
    if (cur && cur !== 'auto' && tbl.langs.indexOf(cur) < 0) lss(KLG, DEF_LANG);
    localize();
    mountBars();
    apply();
    if (UI.onLang) { try { UI.onLang(langNow()); } catch (e) {} }
  });
}

/* ---------- перевод разметки ---------- */
function isTablePath(k) { return /\.tsv$/i.test(String(k || '')); }
function localize() {
  // исходный текст разметки (основной язык) запоминаем при первом проходе: если таблица
  // не загрузилась, человек всё равно видит надписи, а не ключи
  function src(elm, attr, store) {
    if (!elm.getAttribute(store)) {
      var v = attr ? (elm.getAttribute(attr) || '') : (elm.textContent || '');
      elm.setAttribute(store, v.replace(/^\s+|\s+$/g, ''));
    }
    return elm.getAttribute(store);
  }
  var i, els;
  els = document.querySelectorAll('[data-i18n]');
  for (i = 0; i < els.length; i++) {
    var k = els[i].getAttribute('data-i18n');
    if (isTablePath(k) || els[i].tagName === 'SCRIPT') continue;   // на теге <script> это адрес таблицы
    var v = t(k, src(els[i], '', 'data-i18n-src'));
    if (els[i].textContent !== v) els[i].textContent = v;
  }
  els = document.querySelectorAll('[data-i18n-ph]');
  for (i = 0; i < els.length; i++)
    els[i].setAttribute('placeholder', t(els[i].getAttribute('data-i18n-ph'), src(els[i], 'placeholder', 'data-i18n-ph-src')));
  els = document.querySelectorAll('[data-i18n-title]');
  for (i = 0; i < els.length; i++)
    els[i].setAttribute('title', t(els[i].getAttribute('data-i18n-title'), src(els[i], 'title', 'data-i18n-title-src')));
  els = document.querySelectorAll('[data-i18n-aria]');
  for (i = 0; i < els.length; i++)
    els[i].setAttribute('aria-label', t(els[i].getAttribute('data-i18n-aria'), src(els[i], 'aria-label', 'data-i18n-aria-src')));
  var tt = document.querySelector('title[data-i18n]');
  if (tt && !isTablePath(tt.getAttribute('data-i18n')))
    document.title = t(tt.getAttribute('data-i18n'), tt.getAttribute('data-i18n-src') || document.title);
}

/* ---------- сервер: у человека настройки главнее кеша ---------- */
function getPrefs() {
  if (!srv.base || !srv.tok || !window.fetch) return Promise.resolve(null);
  return fetch(srv.base + '/__prefs', {
    cache: 'no-store',
    headers: { 'Authorization': 'Bearer ' + srv.tok }
  }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
}
function putPrefs() {
  if (!srv.base || !srv.tok || !window.fetch) return Promise.resolve(false);
  return fetch(srv.base + '/__prefs', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Authorization': 'Bearer ' + srv.tok, 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: theme(), lang: langNow() })
  }).then(function (r) { return !!r.ok; }).catch(function () { return false; });
}
function sync(base, tok) {
  if (!base || !tok) return Promise.resolve(false);
  srv.base = String(base).replace(/\/+$/, '');
  srv.tok = tok;
  telFlush();   // мост известен — можно отправить накопленные записи телеметрии
  return getPrefs().then(function (j) {
    if (!j || !j.ok) return false;
    if (j.set) {
      var th = pick(j.theme, THEMES, 'auto');
      var lg = pick(j.lang, allLangs(), '');
      if (th !== ls(KTH)) lss(KTH, th);
      if (lg && lg !== ls(KLG)) lss(KLG, lg);
      apply();
      // язык сервера другой — надписи в разметке надо собрать заново
      if (lg && lg !== appliedLang) { appliedLang = lg; location.reload(); }
      return true;
    }
    return putPrefs();
  });
}

/* ---------- выбор ---------- */
function setTheme(v) {
  lss(KTH, pick(v, THEMES, 'auto'));
  apply();
  putPrefs();
  if (UI.onChange) { try { UI.onChange({ theme: theme(), lang: langNow() }); } catch (e) {} }
}
function setLang(v) {
  if (!pick(v, allLangs(), '')) return;
  lss(KLG, v);
  putPrefs().then(function () { location.reload(); }, function () { location.reload(); });
}
function nextTheme() {
  var list = ['dark', 'light', 'auto'];             // тёмная → светлая → как в системе
  var i = list.indexOf(theme());
  setTheme(list[(i + 1) % list.length]);
}
function themeIcon(v) {
  if (v === 'light') return '\u2600\uFE0F';          // ☀️
  if (v === 'auto') return '\uD83C\uDF17';           // 🌗 — половина: как в системе
  return '\uD83C\uDF19';                             // 🌙
}
function themeName(v) { return t('ui.theme.' + v, v); }

/* ---------- шапка: сборка ---------- */
function signedIn() { return !!(ls(TK) || ls(KK)); }

function logoNode() {
  var a = el('a', 'ub-logo');
  a.href = HOME;
  a.setAttribute('rel', 'noopener');
  a.title = t('ui.home', 'Home page');
  a.setAttribute('aria-label', t('ui.home', 'Home page'));
  var img = document.createElement('img');
  img.src = LOGO;
  img.alt = '';
  img.width = 28;
  img.height = 28;
  a.appendChild(img);
  a.setAttribute('data-ub', 'logo');
  return a;
}

function accNode() {
  var a = el('a', 'ub-acc');
  a.setAttribute('data-ub', 'account');
  if (signedIn()) {
    a.href = ACCP;
    a.title = t('ui.account', 'Account');
    var d = el('i', 'ub-dot' + (online === true ? ' on' : online === false ? ' off' : ''));
    d.setAttribute('aria-hidden', 'true');
    a.appendChild(d);
    a.appendChild(el('span', 'nm', ls(UK) || t('ui.account', 'Account')));
  } else {
    a.className = 'ub-acc ub-in';
    a.href = SIGNP;
    a.title = t('ui.signin', 'Sign in');
    a.appendChild(el('span', 'nm', t('ui.signin', 'Sign in')));
  }
  return a;
}

function themeNode() {
  var b = el('button', 'ub-ico');
  b.type = 'button';
  b.setAttribute('data-ub', 'theme');
  b.onclick = nextTheme;
  paintTheme(b);
  return b;
}
function paintTheme(b) {
  if (!b) return;
  var v = theme();
  b.textContent = themeIcon(v);
  b.title = t('ui.theme', 'Theme') + ': ' + themeName(v);
  b.setAttribute('aria-label', b.title);
}

function langNode() {
  var s = el('select', 'ub-sel');
  s.setAttribute('data-ub', 'lang');
  s.title = t('ui.lang', 'Language');
  s.setAttribute('aria-label', t('ui.lang', 'Language'));
  var list = allLangs(), i;
  for (i = 0; i < list.length; i++) {
    var o = el('option', '', list[i]);
    o.value = list[i];
    o.title = t('lang.' + list[i], list[i].toUpperCase());
    s.appendChild(o);
  }
  s.value = langNow();
  s.onchange = function () { setLang(s.value); };
  return s;
}

function extraNode(it) {
  var n = it.href ? el('a', 'ub-btn') : el('button', 'ub-btn');
  if (it.href) { n.href = it.href; if (it.target) n.target = it.target; }
  else n.type = 'button';
  var ic = typeof it.icon === 'function' ? it.icon() : (it.icon || '');
  var tx = typeof it.text === 'function' ? it.text() : (it.text || '');
  n.textContent = ic && tx ? (ic + ' ' + tx) : (ic || tx || '?');
  var ttl = typeof it.title === 'function' ? it.title() : (it.title || '');
  if (ttl) { n.title = ttl; n.setAttribute('aria-label', ttl); }
  if (it.onClick) n.onclick = it.onClick;
  return n;
}

function slotNode(box, slot) {
  var i, kids = box.childNodes;
  for (i = 0; i < kids.length; i++)
    if (kids[i].nodeType === 1 && kids[i].getAttribute('data-ub') === slot) return kids[i];
  return null;
}

function renderBar(box) {
  if (!box) return;
  if (!hasClass(box, 'uibar')) box.className = (box.className ? box.className + ' ' : '') + 'uibar';
  box.innerHTML = '';
  var hideLogo = NO_LOGO || box.getAttribute('data-home') === '0';
  var hideAcc = NO_ACC || box.getAttribute('data-account') === '0';
  if (!hideLogo) box.appendChild(logoNode());
  box.appendChild(el('i', 'ub-grow'));
  box.appendChild(themeNode());
  box.appendChild(langNode());
  if (!hideAcc) box.appendChild(accNode());
  for (var i = 0; i < extras.length; i++) {
    var it = extras[i], node = extraNode(it), slot = it.slot || 'account';
    if (slot === 'end') box.appendChild(node);
    else {
      var anchor = slotNode(box, slot);
      if (anchor) box.insertBefore(node, anchor); else box.appendChild(node);
    }
  }
  box.setAttribute('data-ui-done', '1');
}

function mountBars() {
  var boxes = document.querySelectorAll(SEL), i;
  for (i = 0; i < boxes.length; i++) renderBar(boxes[i]);
  mountFeet();
}

/* ---------- подвал сайта: GitHub · изменения · вход/аккаунт · авторство · версия ----------
 * Один подвал на весь сайт: страница ставит только место —
 *     <div data-ui="foot"></div>
 * Содержимое собирается здесь, надписи — из таблицы шаблона (ui.*).
 * data-account="0" (на теге <script> или на самом месте) убирает строку входа:
 * на страницах входа и настроек она не нужна — там человек и так у формы.
 * В подписи — версия и дата последнего изменения СВОЕГО под-сайта:
 *   /mini-apps/apps/<id>/…  — app.json этого приложения (version, updated — только дата);
 *   остальные страницы      — /site.json (его publish_home.ps1 обновляет при каждой
 *                             публикации: version +1, updated — время с поясом).
 * Свой файл — data-version-href="…" на теге <script>.
 * Ссылка «Изменения» ведёт на последнее изменение ЭТОГО под-сайта в журнале:
 * /changes/#latest:site (главная), /changes/#latest:app:<id> (мини-приложение). */

/* чей под-сайт: мини-приложение (его app.json) или главная (/site.json);
   id — имя приложения — нужно ещё и ссылке «Изменения» (события этого под-сайта) */
function verSource() {
  var manual = cfg('data-version-href');
  if (manual) return { url: manual, kind: 'file', id: '' };
  var p = '';
  try { p = String(location.pathname || ''); } catch (e) {}
  var m = /^(.*\/mini-apps\/apps\/([A-Za-z0-9_-]+)\/)/.exec(p);
  if (m) return { url: m[1] + 'app.json', kind: 'app', id: m[2] };
  return { url: SITE_JSON, kind: 'site', id: '' };
}

/* время изменения словами языка страницы: «19.12.2026 01:50»; у приложений в паспорте
   только дата — тогда без часов */
function fmtWhen(ms, dateOnly) {
  if (!ms) return '';
  try {
    var o = dateOnly
      ? { year: 'numeric', month: '2-digit', day: '2-digit' }
      : { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };
    return String(new Date(ms).toLocaleString(langNow(), o)).replace(/,\s*/, ' ');
  } catch (e) { return ''; }
}

/* version + updated: у главной updated — ISO с временем, у app.json — обычно YYYY-MM-DD */
function verParse(j, kind) {
  if (!j || typeof j !== 'object') return null;
  var v = String(j.version || '').replace(/^\s+|\s+$/g, '');
  var u = String(j.updated || '').replace(/^\s+|\s+$/g, '');
  var ms = 0, dateOnly = false, d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(u)) {
    d = u.split('-');
    ms = new Date(+d[0], +d[1] - 1, +d[2]).getTime() || 0;
    dateOnly = true;
  } else {
    ms = Date.parse(u) || 0;
  }
  if (!v && !ms) return null;
  // имя приложения берём на обоих языках: язык страницы известен только после таблицы
  // надписей, а паспорт читается раньше — выбираем в footVer() при отрисовке
  var nm = '', nmRu = '';
  if (kind === 'app') {
    nm = String(j.name || '').replace(/^\s+|\s+$/g, '');
    nmRu = String(j.nameRu || '').replace(/^\s+|\s+$/g, '');
  }
  return { version: v, updated: ms, dateOnly: dateOnly, name: nm, nameRu: nmRu };
}

/* имя под-сайта на языке страницы (у главной его нет — только версия) */
function verName() {
  if (!siteVer) return '';
  return langNow() === 'ru' ? (siteVer.nameRu || siteVer.name || '') : (siteVer.name || siteVer.nameRu || '');
}

function loadSiteVer() {
  if (siteVerAsked || NO_FOOT || !window.fetch) return;
  siteVerAsked = true;
  var src = verSource();
  fetch(src.url, { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      var got = verParse(j, src.kind);
      if (!got) return;
      siteVer = got;
      mountFeet();   // перерисовать подвал уже с версией
    })
    .catch(function () {});
}

/* «· v1.0.1 · 19.12.2026 01:50» главной или «· Игровой движок v1.48.0 · 19.12.2026»
   приложения — в строке авторства; пока файл не прочитан — ничего */
function footVer() {
  if (!siteVer || (!siteVer.version && !siteVer.updated)) return null;
  var when = fmtWhen(siteVer.updated, siteVer.dateOnly);
  var nm = verName();
  var text = [], words = [];
  if (siteVer.version) {
    text.push((nm ? nm + ' ' : '') + 'v' + siteVer.version);
    words.push((nm ? nm + ' — ' : '') + t('ui.foot.ver', 'Version') + ' ' + siteVer.version);
  }
  if (when) {
    text.push(when);
    words.push(t('ui.foot.upd', 'Updated') + ' ' + when);
  }
  var s = el('span', 'uf-ver');
  s.setAttribute('data-ub', 'version');
  s.textContent = ' \u00B7 ' + text.join(' \u00B7 ');
  s.title = words.join(' \u00B7 ');
  return s;
}

function footGh() {
  var a = el('a', 'uf-a', 'GitHub: @Peregudov-D-V');
  a.href = GITHUB;
  a.target = '_blank';
  a.rel = 'noopener';
  a.setAttribute('data-ub', 'github');
  return a;
}

/* журнал изменений — общая страница сайта; ссылка сразу открывает последнее изменение
   ЭТОГО под-сайта: мини-приложение — события его папки (latest:app:<id>), главная — её
   (latest:site); сам журнал понимает эти метки в решётке адреса */
function footChg() {
  var a = el('a', 'uf-a', t('ui.changes', 'Changes'));
  var src = verSource();
  var h = src.kind === 'app' ? ('latest:app:' + src.id) : (src.kind === 'site' ? 'latest:site' : 'latest');
  a.href = String(CHANGES || '/changes/').replace(/#.*$/, '') + '#' + h;
  a.setAttribute('data-ub', 'changes');
  a.title = t('ui.changes.last', 'Changes: open the latest change of this site');
  return a;
}

/* вход или аккаунт — то же состояние, что у кнопки в шапке */
function footAcc() {
  var a = el('a', 'uf-a');
  a.setAttribute('data-ub', 'account');
  if (signedIn()) {
    // имя уже видно в шапке — в подвале не повторяем, только ссылка в настройки
    a.href = ACCP;
    a.textContent = t('ui.account', 'Account');
    a.title = t('ui.account', 'Account');
  } else {
    a.href = SIGNP;
    a.textContent = t('ui.foot.signin', 'Sign in to your account');
    a.title = t('ui.signin', 'Sign in');
  }
  return a;
}

function renderFoot(box) {
  if (!box) return;
  if (!hasClass(box, 'uifoot')) box.className = (box.className ? box.className + ' ' : '') + 'uifoot';
  box.innerHTML = '';
  var hideAcc = NO_ACC || box.getAttribute('data-account') === '0';
  var row = el('div', 'uf-row');
  row.appendChild(footGh());
  row.appendChild(el('span', 'uf-sep', '\u00B7'));
  row.appendChild(footChg());
  if (!hideAcc) {
    row.appendChild(el('span', 'uf-sep', '\u00B7'));
    row.appendChild(footAcc());
  }
  box.appendChild(row);
  var c = el('div', 'uf-copy');
  c.appendChild(document.createTextNode('\u00A9 ' + new Date().getFullYear() + ' ' + t('ui.foot.copy', 'Dmitry Peregudov')));
  var vn = footVer();
  if (vn) c.appendChild(vn);
  box.appendChild(c);
  box.setAttribute('data-ui-done', '1');
}

function mountFeet() {
  if (NO_FOOT) return;
  var boxes = document.querySelectorAll(FSEL), i, shown = false;
  for (i = 0; i < boxes.length; i++) {
    if (boxes[i].getAttribute('data-foot') === '0') { boxes[i].innerHTML = ''; continue; }
    renderFoot(boxes[i]);
    shown = true;
  }
  if (shown) loadSiteVer();   // версию спрашиваем один раз за загрузку страницы
}

/* обновление значений без пересборки: значок темы и выбранный язык */
function paint() {
  var boxes = document.querySelectorAll(SEL), i;
  for (i = 0; i < boxes.length; i++) {
    paintTheme(boxes[i].querySelector('[data-ub="theme"]'));
    var s = boxes[i].querySelector('[data-ub="lang"]');
    if (s && s.value !== langNow()) s.value = langNow();
  }
}

function setOnline(v) {
  var nv = (v === true || v === false) ? v : null;
  if (nv === online) return;      // страницы зовут часто — лишний перерисовки не надо
  online = nv;
  mountBars();
}

function add(item) {
  if (!item) return null;
  extras.push(item);
  mountBars();
  return item;
}

/* ---------- стили шаблона ---------- */
function injectCss() {
  if (document.getElementById('ui-css')) return;
  var l = document.createElement('link');
  l.id = 'ui-css';
  l.rel = 'stylesheet';
  l.href = BASE + 'ui.css';
  (document.head || document.getElementsByTagName('head')[0]).appendChild(l);
}

/* ---------- значок страницы (вкладка, закладки) ----------
 * Одна картинка на весь сайт: site\favicon.png = site\ui\logo.png (32 x 32).
 * Зовётся после разбора страницы: страница со своим значком (мини-приложения — icon.png)
 * остаётся при своём, остальные получают знак сайта. */
function injectIcon() {
  if (document.querySelector('link[rel~="icon"]')) return;
  var h = document.head || document.getElementsByTagName('head')[0];
  if (!h) return;
  var l = document.createElement('link');
  l.rel = 'icon';
  l.type = 'image/png';
  l.setAttribute('sizes', '32x32');
  l.href = '/favicon.png';          // знак сайта лежит в корне домена (site\favicon.png)
  h.appendChild(l);
}

/* ---------- старт ---------- */
injectCss();
apply();   // тема должна стоять до разбора CSS ниже по странице

document.addEventListener('DOMContentLoaded', function () {
  appliedLang = langNow();
  injectIcon();   // только теперь видно, объявила ли страница свой значок
  mountBars();
  localize();
  apply();
  loadTables();
  telTrack('load');   // заход на страницу: устройство, адрес, откуда пришли
});

/* система переключила тему — если выбрано «как в системе», меняемся следом */
function onSys() { if (theme() === 'auto') apply(); }
if (mqL) {
  if (mqL.addEventListener) mqL.addEventListener('change', onSys);
  else if (mqL.addListener) mqL.addListener(onSys);
}

/* ---------- мосты: где сейчас живёт сервер ----------
 * ОДИН код на все страницы. Раньше эти же сто строк были скопированы в чат, админку,
 * вход, настройки аккаунта, главную и мини-приложения — и правки расходились.
 *
 * Сервер держит ДВА разных туннеля (localhost.run и serveo) и пишет оба адреса в
 * status.json репозитория главной:
 *   connections: [{ url, host, created, checked }]     created / checked — ISO-дата
 * Страница замеряет ответ каждого адреса и берёт САМЫЙ БЫСТРЫЙ. При обрыве зовёт
 * fastest() снова — адреса перемеряются, и связь переключается на лучший живой.
 *
 *   var br = UI.bridges({ memKey: 'door.url' });
 *   br.fastest().then(function (b) { use(b.url); });   // {url, ms, ranked}
 *   br.list().then(function (l) { ... });              // [{url, created, checked, stale}]
 *   br.ping(url).then(function (ms) { ... });          // 0 — не ответил
 *   br.chosen();                                       // адрес, выбранный сейчас
 */
var BR_STALE = 60;        // минут: старше — адрес несвежий, в конец списка
var BR_TTL = 15000;       // мс: столько держим список, чтобы не дёргать GitHub на каждый чих
var BR_MAX = 6;           // больше стольких адресов за раз не замеряем

/* запрос с таймаутом в мс: возвращает {status, ok, json} и никогда не падает */
function brFetch(url, opt, ms) {
  opt = opt || {};
  var ctl = window.AbortController ? new AbortController() : null;
  var init = { cache: 'no-store', headers: opt.headers || {}, method: opt.method || 'GET', signal: ctl ? ctl.signal : undefined };
  if (opt.body !== undefined && opt.body !== null) init.body = opt.body;
  var q = fetch(url, init)
    .then(function (r) {
      return r.text().then(function (txt) {
        var j = {};
        try { j = JSON.parse(txt || '{}'); } catch (e) {}
        return { status: r.status, ok: r.ok, json: j };
      });
    })
    .catch(function () { return { status: 0, ok: false, json: {} }; });
  var t = new Promise(function (res) {
    setTimeout(function () { res({ status: 0, ok: false, json: {} }); }, ms || 6000);
  });
  return Promise.race([q, t]).then(function (r) {
    if (ctl) { try { ctl.abort(); } catch (e) {} }
    return r;
  });
}

function brB64(b64) {
  var bin = atob(String(b64).replace(/\s/g, ''));
  var n = bin.length, bytes = new Uint8Array(n), i;
  for (i = 0; i < n; i++) bytes[i] = bin.charCodeAt(i);
  if (window.TextDecoder) return new TextDecoder('utf-8').decode(bytes);
  var s = '';
  for (i = 0; i < n; i++) s += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(s));
}

/* ответ api.github.com — файл в base64 (и своё поле url, его не спутать с адресом сервера) */
function brStatus(r) {
  if (!r || !r.ok) return null;
  var j = r.json || {};
  if (typeof j.content === 'string' && j.encoding === 'base64') {
    try { j = JSON.parse(brB64(j.content)); } catch (e) { return null; }
  }
  return (j && (typeof j.url === 'string' || j.connections)) ? j : null;
}

/* статус → [{url, created, checked}]; старое поле url/updated тоже понимаем */
function brConns(j) {
  var out = [], arr = j && j.connections, i;
  if (Object.prototype.toString.call(arr) === '[object Array]') {
    for (i = 0; i < arr.length; i++) {
      var c = arr[i] || {};
      if (typeof c.url !== 'string' || !c.url) continue;
      out.push({
        url: c.url.replace(/\/+$/, ''),
        created: Date.parse(c.created || '') || 0,
        checked: Date.parse(c.checked || '') || 0
      });
    }
  }
  if (!out.length && j && typeof j.url === 'string' && j.url) {
    out.push({ url: j.url.replace(/\/+$/, ''), created: Date.parse(j.updated || '') || 0, checked: 0 });
  }
  return out;
}

function mkBridges(o) {
  o = o || {};
  var repo = o.repo || 'Peregudov-D-V/peregudov-d-v.github.io';
  var memKey = o.memKey || 'door.url';
  var staleMin = (o.staleMin === undefined) ? BR_STALE : o.staleMin;
  var localUrl = (o.local === undefined) ? '/status.json' : o.local;   // '' — не спрашивать
  var hi = o.pingPath || '/__door/hi';
  var hint = o.hint || null;      // функция → подсказка из адреса (?u=…)
  var ttl = (o.listTtl === undefined) ? BR_TTL : o.listTtl;
  var tPing = o.pingTimeout || 12000;   // холодный туннель (TLS через 30 кбит/с) дольше 6 с
  var inst = { cache: null, at: 0, url: '' };

  function hintUrl() {
    if (!hint) return '';
    var u = '';
    try { u = hint() || ''; } catch (e) { return ''; }
    return String(u).replace(/\/+$/, '');
  }

  /* все известные адреса: GitHub API, копия в Pages, raw, память устройства, подсказка */
  function list(force) {
    var now = Date.now();
    if (!force && inst.cache && (now - inst.at) < ttl) return Promise.resolve(inst.cache);
    var bust = '?v=' + now;
    var jobs = [brFetch('https://api.github.com/repos/' + repo + '/contents/status.json',
                        { headers: { 'Accept': 'application/vnd.github+json' } }, 7000)];
    if (localUrl) jobs.push(brFetch(localUrl + bust, null, 5000));
    jobs.push(brFetch('https://raw.githubusercontent.com/' + repo + '/main/status.json' + bust, null, 7000));
    return Promise.all(jobs).then(function (res) {
      var seen = {}, out = [], i, k, s;
      for (i = 0; i < res.length; i++) {
        var arr = brConns(brStatus(res[i]));
        for (k = 0; k < arr.length; k++) {
          s = arr[k].url;
          if (seen[s]) { if (arr[k].created > seen[s].created) seen[s].created = arr[k].created; continue; }
          seen[s] = arr[k];
        }
      }
      for (s in seen) if (Object.prototype.hasOwnProperty.call(seen, s)) out.push(seen[s]);
      var hn = hintUrl(), mem = ls(memKey);
      if (hn && !seen[hn]) out.unshift({ url: hn, created: 0, checked: 0 });
      if (mem && !seen[mem]) out.push({ url: mem, created: 0, checked: 0 });
      out.sort(function (a, b) { return (b.created || 0) - (a.created || 0); });
      var now2 = Date.now(), fresh = [], stale = [];
      for (i = 0; i < out.length; i++) {
        var x = out[i];
        x.stale = !!(x.created && (now2 - x.created) / 60000 > staleMin);
        if (x.stale) stale.push(x); else fresh.push(x);
      }
      inst.cache = fresh.concat(stale);
      inst.at = now2;
      return inst.cache;
    });
  }

  /* время ответа моста в мс; 0 — не ответил (или ответил не «ok») */
  function ping(url) {
    if (!url) return Promise.resolve(0);
    var now = function () { return (window.performance && performance.now) ? performance.now() : Date.now(); };
    var t0 = now();
    return brFetch(url + hi, null, tPing).then(function (r) {
      if (!r.ok || !r.json || r.json.ok !== true) return 0;
      return Math.max(1, Math.round(now() - t0));
    });
  }

  /* самый быстрый живой адрес: замеряем все сразу, берём лучший по времени ответа */
  function fastest(opt) {
    opt = opt || {};
    return list(!!opt.force).then(function (arr) {
      var urls = [], i;
      for (i = 0; i < arr.length && urls.length < BR_MAX; i++) urls.push(arr[i].url);
      if (!urls.length) { inst.url = ''; return { url: '', ms: 0, ranked: [] }; }
      return Promise.all(urls.map(ping)).then(function (ms) {
        var ranked = [], k, best = '', bestMs = 0;
        for (k = 0; k < urls.length; k++) ranked.push({ url: urls[k], ms: ms[k] });
        ranked.sort(function (a, b) {
          if ((a.ms > 0) !== (b.ms > 0)) return a.ms > 0 ? -1 : 1;   // живые — вперёд
          return a.ms - b.ms;                                       // затем по времени ответа
        });
        if (ranked.length && ranked[0].ms > 0) { best = ranked[0].url; bestMs = ranked[0].ms; }
        inst.url = best;
        if (best) lss(memKey, best);
        return { url: best, ms: bestMs, ranked: ranked };
      });
    });
  }

  return {
    list: list, ping: ping, fastest: fastest, hint: hintUrl,
    chosen: function () { return inst.url || ls(memKey); },
    remember: function (u) { inst.url = u || ''; if (u) lss(memKey, u); },
    forget: function () { inst.url = ''; lsd(memKey); inst.cache = null; }
  };
}

/* ---------- прямой канал (WebRTC P2P) ----------
 * Сначала страница и сервер договариваются обычным путём (через туннель):
 * POST /__rtc/offer с Bearer-токеном → сервер отдаёт {id, sdp}; страница отвечает
 * POST /__rtc/answer. После этого между браузером и ПК лежит ПРЯМОЙ канал
 * (ICE + DTLS + SCTP), и запросы идут по нему, а не по туннелю.
 *
 * Безопасность: канал открывает только вошедший (без токена — 401), канал привязан
 * к его сессии на сервере, а каждый кадр исполняется там как обычный запрос с этим
 * токеном. У каждого человека свой канал и свой ключ DTLS.
 *
 *   var rtc = UI.rtc();
 *   rtc.open(base, token).then(...)     // true — канал открыт
 *   rtc.request('POST', '/__msg', body) // → {status, json, text} (отказ — если канала нет)
 *   rtc.ready() / rtc.state() / rtc.close()
 */
function mkRtc(opt) {
  opt = opt || {};
  var tOpen = opt.openTimeout || 12000;
  var tFrame = opt.frameTimeout || 40000;   // /__events ждёт до 25 с — запас есть
  var pc = null, dc = null, base = '', tok = '', id = '', seq = 0, st = 'idle';
  var waiting = {}, stats = { opened: 0, frames: 0, sent: 0, got: 0, err: '', fails: 0, lastTry: 0 };

  function ready() { return !!(dc && dc.readyState === 'open'); }
  function state() { return st; }

  function close() {
    for (var k in waiting) if (Object.prototype.hasOwnProperty.call(waiting, k)) {
      try { clearTimeout(waiting[k].timer); waiting[k].rej(new Error('channel closed')); } catch (e) {}
    }
    waiting = {};
    try { if (dc) dc.close(); } catch (e) {}
    try { if (pc) pc.close(); } catch (e) {}
    dc = null; pc = null; st = 'idle';
  }

  function timeout(ms) {
    return new Promise(function (res) { setTimeout(function () { res(0); }, ms); });
  }

  function open(b, token) {
    if (ready() && base === b && tok === token) return Promise.resolve(true);
    // не больше трёх попыток за 10 минут: иначе страница плодит соединения и мешает сама себе
    if (stats.fails >= 3 && Date.now() - stats.lastTry < 600000) { st = 'failed'; stats.err = 'channel blocked, retry later'; return Promise.resolve(false); }
    stats.lastTry = Date.now();
    close();
    base = b; tok = token || ''; st = 'opening'; stats.err = '';
    if (!window.RTCPeerConnection || !tok) { st = 'failed'; stats.err = 'no WebRTC or token'; return Promise.resolve(false); }

    return brFetch(b + '/__rtc/offer?tk=' + encodeURIComponent(tok), { method: 'POST' }, tOpen)
      .then(function (r) {
        if (!r.ok || !r.json || !r.json.sdp) {
          st = 'failed'; stats.err = 'server gave no channel: ' + (r.status || 0);
          return false;
        }
        id = r.json.id || '';
        pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }] });
        pc.ondatachannel = function (e) { attach(e.channel); };
        pc.oniceconnectionstatechange = function () { if (pc && pc.iceConnectionState === 'failed') failed('ice failed'); };
        return pc.setRemoteDescription({ type: 'offer', sdp: r.json.sdp }).then(function () {
          return pc.createAnswer();
        }).then(function (ans) {
          return pc.setLocalDescription(ans);
        }).then(function () {
          // ждём сбора своих кандидатов (host + srflx), чтобы отдать их одним ответом
          return new Promise(function (res) {
            if (pc.iceGatheringState === 'complete') return res();
            var done = false;
            function fin() { if (done) return; done = true; res(); }
            pc.onicegatheringstatechange = function () { if (pc.iceGatheringState === 'complete') fin(); };
            timeout(3000).then(fin);
          });
        }).then(function () {
          var body = JSON.stringify({ id: id, sdp: pc.localDescription.sdp });
          return brFetch(b + '/__rtc/answer?tk=' + encodeURIComponent(tok), { method: 'POST', body: body }, tOpen);
        }).then(function (r) {
          if (!r.ok || !(r.json && r.json.ok)) { st = 'failed'; stats.fails++; stats.err = 'answer rejected'; return false; }
          return new Promise(function (res) {
            var t = setTimeout(function () { st = 'failed'; stats.fails++; stats.err = 'channel did not open'; try { close(); } catch (e) {} res(false); }, tOpen);
            var check = setInterval(function () {
              if (ready()) { clearInterval(check); clearTimeout(t); st = 'open'; stats.opened++; stats.fails = 0; res(true); }
            }, 100);
          });
        });
      })
      .catch(function (e) { st = 'failed'; stats.fails++; stats.err = String(e && e.message || e); return false; });
  }

  function failed(why) { stats.err = why || 'error'; st = 'failed'; try { close(); } catch (e) {} }

  function attach(ch) {
    dc = ch;
    dc.onmessage = function (ev) {
      var raw = ev.data;
      if (typeof raw !== 'string') {
        try { raw = new TextDecoder('utf-8').decode(new Uint8Array(raw)); } catch (e) { return; }
      }
      var m = null;
      try { m = JSON.parse(raw); } catch (e) { return; }
      var w = waiting[m.i];
      if (!w) return;
      delete waiting[m.i];
      clearTimeout(w.timer);
      stats.got++;
      var out = { status: m.s || 0, text: m.b || '', json: {} };
      try { out.json = m.b ? JSON.parse(m.b) : {}; } catch (e) {}
      if (m.s >= 200 && m.s < 300) w.res(out); else w.rej(Object.assign(new Error('HTTP ' + m.s), out));
    };
    dc.onclose = function () { st = 'closed'; };
    st = 'open';
  }

  // запрос по каналу: {status, json, text}; если канала нет — отказ (страница идёт обычным путём)
  function request(method, path, body, ms) {
    if (!ready()) return Promise.reject(new Error('no channel'));
    var i = ++seq;
    stats.frames++;
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { delete waiting[i]; rej(new Error('frame did not come back')); }, ms || tFrame);
      waiting[i] = { res: res, rej: rej, timer: t };
      var frame = JSON.stringify({ i: i, m: method || 'GET', p: path, b: body == null ? '' : body });
      try { stats.sent += frame.length; dc.send(frame); }
      catch (e) { clearTimeout(t); delete waiting[i]; rej(e); }
    });
  }

  return { open: open, close: close, request: request, ready: ready, state: state, peer: function () { return pc; }, stats: function () { return stats; }, id: function () { return id; } };
}

/* ---------- телеметрия: заходы, устройства, ошибки ----------
 * Один код на все страницы (как мосты и P2P). Страница ничего не подключает — ui.js
 * в шапке уже стоит везде, значит запись о заходе уходит с любой страницы сайта.
 *
 * Что уходит на сервер — маленькая запись:
 *   сайт (по адресу страницы: dnd, game-engine, home, chat, accounts …), событие
 *   (load / error / reject / resource / своё через UI.track), адрес страницы, откуда
 *   пришли, размер экрана и окна, язык, часовой пояс, ОС и браузер из подсказок
 *   браузера (Windows 11, Android 14, Chrome 131), тип сети, память устройства,
 *   номер захода в localStorage (ui.sid) и, если человек вошёл, его токен.
 *
 * Куда уходит: POST <мост>/__telemetry?tk=…; мост берётся из UI.sync, иначе из
 * памяти устройства (door.url), иначе ищется через UI.bridges — один раз за заход.
 * Сервер складывает записи в data\telemetry\<сайт>\<день>.json.
 *
 * Выключить: UI.telemetry.off() (запомнится в устройстве) или ?notel=1 в адресе.
 */
var TEL_KEY = 'ui.notel';
var TEL_ON = ls(TEL_KEY) !== '1' && /^https?:$/.test(location.protocol);
var TEL_MAX = 20;          // записей в одной отправке
var TEL_KEEP = 60;         // сколько держим в очереди, если сервера нет
var telQ = [], telBusy = false, telTimer = 0, telTries = 0;
var telInfo = { os: '', br: '' };
var telSidMem = '';
var telRes = {};   // какие ресурсы уже пожаловались (чтобы не дублировать)

function telOff() {
  TEL_ON = false;
  telQ = [];
  lss(TEL_KEY, '1');
}

function telSid() {
  if (!telSidMem) {
    telSidMem = ls('ui.sid');
    if (!telSidMem) {
      telSidMem = Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 6);
      lss('ui.sid', telSidMem);
    }
  }
  return telSidMem;
}

/* имя сайта = папка файла на сервере; можно задать явно: <script src="/ui/ui.js" data-site="dnd"> */
function telSite() {
  var s = cfg('data-site');
  if (s) return s;
  var p = location.pathname || '/';
  var m = /\/mini-apps\/apps\/([A-Za-z0-9_-]+)/.exec(p);
  if (m) return m[1];
  if (/^\/accounts(\/|$)/.test(p)) return 'accounts';
  if (/^\/account(\/|$)/.test(p)) return 'account';
  if (/^\/AI-Human-Messenger/.test(p)) return 'chat';
  if (/^\/changes(\/|$)/.test(p)) return 'changes';
  if (/^\/mini-apps/.test(p)) return 'mini-apps';
  return 'home';
}

/* подсказки браузера: точная версия системы и браузера (UA-Client-Hints) */
function telHighEntropy() {
  var ua = navigator.userAgentData;
  if (!ua || !ua.getHighEntropyValues) return;
  try {
    ua.getHighEntropyValues(['platform', 'platformVersion', 'model', 'fullVersionList']).then(function (h) {
      var plat = String(h.platform || ua.platform || '');
      var ver = String(h.platformVersion || '');
      var major = parseInt(ver.split('.')[0], 10) || 0;
      var os = plat;
      if (/Windows/i.test(plat) && major) os = 'Windows ' + (major >= 13 ? '11' : '10');
      else if (/Android/i.test(plat) && ver) os = 'Android ' + ver;
      else if (/iOS|iPadOS/i.test(plat) && ver) os = 'iOS ' + ver;
      else if (/macOS|Mac OS X/i.test(plat) && ver) os = 'macOS ' + ver;
      else if (/Chrome OS|Chromium OS/i.test(plat) && major) os = 'ChromeOS ' + major;
      if (h.model) os += ' · ' + h.model;
      var list = h.fullVersionList || ua.brands || [], parts = [], i, b;
      for (i = 0; i < list.length && parts.length < 3; i++) {
        b = list[i] || {};
        if (!b.brand || /Not.?A.?Brand/i.test(b.brand)) continue;
        parts.push(b.brand + ' ' + String(b.version || '').split('.')[0]);
      }
      telInfo.os = String(os).slice(0, 80);
      telInfo.br = parts.join(', ').slice(0, 120);
    });
  } catch (e) {}
}

/* что известно об устройстве прямо сейчас */
function telDev() {
  var n = navigator, w = window, sc = w.screen || {};
  var d = {
    v: 1,
    url: String(location.href || '').slice(0, 600),
    title: String(document.title || '').slice(0, 200),
    ref: String(document.referrer || '').slice(0, 400),
    sid: telSid(),
    ua: String(n.userAgent || '').slice(0, 400),
    lang: String(n.language || '').slice(0, 40),
    plat: String(n.platform || '').slice(0, 60),
    os: telInfo.os,
    br: telInfo.br,
    mobile: !!(n.userAgentData && n.userAgentData.mobile) || /Mobi|Android|iPhone|iPad|iPod/i.test(n.userAgent || ''),
    screen: (sc.width || 0) + 'x' + (sc.height || 0),
    view: (w.innerWidth || 0) + 'x' + (w.innerHeight || 0),
    dpr: w.devicePixelRatio || 1,
    tz: '',
    conn: '',
    mem: n.deviceMemory || 0
  };
  try { d.tz = String(Intl.DateTimeFormat().resolvedOptions().timeZone || '').slice(0, 60); } catch (e) {}
  var c = n.connection || n.mozConnection || n.webkitConnection;
  if (c) d.conn = String(c.effectiveType || c.type || '') + (c.downlink ? ' ' + c.downlink + 'Mbps' : '');
  return d;
}

/* событие в очередь; extra: {err:{msg,src,line,col,stack}, data:'…', event:'…'} */
function telTrack(ev, extra) {
  if (!TEL_ON) return;
  try {
    var e = telDev();
    e.site = telSite();
    e.event = String((extra && extra.event) || ev || 'event').slice(0, 40);
    if (extra) {
      if (extra.err) e.err = extra.err;
      if (extra.data !== undefined && extra.data !== null) e.data = String(extra.data).slice(0, 300);
    }
    if (telQ.length >= TEL_KEEP) telQ.shift();
    telQ.push(e);
    if (!telTimer) telTimer = setTimeout(function () { telTimer = 0; telFlush(); }, 900);
  } catch (e2) {}
}

function telBase() { return srv.base || ls('door.url'); }

/* моста ещё не знаем — ищем один раз за заход (дальше адрес лежит в door.url) */
function telFindBase() {
  if (telTries >= 2 || !window.fetch) return Promise.resolve('');
  telTries++;
  try {
    return mkBridges({ memKey: 'door.url' }).fastest().then(function (r) { return (r && r.url) || ''; });
  } catch (e) { return Promise.resolve(''); }
}

function telPost(base, items) {
  var tk = srv.tok || ls('door.token');
  var url = base + '/__telemetry' + (tk ? '?tk=' + encodeURIComponent(tk) : '');
  // размер окна и заголовок берём в момент отправки: при разборе <head> их ещё нет
  for (var i = 0; i < items.length; i++) {
    items[i].view = (window.innerWidth || 0) + 'x' + (window.innerHeight || 0);
    items[i].title = String(document.title || '').slice(0, 200);
  }
  var body = JSON.stringify({ events: items });
  // sendBeacon не ждёт ответа и переживает уход со страницы; тип text/plain — без preflight
  if (navigator.sendBeacon) {
    try {
      if (navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) return Promise.resolve(true);
    } catch (e) {}
  }
  if (!window.fetch) return Promise.resolve(false);
  return fetch(url, {
    method: 'POST', cache: 'no-store', keepalive: true,
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: body
  }).then(function (r) { return !!r.ok; }).catch(function () { return false; });
}

function telFlush() {
  if (!TEL_ON || telBusy || !telQ.length) return Promise.resolve(false);
  telBusy = true;
  var items = telQ.splice(0, TEL_MAX);
  var base = telBase();
  var p = base ? Promise.resolve(base) : telFindBase();
  return p.then(function (b) {
    if (!b) {
      telQ = items.concat(telQ).slice(-TEL_KEEP);   // некуда — подержим до следующего раза
      telBusy = false;
      return false;
    }
    return telPost(b, items).then(function (ok) {
      telBusy = false;
      if (telQ.length) {
        if (telTimer) { clearTimeout(telTimer); telTimer = 0; }
        telFlush();
      }
      return ok;
    });
  });
}

function telErrObj(msg, src, line, col, stack) {
  return {
    msg: String(msg || 'error').slice(0, 500),
    src: String(src || '').slice(0, 200),
    line: line || 0,
    col: col || 0,
    stack: String(stack || '').slice(0, 1500)
  };
}

/* сторожа ошибок ставятся сразу — ui.js в <head>, раньше кода страницы */
function telInit() {
  telSid();
  if (!TEL_ON) return Promise.resolve(false);
  try {
    // ?notel=1 — не писать с этой страницы (разово, устройство не запоминает)
    if (/[?&]notel=1/.test(location.search)) { TEL_ON = false; telQ = []; return Promise.resolve(false); }
  } catch (e) {}
  window.addEventListener('error', function (e) {
    if (!e) return;
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) {
      var rsrc = String(t.src || t.href);
      if (telRes[rsrc]) return;   // об одном и том же ресурсе — один раз на страницу
      telRes[rsrc] = 1;
      telTrack('resource', { err: telErrObj('resource failed to load', rsrc, 0, 0, '') });
      return;
    }
    var er = e.error || {};
    telTrack('error', { err: telErrObj(e.message || er.message || er, e.filename, e.lineno, e.colno, er.stack) });
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    var r = (e && e.reason) || {};
    telTrack('reject', { err: telErrObj(r.message || r, '', 0, 0, r.stack) });
  });
  window.addEventListener('pagehide', function () { if (telQ.length) telFlush(); });
  // мост мог появиться позже (страница позвала UI.sync) — тогда очередь уходит сразу
  telHighEntropy();
  return Promise.resolve(true);
}

telInit();   // сторожа ошибок — до разбора страницы ниже

var UI = {
  theme: theme, resolved: resolved, setTheme: setTheme,
  lang: langNow, langs: function () { return allLangs().slice(); }, setLang: setLang,
  t: t, localize: localize, apply: apply, sync: sync,
  refresh: mountBars, online: setOnline, add: add, foot: mountFeet,
  ready: function () { return tbl.ready; },
  account: { page: ACCP, signin: SIGNP },
  bridges: mkBridges,        // мосты: адреса сервера, замер, выбор самого быстрого
  rtc: mkRtc,               // прямой канал WebRTC к серверу (P2P)
  track: telTrack,          // своё событие в телеметрию: UI.track('сцена', {data:'уровень 3'})
  telemetry: {
    site: telSite,          // имя сайта (папки на сервере)
    send: telTrack,         // то же, что UI.track
    flush: telFlush,        // отправить очередь сейчас
    base: function (b) { if (b) { srv.base = String(b).replace(/\/+$/, ''); telFlush(); } },
    off: telOff,            // выключить на этом устройстве (до вызова ещё раз)
    on: function () { lsd(TEL_KEY); TEL_ON = true; telTrack('load'); },
    sid: telSid             // номер захода в этом браузере
  },
  onChange: null, onLang: null
};
window.UI = UI;
window.t = t;   // чтобы код страниц мог писать t('ключ', 'English fallback')
})();
