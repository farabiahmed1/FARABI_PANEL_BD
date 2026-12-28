// Telegram + Web bot hosting panel (Node 24, no npm packages). Run as root on Linux.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ENV_FILE = path.join(__dirname, '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const TOKEN = process.env.BOT_TOKEN;
const OWNER = '7346776584';
const OWNER_LINK = 'https://t.me/Xmdfarabiahmed02';
const PANEL_URL = process.env.PANEL_URL || '';
const PORT = Number(process.env.PANEL_PORT || 3000);
const DATA = process.env.DATA_DIR || '/root/panel-data';
const MAX_USERS = Infinity, MAX_RUNNING = Number(process.env.MAX_RUNNING || 20), RAM_PER_GB = Number(process.env.RAM_PER_GB || 1024), MAX_UPLOAD = 20 * 1024 * 1024;
const PLAN_DAYS = Number(process.env.PLAN_DAYS || 30), PLAN_GB = 2;
const VERSIONS = ['24', '23', '22', '20'];
const MAX_PANELS = Infinity; // no limit: every panel is paid for with points
const CHANNELS = ['@farabipanelhost', '@farabi_xmd_zone', '@farabi_pair_group', '@farabibugbot']; // users must join all
const CHANNEL = CHANNELS[0], CHANNEL_LINK = 'https://t.me/farabipanelhost'; // new panels are announced here
// size in GB -> price in points
const UNLIMITED = 30; // real disk limit (GB) behind the "Unlimited" plan
const PLANS = { 1: 100, 2: 200, 3: 300, 4: 400, 5: 500, 6: 600, 7: 700, 8: 800, 9: 880, 10: 960, 20: 1800, [UNLIMITED]: 3000 };
// Telegram Stars price of each plan
const STARS = { 1: 6, 2: 10, 3: 14, 4: 18, 5: 22, 6: 26, 7: 30, 8: 34, 9: 38, 10: 42, 20: 82, [UNLIMITED]: 138 };
const gbOf = (name) => users[name]?.gb || PLAN_GB;
const ramOf = (name) => gbOf(name) * RAM_PER_GB;

if (process.getuid() !== 0) { console.error('root দিয়ে চালান'); process.exit(1); }

// ---------- storage ----------
fs.mkdirSync(path.join(DATA, 'homes'), { recursive: true });
// users may pass through /root, but cannot read anything else in it
const top = path.dirname(DATA);
if (top === '/root') {
  for (const n of fs.readdirSync(top)) {
    const p = path.join(top, n);
    try { const s = fs.lstatSync(p); if (p !== DATA && !s.isSymbolicLink()) fs.chmodSync(p, s.mode & 0o700); } catch {}
  }
  fs.chmodSync(top, 0o711);
}
if (top !== '/root') { try { fs.chmodSync('/root', 0o700); } catch {} }
fs.chmodSync(DATA, 0o711);
fs.chmodSync(path.join(DATA, 'homes'), 0o711);

const DB = path.join(DATA, 'users.json');
let users = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : {};
const save = () => fs.writeFileSync(DB, JSON.stringify(users, null, 2), { mode: 0o600 });
const home = (u) => path.join(DATA, 'homes', u);
for (const u of Object.values(users)) { u.exp ||= Date.now() + PLAN_DAYS * 864e5; u.node ||= '24'; }
save();
const expired = (n) => Date.now() > users[n].exp;
const day = (t) => new Date(t).toISOString().slice(0, 10);
function nodeBin(v) {
  if (process.versions.node.split('.')[0] === v) return path.dirname(process.execPath);
  const root = '/usr/local/n/versions/node';
  const found = fs.existsSync(root) && fs.readdirSync(root).find((d) => d.startsWith(v + '.'));
  if (!found) throw new Error(`Node ${v} ইনস্টল নেই, সার্ভারে bash setup.sh চালান`);
  return path.join(root, found, 'bin');
}

const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const verify = (pw, stored) =>
  crypto.timingSafeEqual(Buffer.from(hash(pw, stored.split(':')[0])), Buffer.from(stored));

function prepareHome(name) {
  const dir = home(name), { uid } = users[name];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chownSync(dir, uid, uid);
  fs.chmodSync(dir, 0o700);
}

// ---------- everything touching user files runs AS that user ----------
const userEnv = (name) => ({ PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home(name), FORCE_COLOR: '1', npm_config_color: 'always', NODE_OPTIONS: `--max-old-space-size=${Math.floor(ramOf(name) * 0.75)}` });
function asUser(name, cmd, args, input) {
  return new Promise((resolve, reject) => {
    const { uid } = users[name];
    const c = spawn(cmd, args, { cwd: home(name), uid, gid: uid, env: userEnv(name), timeout: 60000 });
    const out = []; let size = 0, err = '';
    c.stdout.on('data', (d) => { size += d.length; if (size > MAX_UPLOAD) c.kill(); else out.push(d); });
    c.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    c.on('error', reject);
    c.stdin.on('error', () => {});
    c.on('close', (code) => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err || 'ব্যর্থ')));
    c.stdin.end(input);
  });
}
const safePath = (f) => {
  const parts = String(f).split('/').filter((x) => x && x !== '.');
  if (!parts.length || String(f).length > 300 || parts.some((x) => x === '..' || /[\x00-\x1f]/.test(x))) throw new Error('ফাইলের নাম ঠিক নেই');
  return './' + parts.join('/');
};
const usedMB = async (name) => parseInt(await asUser(name, 'du', ['-sm', '.']), 10);
const checkQuota = async (name) => { if (await usedMB(name) >= gbOf(name) * 1024) throw new Error(`${gbOf(name)}GB জায়গা ভরে গেছে`); };
async function unzip(name, file) {
  await checkQuota(name);
  const dir = file.slice(0, file.lastIndexOf('/')) || '.';
  if (/\.tar\.gz$/i.test(file)) return asUser(name, 'prlimit', ['--fsize=104857600', '--', 'tar', '-xzf', file, '-C', dir]);
  // a zip holding one top folder is unpacked without that folder
  await asUser(name, 'sh', ['-c', 't=$(mktemp -d ./.unzip.XXXXXX) && prlimit --fsize=104857600 -- unzip -qq -o "$1" -d "$t" || { rm -rf "$t"; exit 1; }; s="$t"; set -- "$t" "$2"; if [ "$(ls -A "$t" | wc -l)" = 1 ]; then one="$t/$(ls -A "$t")"; [ -d "$one" ] && s="$one"; fi; cp -a "$s/." "$2/"; rm -rf "$1"', 'sh', file, dir]);
}
const firstFile = (dir, names) => names.find((f) => fs.existsSync(path.join(dir, f))) || names[0];
function launch(name, main) {
  if (expired(name)) throw new Error('মেয়াদ শেষ');
  let pkg = false, entry = main || users[name].main;
  const dir = home(name);
  if (users[name].type === 'py') {
    const py = 'test -x .venv/bin/pip || python3 -m venv .venv || exit 1; if [ -f requirements.txt ]; then .venv/bin/pip install -q --no-cache-dir -r requirements.txt || exit 1; fi; exec .venv/bin/python -u "$1"';
    return start(name, 'sh', ['-c', py, 'sh', safePath(entry || firstFile(dir, ['main.py', 'bot.py', 'app.py']))]);
  }
  if (fs.existsSync(path.join(dir, 'package.json'))) {
    pkg = true;
    if (!entry) { try { entry = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'))).main; } catch {} }
  }
  const file = safePath(entry || firstFile(dir, ['index.js', 'bot.js', 'main.js', 'server.js']));
  const script = (pkg ? 'npm install --no-audit --no-fund || exit 1; ' : '') + 'exec node "$1"';
  start(name, 'sh', ['-c', script, 'sh', file]);
}

// ---------- processes ----------
const procs = {}; // name -> { child, log }
const logs = {};
const addLog = (name, d) => { logs[name] = ((logs[name] || '') + d).slice(-20000); };
const running = () => Object.keys(procs).length;

function procsOfUid(uid) {
  const list = [];
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      if (Number(s.match(/^Uid:\s+(\d+)/m)[1]) !== uid || /^State:\s+Z/m.test(s)) continue;
      const t = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ');
      list.push({ pid: Number(pid), ticks: Number(t[11]) + Number(t[12]), mb: Number((s.match(/^VmRSS:\s+(\d+)/m) || [0, 0])[1]) / 1024 });
    } catch {}
  }
  return list;
}
const wait = {}, crashes = {}; // auto-start delay after a crash
// a panel is ready to run once its start file has been uploaded
function ready(name) {
  const u = users[name];
  const list = u.main ? [u.main] : u.type === 'py' ? ['main.py', 'bot.py', 'app.py'] : ['package.json', 'index.js', 'bot.js', 'main.js', 'server.js'];
  return list.some((f) => fs.existsSync(path.join(home(name), f)));
}
// Stop pressed by a person: stays off until Start is pressed again
function userStop(name) { stop(name); users[name].off = true; save(); }
// every ready panel is kept running, also after a server restart
setInterval(() => {
  for (const name of Object.keys(users)) {
    if (running() >= MAX_RUNNING) break;
    if (procs[name] || users[name].off || banned(users[name].tg) || !users[name].approved || expired(name) || Date.now() < (wait[name] || 0) || !ready(name)) continue;
    try { launch(name); } catch (e) { wait[name] = Date.now() + 60000; addLog(name, `\n[error] ${e.message}\n`); }
  }
}, 5000);
function stop(name) {
  if (!users[name]) return;
  for (const p of procsOfUid(users[name].uid)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
  delete procs[name];
}
function start(name, cmd, args) {
  if (procs[name]) throw new Error('আগে Stop করুন');
  if (running() >= MAX_RUNNING) throw new Error('সার্ভার ভর্তি, পরে চেষ্টা করুন');
  const { uid } = users[name];
  const py = users[name].type === 'py';
  const bin = py ? '/usr/bin' : nodeBin(users[name].node);
  logs[name] = (logs[name] || '').slice(-4000) + (py ? '\n[Python 3]\n' : `\n[Node ${users[name].node}]\n`);
  if (users[name].off) { users[name].off = false; save(); }
  const env = userEnv(name);
  env.PATH = bin + ':' + env.PATH;
  const child = spawn('prlimit', ['--nproc=64', '--fsize=104857600', '--', cmd, ...args],
    { cwd: home(name), uid, gid: uid, env });
  procs[name] = { child, at: Date.now(), cpu: 0, mem: 0 };
  child.stdin.on('error', () => {});
  child.stdout.on('data', (d) => addLog(name, d));
  child.stderr.on('data', (d) => addLog(name, d));
  const done = (msg) => { addLog(name, msg); if (procs[name]?.child === child) stop(name); };
  child.on('error', (e) => done('\n' + e.message));
  const began = Date.now();
  child.on('exit', () => {
    // quick crashes wait longer each time: 10s, 20s, 40s ... 5 minutes at most
    crashes[name] = Date.now() - began < 60000 ? (crashes[name] || 0) + 1 : 0;
    wait[name] = Date.now() + Math.min(300000, 5000 * 2 ** crashes[name]);
  });
  child.on('exit', (code) => done(`\n[বন্ধ হয়েছে, code ${code}]\n`));
}
setInterval(() => {
  for (const name of Object.keys(procs)) {
    const list = procsOfUid(users[name].uid), r = procs[name];
    const mb = list.reduce((a, p) => a + p.mb, 0), ticks = list.reduce((a, p) => a + p.ticks, 0), now = Date.now();
    // Linux counts 100 ticks a second, so ticks per second is percent of one core
    if (r.last) r.cpu = Math.max(0, Math.round((ticks - r.ticks) * 1000 / (now - r.last)));
    Object.assign(r, { ticks, last: now, mem: Math.round(mb) });
    if (expired(name)) { stop(name); addLog(name, '\n[মেয়াদ শেষ]\n'); }
    else if (mb > ramOf(name)) { stop(name); addLog(name, `\n[RAM সীমা ${ramOf(name)}MB পার হওয়ায় বন্ধ]\n`); }
  }
}, 3000);

// ---------- web ----------
const sessions = new Map(); // sid -> login name
// combined panels: users[panel].login names the panel whose username/password opens it
const loginName = (name) => users[name]?.login || name;
const group = (login) => Object.keys(users).filter((n) => loginName(n) === login && users[n].tg === users[login]?.tg);
const fails = new Map();
const PAGE = fs.readFileSync(path.join(__dirname, 'page.html'), 'utf8');
let brand = 'FARABI Panel'; // replaced by the bot's own name once the bot connects
const page = () => PAGE.replace(/__BOT__/g, () => brand.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
// traffic of the whole server, shown in the panel
function network() {
  let netIn = 0, netOut = 0;
  try {
    for (const line of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
      const [dev, rest] = line.split(':');
      if (!rest || dev.trim() === 'lo') continue;
      const n = rest.trim().split(/\s+/);
      netIn += Number(n[0]); netOut += Number(n[8]);
    }
  } catch {}
  return { netIn, netOut };
}

const acts = {}; // name -> recent actions, in memory
const body = (req) => new Promise((res, rej) => {
  const parts = []; let n = 0;
  req.on('data', (d) => { n += d.length; if (n > MAX_UPLOAD) { rej(new Error('ফাইল 20MB-এর বেশি')); req.destroy(); } else parts.push(d); });
  req.on('end', () => res(Buffer.concat(parts)));
  req.on('error', rej);
});

http.createServer(async (req, res) => {
  const send = (code, data, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...extra });
    res.end(data);
  };
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (url.pathname === '/' || (/^\/[a-z][a-z0-9]{2,31}$/.test(url.pathname) && !['/state', '/file'].includes(url.pathname)))) return send(200, page(), 'text/html; charset=utf-8');
    if (req.method !== 'GET' && req.headers['x-panel'] !== '1') return send(403, 'no');
    if (url.pathname === '/login' && req.method === 'POST') {
      const { u, p } = JSON.parse(await body(req));
      const name = String(u).toLowerCase();
      const f = fails.get(name) || { n: 0, t: 0 };
      if (f.n >= 5 && Date.now() - f.t < 600000) return send(429, '১০ মিনিট পরে চেষ্টা করুন');
      const user = Object.hasOwn(users, name) ? users[name] : null;
      if (!user?.approved || user.login || group(name).every((n) => expired(n) || banned(users[n].tg)) || !verify(String(p), user.pass)) {
        fails.set(name, { n: f.n + 1, t: Date.now() });
        return send(401, 'ভুল username/password, অথবা অনুমোদন হয়নি');
      }
      fails.delete(name);
      const sid = crypto.randomBytes(24).toString('hex');
      sessions.set(sid, name);
      return send(200, 'ok', undefined, { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400` + (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '') });
    }
    const login = sessions.get((req.headers.cookie || '').match(/(?:^|; )sid=([a-f0-9]+)/)?.[1]);
    const mine = users[login] ? group(login).filter((n) => !expired(n) && !banned(users[n].tg)) : [];
    // each tab says which server it is showing; only servers of this login are accepted
    const want = req.headers['x-server'] || url.searchParams.get('s');
    const name = mine.includes(want) ? want : mine[0];
    if (!name) return url.pathname === '/state' ? send(200, 'null') : send(401, 'লগইন করুন');
    if (url.pathname === '/state') {
      const out = await asUser(name, 'find', ['.', '-mindepth', '1', '(', '(', '-name', 'node_modules', '-o', '-name', '.npm', '-o', '-name', '.venv', ')', '-prune', '-printf', '%y %P\\0', ')', '-o', '-printf', '%y %P\\0']);
      const files = out.toString().split('\0').filter(Boolean).map((x) => ({ d: x[0] === 'd', p: x.slice(2) })).sort((a, b) => a.p.localeCompare(b.p));
      return send(200, JSON.stringify({ ...network(), id: numberOf(users[name]), servers: mine.map((n) => ({ name: n, title: `${users[n].type === 'py' ? 'Python' : 'NodeJS'} ${sizeName(gbOf(n))} - ${n}` })), name, plan: sizeName(gbOf(name)), activity: acts[name] || [], running: !!procs[name], up: procs[name] ? Math.floor((Date.now() - procs[name].at) / 1000) : 0, cpu: procs[name]?.cpu || 0, mem: procs[name]?.mem || 0, ram: ramOf(name), log: logs[name] || '', files, node: users[name].type === 'py' ? 'py' : users[name].node, till: day(users[name].exp), used: await usedMB(name), gb: gbOf(name) }), 'application/json');
    }
    const f = url.searchParams.get('f') || '';
    if (req.method !== 'GET' && !['/input', '/logout'].includes(url.pathname)) acts[name] = [`${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${url.pathname.slice(1)} ${f}`, ...(acts[name] || [])].slice(0, 30);
    if (req.method === 'POST') {
      if (url.pathname === '/stop') { userStop(name); return send(200, 'ok'); }
      if (url.pathname === '/input') {
        const { t } = JSON.parse(await body(req));
        if (!procs[name]) throw new Error('আগে Start করুন');
        procs[name].child.stdin.write(String(t).slice(0, 2000) + '\n'); addLog(name, '> ' + t + '\n');
        return send(200, 'ok');
      }
      if (url.pathname === '/logout') { for (const [k, n] of sessions) if (n === login) sessions.delete(k); return send(200, 'ok'); }
      if (url.pathname === '/run') { try { if (f) { safePath(f); users[name].main = f; save(); } launch(name, f); } catch (e) { addLog(name, `\n[error] ${e.message}\n`); } return send(200, 'ok'); }
      if (url.pathname === '/password') {
        const { old, pw } = JSON.parse(await body(req));
        if (!verify(String(old), users[login].pass)) throw new Error('বর্তমান password ভুল');
        if (String(pw).length < 8 || /\s/.test(pw)) throw new Error('নতুন password কমপক্ষে ৮ অক্ষর, space ছাড়া');
        users[login].pass = hash(String(pw)); creds.set(login, String(pw)); save();
        const mySid = (req.headers.cookie || '').match(/(?:^|; )sid=([a-f0-9]+)/)?.[1];
        for (const [k, n] of sessions) if (n === login && k !== mySid) sessions.delete(k);
        return send(200, 'ok');
      }
      if (url.pathname === '/reinstall') {
        stop(name); wait[name] = Date.now() + 90000;
        await asUser(name, 'rm', ['-rf', '--', './node_modules', './.venv']);
        try { launch(name); } catch (e) { addLog(name, `\n[error] ${e.message}\n`); }
        return send(200, 'ok');
      }
      if (url.pathname === '/version') {
        const { v } = JSON.parse(await body(req));
        if (v === 'py') users[name].type = 'py';
        else {
          if (!VERSIONS.includes(v)) throw new Error('ভার্সন ঠিক নেই');
          nodeBin(v); users[name].node = v; users[name].type = 'node';
        }
        save();
        return send(200, 'ok');
      }
      if (url.pathname === '/rename') {
        const { from, name: to } = JSON.parse(await body(req));
        if (String(to).includes('/')) throw new Error('ফাইলের নাম ঠিক নেই');
        const a = safePath(from), b = safePath(path.posix.join(path.posix.dirname(a), String(to)));
        await asUser(name, 'sh', ['-c', '[ ! -e "$2" ] && mv -- "$1" "$2" || { echo "name already exists" >&2; exit 1; }', 'sh', a, b]);
        return send(200, 'ok');
      }
      if (url.pathname === '/copy') {
        await checkQuota(name);
        const a = safePath(f), b = a.replace(/(\.tar\.gz|(?<=[^/])\.[^./]*)?$/, `-copy-${Date.now()}$1`);
        await asUser(name, 'cp', ['-a', '--', a, b]);
        return send(200, 'ok');
      }
      if (url.pathname === '/chmod') {
        const { f: file, m } = JSON.parse(await body(req));
        if (!/^[0-7]{3}$/.test(m)) throw new Error('৩টা সংখ্যা দিন, যেমন 644');
        await asUser(name, 'chmod', [m, '--', safePath(file)]);
        return send(200, 'ok');
      }
      if (url.pathname === '/backup') {
        await checkQuota(name);
        await asUser(name, 'sh', ['-c', 'prlimit --fsize=104857600 -- tar -czf - --exclude=node_modules --exclude=.venv --exclude=.npm --exclude="backup-*.tar.gz" . > "$1"', 'sh', `./backup-${Date.now()}.tar.gz`]);
        return send(200, 'ok');
      }
      if (url.pathname === '/mkdir') { await asUser(name, 'mkdir', ['-p', safePath(f)]); return send(200, 'ok'); }
      if (url.pathname === '/unzip') { await unzip(name, safePath(f)); return send(200, 'ok'); }
      if (url.pathname === '/delete' || url.pathname === '/move') {
        const { list, to } = JSON.parse(await body(req));
        // drop items already inside another selected folder
        const items = list.map(safePath).filter((p, _, all) => !all.some((q) => p.startsWith(q + '/')));
        if (url.pathname === '/delete') await asUser(name, 'rm', ['-rf', '--', ...items]);
        else {
          const dest = ['.', ''].includes(String(to).trim()) ? '.' : safePath(String(to).trim());
          await asUser(name, 'mkdir', ['-p', dest]);
          const moving = items.filter((p) => p !== dest && path.posix.dirname(p) !== path.posix.normalize(dest));
          if (moving.length) await asUser(name, 'mv', ['-f', '--', ...moving, dest + '/']);
        }
        return send(200, 'ok');
      }
    }
    if (url.pathname === '/file') {
      const file = safePath(f);
      if (req.method === 'GET') {
        const data = await asUser(name, 'cat', [file]);
        if (!url.searchParams.has('dl')) return send(200, data);
        downloadAlert(name, file, req).catch((e) => console.error('download alert:', e.message));
        return send(200, data, 'application/octet-stream', { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}` });
      }
      if (req.method === 'PUT') { await checkQuota(name); await asUser(name, 'sh', ['-c', 'cat > "$1"', 'sh', file], await body(req));
        if (url.searchParams.has('unpack') && /\.(zip|tar\.gz)$/i.test(file) && !path.basename(file).startsWith('backup-')) await unzip(name, file);
        return send(200, 'ok');
      }
    }
    send(404, 'not found');
  } catch (e) { send(400, e.message.slice(0, 500)); }
}).listen(PORT, '0.0.0.0', () => console.log('Panel: port ' + PORT));

// ---------- Telegram ----------
// buttons are blue; cancel/stop/delete are red; create, trial, points and combine confirm are green
const paint = (key, v) => (v && typeof v.text === 'string' && !v.type && (v.callback_data || v.copy_text || v.url))
  ? { ...v, style: /^❌|^🗑 Delete( Panel)?$|^⏸ Stop$|মুছুন$/.test(v.text) ? 'danger' : /Continue$|Yes, combine$|^🖥 Create Panel$|Free Trial|Give Points$|Buy Points$/.test(v.text) ? 'success' : 'primary' } : v;
const tg = async (method, data) => (await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data, paint), signal: AbortSignal.timeout(60000),
})).json();
const START_PTS = 100;
const TRIAL_DAYS = 4, REF_PTS = 100, MAX_GIVE = 100_000_000;
const MDB = path.join(DATA, 'members.json');
const members = fs.existsSync(MDB) ? JSON.parse(fs.readFileSync(MDB)) : {};
const keep = () => fs.writeFileSync(MDB, JSON.stringify(members), { mode: 0o600 });
const steps = {};
let botName = '';
const btn = (text, callback_data, style) => ({ text, callback_data, ...(style && { style }) });
const back = [btn('⬅️ Back', 'menu')];

// one screen per chat: it is edited in place, every send and edit is a rich message
const screen = {};
let START_PHOTO = ''; // Telegram file_id of banner.jpg, filled in once the bot is running
async function ui(chat_id, title, { text = '', table = [], after = [], rows = [], fresh = false, photo = '' } = {}) {
  const blocks = [...(photo ? [{ type: 'photo', photo: { type: 'photo', media: photo } }] : []), { type: 'heading', size: 3, text: title }];
  if (text) blocks.push({ type: 'paragraph', text });
  if (table.length) blocks.push({ type: 'table', is_bordered: true, is_striped: true,
    cells: table.map((r) => r.map((c) => ({ text: String(c), align: 'left', valign: 'middle' }))) });
  for (const t of after) blocks.push({ type: 'paragraph', text: t });
  for (const buttons of rows) blocks.push({ type: 'buttons', align: 'center', buttons });
  const rich_message = { blocks };
  const fail = (e) => ({ ok: false, description: e.message });
  if (!fresh && screen[chat_id]) {
    const r = await tg('editMessageText', { chat_id, message_id: screen[chat_id], rich_message }).catch(fail);
    if (r.ok || /not modified/.test(r.description)) return;
  }
  const r = await tg('sendRichMessage', { chat_id, rich_message }).catch(fail);
  if (!r.ok) {
    console.error('rich:', r.description);
    // the menu still has to arrive if Telegram cannot load the picture
    return photo ? ui(chat_id, title, { text, table, after, rows, fresh }) : false;
  }
  if (!fresh) screen[chat_id] = r.result.message_id;
  return true;
}
const say = (chat_id, text) => ui(chat_id, '亗𝐅𝐀𝐑𝐀𝐁𝐈〆𝐏𝐀𝐍𝐄𝐋 ⏳☠️', { text, rows: [back] });

const member = (id) => members[id] ||= { refs: 0, used: 0, trial: false, history: [] };
const note = (id, t) => { const h = member(id).history; h.push(`${day(Date.now())} ${t}`); h.splice(0, h.length - 10); keep(); };
const panelsOf = (id) => Object.keys(users).filter((n) => users[n].tg === id);
// remembers points received, for the All-time and Week leaderboards
function earned(id, n) {
  const m = member(id), week = Date.now() - 7 * 864e5;
  if (!(n > 0)) return;
  m.total = (m.total || 0) + n;
  m.gains = [...(m.gains || []).filter(([t]) => t > week), [Date.now(), n]];
}
const seen = (from) => { const m = members[String(from.id)]; if (m) m.name = from.username ? '@' + from.username : String(from.first_name || '').slice(0, 30); };
const points = (id) => member(id).pts ??= Math.max(0, member(id).refs - member(id).used) * REF_PTS;
// mode 'free' is the one-time Free Time, 'paid' costs points; the owner never pays
const offer = (id, mode, gb) => id === OWNER ? PLAN_DAYS : mode === 'free' ? (member(id).trial ? 0 : TRIAL_DAYS) : points(id) >= PLANS[gb] ? PLAN_DAYS : 0;
const full = () => Object.keys(users).filter((n) => !expired(n)).length >= MAX_USERS;
function consume(id, mode, gb) {
  if (id === OWNER) return;
  if (mode === 'free') member(id).trial = true; else member(id).pts = points(id) - PLANS[gb];
  keep();
}
const inviteLink = (id) => `https://t.me/${botName}?start=ref${id}`;

const tier = (id) => { const gb = Math.max(0, ...panelsOf(id).map(gbOf)); return !gb ? '-' : gb <= 3 ? 'Starter' : gb <= 7 ? 'Standard' : gb <= 10 ? 'Premium' : 'Elite'; };
async function menu(chat, id, first = '') {
  const t = Date.now();
  await tg('getMe', {});
  return ui(chat, '🚀 亗𝐅𝐀𝐑𝐀𝐁𝐈〆𝐏𝐀𝐍𝐄𝐋 ⏳☠️', {
    photo: START_PHOTO,
    text: `Hi ${first} 👋`,
    table: [['💰 Balance', id === OWNER ? 'Unlimited' : `${points(id)} pts`], ['🖥 Panels', String(panelsOf(id).length)], ['👑 Plan', id === OWNER ? 'Owner' : tier(id)]],
    after: [`📡 Online · ⚡ ${Date.now() - t}ms`, { type: 'italic', text: 'Pick an option below' }],
    rows: [[{ text: '👨‍💻 Developer', url: OWNER_LINK }],
      [btn('🖥 Create Panel', 'create'), btn('My Panels', 'my')],
      [btn(`🎁 Free Trial (${TRIAL_DAYS} Days)`, 'free')],
      ...(id === OWNER ? [[btn('➕ Give Points', 'give')]] : []),
      [btn('Balance', 'balance'), btn('👑 VIP', 'vip')],
      [btn('Invite & Earn', 'invite'), btn('💳 Buy Points', 'buypts')],
      [btn('🖥 Buy VPS', 'vps'), btn('Buy ADP', 'adp')],
      [btn('History', 'history'), btn('🆘 Support', 'support')],
      [btn('🏆 Leaderboard', 'top'), btn('🎁 Gift', 'gift')],
      [btn('More Features', 'more')],
      [btn('❓ Help', 'help')]],
  });
}

async function invite(chat, id) {
  const link = inviteLink(id), week = Date.now() - 7 * 864e5;
  const text = `╔══════════════╗\n   👥 INVITE & EARN\n╚══════════════╝\n\n🔗 Your link:\n${link}\n\nPoints কিনতে: /topup\nপ্রতি refer-এ ${REF_PTS} pts\n\n📊 Verified friends: ${member(id).refs}\n📅 This week: ${(member(id).refAt || []).filter((t) => t > week).length}\n💰 Balance: ${points(id)} pts`;
  const inline_keyboard = [[{ text: '📋 Copy Link', copy_text: { text: link } }, { text: '📤 Share', url: 'https://t.me/share/url?url=' + encodeURIComponent(link) }], back];
  await cardMessage(chat, text, inline_keyboard, true);
}

const panelLink = () => (!PANEL_URL ? '' : /^https?:\/\//i.test(PANEL_URL) ? PANEL_URL : 'http://' + PANEL_URL);

// each panel has its own link: PANEL_URL/username
const linkOf = (name) => (panelLink() ? panelLink().replace(/\/+$/, '') + '/' + loginName(name) : '');

function card(chat, name, pass) {
  const u = users[name];
  const py = u.type === 'py';
  const link = linkOf(name);
  const ram = gbOf(name) === UNLIMITED ? 'Unlimited' : `${ramOf(name)} MB`;
  const payment = u.paid ? 'Points' : u.mode === 'free' ? 'Free Trial' : 'Free';
  const days = Math.max(0, Math.ceil((u.exp - Date.now()) / 864e5));
  const text = `╔══════════════════════════╗
   ✅ PANEL CREATED! 🎉
╚══════════════════════════╝

🌐 URL:
${link || '-'}

👤 USERNAME:
${name}

🔑 PASSWORD:
${pass || '-'}

📧 EMAIL:
farabi+${name}@gmail.com

🆔 PANEL ID: ${numberOf(u)}
🎮 TYPE: ${py ? '🐍 Python' : '🟢 NodeJS'}
💾 RAM: ${ram}
💳 PAYMENT: ${payment}
⏳ VALID: ${days} days — renew in 📊 My Panels

━━━━━━━━━━━━━━━━━━━━━

⚠️ SECURITY WARNING
• 🔐 Keep credentials safe
• 🚫 Do not share with anyone
• 🔄 Change password after first login
• 📜 Follow our Terms of Service

🎉 Enjoy your new panel!`;
  const copy = [{ text: '👤 Copy Username', copy_text: { text: name } }];
  if (pass) copy.unshift({ text: '🔑 Copy Password', copy_text: { text: pass.slice(0, 256) } });
  return cardMessage(chat, text, [copy, ...(link ? [[{ text: '🌐 Visit Panel', url: link }]] : []), back]);
}

const nav = [[btn('❌ Cancel', 'menu', 'danger')], back];
const chooseType = (chat, id) => {
  if (panelsOf(id).length >= MAX_PANELS) return myPanel(chat, id);
  const text = `╔══════════════════════════╗
   🖥 CREATE YOUR PANEL
╚══════════════════════════╝

🎯 Step 1 of 4: Choose Your Type

🟢 NodeJS — Perfect for JavaScript bots, APIs & web apps

🐍 Python — Ideal for Python bots, Discord/Telegram bots

👇 Select one to continue:`;
  return cardMessage(chat, text, [[btn('🟢 NodeJS Panel', 'node')], [btn('🐍 Python Panel', 'py')], ...nav]);
};
const kinds = {}; // Telegram id -> type picked for a new panel
const typeName = (t) => (t === 'py' ? 'PYTHON' : 'NODEJS');
const chooseSize = (chat, id, target = '') => {
  const type = target ? users[target]?.type : kinds[id];
  const icon = (gb) => (gb <= 3 ? '💠' : gb <= 7 ? '💎' : gb <= 10 ? '🔥' : '👑');
  const buttons = Object.entries(PLANS).map(([gb, pts]) => btn(`${icon(+gb)} ${+gb === UNLIMITED ? 'Unlimited' : gb + 'GB'} · ${pts}pts · ${STARS[gb]}⭐`, 'gb' + gb + (target && ':' + target)));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return ui(chat, type === 'py' ? '🐍 PYTHON PANEL' : '🟢 NODEJS PANEL', {
    text: `🎯 Step 2 of 4: Choose Size\n\n💠 Starter · 1GB – 3GB\n💎 Standard · 4GB – 7GB\n🔥 Premium · 8GB – 10GB\n👑 Elite · 20GB & Unlimited\n\n👇 Pick your size:\n\n${id === OWNER ? 'Free for owner' : `Your balance: ${points(id)} pts`}`,
    rows: [...rows, [btn('❌ Cancel', 'menu', 'danger'), btn('⬅️ Back', target ? 'show:' + target : 'create')]],
  });
};
const refuse = (chat, id, mode, gb, target = '') => ui(chat, '❌ Cancelled', {
  text: mode === 'free' ? 'You have already used your Free Trial.' : `Not enough points.\n${gb} GB needs ${PLANS[gb]} pts, you have ${points(id)} pts.`,
  rows: [...(mode === 'free' ? [] : [[btn(`⭐ Pay ${STARS[gb]} Stars`, 'stars:' + gb + (target && ':' + target))]]), [btn('Invite & Earn', 'invite', 'primary'), ...(mode === 'free' ? [] : [btn('💳 Buy Points', 'buypts', 'success')])], [btn('❌ Cancel', 'menu', 'danger'), btn('⬅️ Back', 'create')]],
});

// ---------- Telegram Stars ----------
function starInvoice(chat, id, gb, target) {
  const label = gb === UNLIMITED ? 'Unlimited' : `${gb}GB`;
  return tg('sendInvoice', { chat_id: chat, title: `${label} Panel`, description: `${label} panel, ${PLAN_DAYS} days`,
    payload: ['stars', gb, target, kinds[id] || 'node'].join(':'), currency: 'XTR', prices: [{ label, amount: STARS[gb] }] });
}
// the plan's points are added first, so nothing is lost if creation cannot finish now
function starsPaid(m) {
  const id = String(m.from.id), pay = m.successful_payment;
  const [, size, target, type] = pay.invoice_payload.split(':');
  const gb = Number(size);
  member(id).pts = points(id) + PLANS[gb]; earned(id, PLANS[gb]); keep();
  note(id, `paid ${pay.total_amount} Stars (${pay.telegram_payment_charge_id})`);
  kinds[id] = type;
  return beginCreate(m.chat.id, id, 'paid', gb, target);
}

// ---------- create steps ----------
const USER_RE = /^[a-z][a-z0-9]{7,9}$/; // new usernames: 8-10 characters
const USER_NOTE = `╔══════════════════════════╗
   ⌛ username set
╚══════════════════════════╝

Send a username  (min 8-10 characters).

💡 Or type "random" and I'll generate one.

❌ Type /cancel to abort.`;
const PASS_NOTE = `╔══════════════════════════╗
   🔑 STEP 4 OF 4
╚══════════════════════════╝

Send a PASSWORD (min 8 characters).

💡 Or type "random" and I'll generate one.

❌ Type /cancel to abort.`;
const creating = new Map(); // Telegram id -> username being created
const taken = (name) => Object.hasOwn(users, name) || [...creating.values()].includes(name);
function randomName() {
  let name;
  do name = 'fb' + crypto.randomBytes(4).toString('hex'); while (taken(name));
  return name;
}
const askPass = (chat) => cardMessage(chat, PASS_NOTE, [[btn('🎲 Random', 'random'), btn('❌ Cancel', 'menu')], back]);
// shows the two loading notes for 20 seconds, then creates the panel.
// Not awaited by the caller, so other users are not kept waiting.
function startCreate(chat, id, name, pass, mode, gb, gift) {
  if (creating.has(id)) return say(chat, 'আপনার প্যানেল তৈরি হচ্ছে, একটু অপেক্ষা করুন');
  if (taken(name)) return say(chat, '❌ Invalid username. Try again or /cancel.');
  creating.set(id, name);
  (async () => {
    const first = await tg('sendMessage', { chat_id: chat, text: '🔍 Checking availability...🌍⌛' });
    await new Promise((r) => setTimeout(r, 3000));
    const second = await tg('sendMessage', { chat_id: chat, text: '⏳ Creating your FARABI panel...⌛\n\n~20 seconds...🕑🌐' });
    await new Promise((r) => setTimeout(r, 17000));
    for (const m of [first, second]) if (m.ok) await tg('deleteMessage', { chat_id: chat, message_id: m.result.message_id });
    delete screen[chat];
    creating.delete(id);
    await finishCreate(chat, id, name, pass, mode, gb, gift);
  })().catch((e) => { console.error('create:', e.message); creating.delete(id); });
}

async function beginCreate(chat, id, mode = 'paid', gb = PLAN_GB, target = '') {
  const mine = panelsOf(id);
  // Free Trial with no free slot renews an expired panel instead
  if (!target && mode === 'free' && mine.length >= MAX_PANELS) target = mine.find(expired) || '';
  if (target && !mine.includes(target)) return myPanel(chat, id);
  if (!target && mine.length >= MAX_PANELS) return myPanel(chat, id);
  const days = offer(id, mode, gb);
  if (!days) return refuse(chat, id, mode, gb, target);
  if (full() && !(target && !expired(target))) return say(chat, 'এখন সার্ভার ভর্তি, পরে চেষ্টা করুন');
  if (target) {
    const from = gbOf(target) === gb ? Math.max(users[target].exp, Date.now()) : Date.now();
    Object.assign(users[target], { exp: from + days * 864e5, paid: id === OWNER || mode === 'free' ? 0 : PLANS[gb], mode, gb });
    consume(id, mode, gb); save(); note(id, `renewed ${target} ${gb}GB, ${days} days`);
    return panelCard(chat, target);
  }
  steps[id] = { step: 'user', mode, gb };
  return cardMessage(chat, USER_NOTE, nav);
}

// passwords for the channel button, kept in memory only (users.json stores just the hash)
const creds = new Map();
const html = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// the channel video is uploaded once, after that its file_id is reused
async function videoId() {
  if (cache.channelVideo) return cache.channelVideo;
  const form = new FormData();
  form.set('chat_id', OWNER); form.set('disable_notification', 'true');
  form.set('video', new Blob([fs.readFileSync(path.join(__dirname, 'channel.mp4'))], { type: 'video/mp4' }), 'channel.mp4');
  const r = await (await fetch(`https://api.telegram.org/bot${TOKEN}/sendVideo`, { method: 'POST', body: form, signal: AbortSignal.timeout(120000) })).json();
  if (!r.ok) throw new Error(r.description);
  cache.channelVideo = r.result.video.file_id; saveCache(cache);
  await tg('deleteMessage', { chat_id: OWNER, message_id: r.result.message_id }).catch(() => {});
  return cache.channelVideo;
}
async function announce(id, name, gb) {
  const m = members[id];
  const user = m?.username ? '@' + m.username : m?.name || '-';
  const time = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }); // YYYY-MM-DD HH:MM:SS
  const text = `<blockquote>✅ PANEL CREATED SUCCESSFULLY

👤 USER: ${html(user)}
📧 EMAIL: farabi+${name}@gmail.com
📦 PLAN: ${sizeName(gb).toUpperCase()}
🖥 TYPE: ${typeName(users[name]?.type)}
🕒 TIME: ${time}

🔑 CLICK THE BUTTON BELOW TO RETRIEVE CREDENTIALS.</blockquote>`;
  const common = { chat_id: CHANNEL, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('🔑 GET PANEL CREDENTIALS', 'cred:' + name)]] } };
  let r = await videoId().then((video) => tg('sendVideo', { ...common, video, caption: text })).catch((e) => ({ ok: false, description: e.message }));
  if (!r.ok) { // the post still goes out if the video fails
    console.error('channel video:', r.description);
    r = await tg('sendMessage', { ...common, text });
  }
  if (!r.ok) await ui(OWNER, '⚠️ Channel post failed', { fresh: true, text: `বটকে চ্যানেলে admin করুন (Post Messages)।\n${CHANNEL_LINK}` });
}
// only the panel's owner (or the bot owner) gets the password
async function credentials(q, name) {
  const id = String(q.from.id);
  const answer = (text) => tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: true });
  if (!Object.hasOwn(users, name)) return answer('এই প্যানেল আর নেই।');
  if (users[name].tg !== id && id !== OWNER) return tg('answerCallbackQuery', { callback_query_id: q.id, url: `https://t.me/${botName}?start=panel` });
  if (users[name].login) return answer(`এই প্যানেল এখন ${users[name].login} এর login দিয়ে খোলে।`);
  const pass = creds.get(name);
  if (!pass) return answer('Password আর দেখানো যাবে না। বটে গিয়ে প্যানেল থেকে Reset Password করুন।');
  const text = `👤 Username: ${name}\n🔑 Password: ${pass}${PANEL_URL ? '\n🌐 ' + linkOf(name) : ''}`;
  if (text.length <= 200) return answer(text);
  const r = await tg('sendMessage', { chat_id: q.from.id, text });
  return answer(r.ok ? 'আপনার inbox-এ পাঠানো হয়েছে।' : 'আগে বটে /start দিন, তারপর আবার চাপুন।');
}

async function finishCreate(chat, id, name, pass, mode = 'paid', gb = PLAN_GB, gift = null) {
  const days = offer(id, mode, gb);
  const to = gift ? gift.to : id;
  if (panelsOf(to).length >= MAX_PANELS || !days || full()) return gift ? plain(chat, '❌ গিফট করা যায়নি: pts কম, limit পূর্ণ অথবা সার্ভার ভর্তি') : beginCreate(chat, id, mode, gb);
  if (Object.hasOwn(users, name)) return say(chat, 'এই username নেওয়া হয়ে গেছে, আবার Create Panel চাপুন');
  const uid = Math.max(20000, ...Object.values(users).map((u) => u.uid)) + 1;
  cache.panels = Math.max(cache.panels || 0, ...Object.values(users).map(numberOf)) + 1; saveCache(cache);
  users[name] = { no: cache.panels, tg: to, uid, pass: hash(pass), approved: true, exp: Date.now() + days * 864e5, node: '24', type: gift ? gift.type : kinds[id] || 'node', paid: id === OWNER || mode === 'free' ? 0 : PLANS[gb], mode, gb };
  prepareHome(name); creds.set(name, pass); save(); consume(id, mode, gb); note(id, `created ${name} (${gb}GB, ${days} days)`);
  if (gift) {
    note(to, `gift panel ${name} from ${handle(id)}`);
    delete screen[to];
    await plain(to, `🎁 ${handle(id)} আপনাকে একটা ${sizeName(gb)} প্যানেল গিফট করেছে!\nনিচে login তথ্য। নিরাপত্তার জন্য password Reset করে নিন।`, []);
    await card(to, name, pass);
    await plain(chat, `✅ প্যানেল ${name} পাঠানো হয়েছে ${handle(to)} এর কাছে`);
  } else await card(chat, name, pass);
  await announce(to, name, gb).catch((e) => console.error('channel:', e.message));
  if (id !== OWNER) await ui(OWNER, 'নতুন প্যানেল', { fresh: true, text: `${name} (ID ${to})\nমুছতে: /remove ${name}` });
}

const numberOf = (u) => u.no || u.uid - 19999;
const sizeName = (gb) => (gb === UNLIMITED ? 'Unlimited' : gb + 'GB');
function left(t) {
  const h = Math.floor(Math.max(0, t - Date.now()) / 36e5);
  return `${Math.floor(h / 24)}d ${h % 24}h left`;
}
function panelCard(chat, name, fresh = false) {
  const u = users[name], on = !!procs[name];
  const date = new Date(u.exp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' });
  const b = (text, action) => btn(text, action + ':' + name);
  const text = `╔══════════════╗\n      🖥 PANEL #${numberOf(u)}\n╚══════════════╝\n\n🎮 Type: ${u.type === 'py' ? 'Python' : 'NodeJS'}\n📦 Size: ${sizeName(gbOf(name))}\n📌 Status: ${expired(name) ? '⛔ Expired' : on ? '✅ Active' : '🔴 Stopped'}\n⏳ Expires: ${date} (${left(u.exp)})\n👤 Username: ${name}\n📧 Email: farabi+${name}@gmail.com${sameLogin(name)}\n\n✈️ Quick Actions:`;
  return cardMessage(chat, text, [
      [b('▶️ Start', 'start'), b('⏸ Stop', 'stop')],
      [b('🔄 Restart', 'restart'), b('📊 Live Usage', 'usage')],
      [b('🔄 Renew', 'renew'), b('📋 Details', 'details')],
      [b('🔀 Change Plan', 'plan')],
      [b(`🔁 Auto-renew: ${u.auto ? 'ON' : 'OFF'}`, 'auto')],
      [b('🧰 Panel Tools', 'tools')],
      [b('⚙️ Start File / Run Command', 'file')],
      [b('🔑 Login / Reset Password', 'reset')],
      [b(`🔔 Download Alerts: ${u.noAlert ? 'OFF' : 'ON'}`, 'alerts')],
      [b('🗑 Delete Panel', 'del')],
  ], fresh);
}
// a normal message with the buttons under it, edited in place when possible
async function cardMessage(chat_id, text, inline_keyboard, fresh) {
  const data = { chat_id, text, reply_markup: { inline_keyboard } };
  if (!fresh && screen[chat_id]) {
    const r = await tg('editMessageText', { ...data, message_id: screen[chat_id] });
    if (r.ok || /not modified/.test(r.description)) return;
  }
  const r = await tg('sendMessage', data);
  if (!r.ok) console.error('card:', r.description);
  else if (!fresh) screen[chat_id] = r.result.message_id;
}
// tells the panel's owner whenever a file is downloaded from the web panel
async function downloadAlert(name, file, req) {
  const u = users[name];
  if (!u.tg || u.noAlert) return;
  // X-Forwarded-For can be faked, so it is only trusted from a proxy on this server
  const direct = (req.socket.remoteAddress || '-').replace(/^::ffff:/, '');
  const ip = /^(127\.|::1$)/.test(direct) ? String(req.headers['x-forwarded-for'] || direct).split(',').pop().trim() : direct;
  const time = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const text = `🚨 FILE DOWNLOAD ALERT

📌 Panel #${numberOf(u)} (${name})
🔍 File: /${file.replace(/^(\.?\/)+/, '')}
👤 Who: ${loginName(name)} (you)
🌐 IP: ${ip}
⏰ Time: ${time} UTC

🛡 If this was not you, reset your panel password now.`;
  const r = await plain(u.tg, text, [[btn('🔑 Login / Reset Password', 'areset:' + name)], [btn('🔕 Turn off these alerts', 'noalert:' + name)]]);
  if (!r.ok) console.error('download alert:', r.description);
}
// ---------- combine panels ----------
const combos = new Map(); // Telegram id -> { main, picked }
const label = (n) => `#${numberOf(users[n])} · ${users[n].type === 'py' ? 'Python' : 'NodeJS'} ${sizeName(gbOf(n))} · ${n}`;
const cancelRow = [btn('❌ Cancel', 'menu')];
function combineStart(chat, id) {
  if (panelsOf(id).length < 2) return cardMessage(chat, '🔗 Combine করতে কমপক্ষে ২টা প্যানেল লাগবে।', [back]);
  combos.delete(id);
  return cardMessage(chat, `🔗 COMBINE PANELS

Log in ONCE and see all your servers in one dashboard.

1️⃣ Pick your MAIN panel.
Its username, email and password become the shared login for the panels you choose next.`,
    [...panelsOf(id).map((n) => [btn(label(n), 'cmain:' + n)]), cancelRow]);
}
function combinePick(chat, id) {
  const c = combos.get(id);
  return cardMessage(chat, `🔗 MAIN PANEL: #${numberOf(users[c.main])}
👤 ${c.main}

2️⃣ Tap the panels you want to move onto this login, then press Continue.
Selected: ${c.picked.size}`,
    [...panelsOf(id).filter((n) => n !== c.main).map((n) => [btn(`${c.picked.has(n) ? '☑️' : '⬜'} ${label(n)}`, 'ctog:' + n)]), [btn('➡️ Continue', 'cnext')], cancelRow]);
}
async function combineAction(chat, id, action, name) {
  if (action === 'combine') { delete screen[chat]; return combineStart(chat, id); }
  if (action === 'cmain') {
    if (!panelsOf(id).includes(name)) return combineStart(chat, id);
    combos.set(id, { main: name, picked: new Set() });
    return combinePick(chat, id);
  }
  const c = combos.get(id), own = panelsOf(id);
  if (!c || !own.includes(c.main)) return combineStart(chat, id);
  c.picked = new Set([...c.picked].filter((n) => own.includes(n)));
  if (action === 'ctog') {
    if (own.includes(name) && name !== c.main && !c.picked.delete(name)) c.picked.add(name);
    return combinePick(chat, id);
  }
  if (!c.picked.size) return combinePick(chat, id);
  const moving = [...c.picked];
  if (action === 'cnext') return cardMessage(chat, `⚠️ CONFIRM COMBINE

Main login: #${numberOf(users[c.main])} (${c.main})
Moving: ${moving.map((n) => '#' + numberOf(users[n])).join(', ')}

• You will log in to the panel with the MAIN panel's username and password.
• The old logins of the moved panels stop working.
• Each panel keeps its own expiry and renewal.
• Only the owner can undo this.`, [[btn('✅ Yes, combine', 'cyes'), ...cancelRow]]);
  combos.delete(id);
  const count = moving.length + 1;
  await tg('sendMessage', { chat_id: chat, text: `⏳ Combining ${count} panels...` });
  const line = (n) => `${label(n)} · owner ${users[n].tg} · server ${numberOf(users[n])}`;
  await tg('sendMessage', { chat_id: chat, text: `🔗 Checking ${count} panels...

👑 MAIN ${line(c.main)}
${moving.map((n) => '➕ ' + line(n)).join('\n')}

Wrong panel? The owner can undo with /uncombine ${[c.main, ...moving].map((n) => numberOf(users[n])).join(' ')}` });
  delete users[c.main].login;
  for (const n of moving) {
    for (const other of Object.values(users)) if (other.login === n) other.login = c.main;
    users[n].login = c.main;
  }
  delete users[c.main].login;
  // moved panels lose their old web sessions
  for (const [sid, n] of sessions) if (moving.includes(n)) sessions.delete(sid);
  save(); note(id, `combined ${moving.join(', ')} into ${c.main}`);
  return tg('sendMessage', { chat_id: chat, text: `🔗 COMBINE FINISHED

👤 Shared login: ${c.main}
📧 farabi+${c.main}@gmail.com
🌐 ${linkOf(c.main) || '-'}

✅ Moved onto #${numberOf(users[c.main])}'s login: ${moving.map((n) => `#${numberOf(users[n])} (${n})`).join(', ')}

🔑 The password is the one for panel #${numberOf(users[c.main])}'s login (use 🔑 Reset Password in 📊 My Panels to change it).
📅 Each panel keeps its own expiry and renewal.` });
}
function uncombine(chat, numbers) {
  const hit = Object.keys(users).filter((n) => numbers.includes(numberOf(users[n])));
  const undone = Object.keys(users).filter((n) => users[n].login && (hit.includes(n) || hit.includes(users[n].login)));
  for (const n of undone) delete users[n].login;
  if (undone.length) { sessions.clear(); save(); }
  return say(chat, undone.length ? `✅ আলাদা করা হয়েছে: ${undone.join(', ')}` : 'কোনো combined প্যানেল পাওয়া যায়নি');
}
async function myPanel(chat, id) {
  const mine = panelsOf(id);
  const create = [btn('🖥 Create Panel', 'create')];
  if (!mine.length) return ui(chat, 'My Panels', { text: 'কোনো প্যানেল নেই', rows: [create, back] });
  for (const n of mine) await panelCard(chat, n, true);
  if (mine.length > 1) await cardMessage(chat, '🔗 Have more than one panel? Combine them so you log in once and see all your servers together.', [[btn('🔗 Combine Panels', 'combine')]], true);
}
// "Same login as" line for combined panels
function sameLogin(name) {
  const others = group(loginName(name)).filter((n) => n !== name);
  return others.length ? `\n🔗 Same login as: ${others.map((n) => '#' + numberOf(users[n])).join(', ')}` : '';
}
function detailsCard(chat, name) {
  const u = users[name], p = procs[name], login = loginName(name);
  const status = expired(name) ? 'expired' : !p ? 'offline' : Date.now() - p.at < 30000 ? 'starting' : 'running';
  const date = new Date(u.exp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' });
  const text = `╔══════════════════════════╗
   📋 PANEL #${numberOf(u)} DETAILS
╚══════════════════════════╝

🆔 Server ID: ${numberOf(u)}
🌐 Panel URL:
${linkOf(name) || '-'}

👤 Username: ${login}
📧 Email: farabi+${login}@gmail.com
📌 Status: ${status}
⏳ Expires: ${date} (${left(u.exp)})
🖥️ Node: 1
🎮 Egg: ${u.type === 'py' ? 'Python 3' : 'NodeJS ' + u.node}`;
  return cardMessage(chat, text, [[btn('⬅️ Back', 'show:' + name)]]);
}
// ---------- live usage ----------
const live = new Map(); // chat -> marker of the screen that is updating itself
const bar = (used, max) => { const n = max ? Math.min(8, Math.ceil((used / max) * 8)) : 0; return '▰'.repeat(n) + '▱'.repeat(8 - n); };
async function usageText(name, problem) {
  const u = users[name], p = procs[name], unlimited = gbOf(name) === UNLIMITED;
  const status = expired(name) ? '⛔ Expired' : !p ? '🔴 Offline' : Date.now() - p.at < 30000 ? '🟡 Starting' : '🟢 Running';
  const ram = p?.mem || 0, cpu = p?.cpu || 0, disk = Number(await usedMB(name)) || 0;
  return `📊 PANEL #${numberOf(u)} · LIVE

${status}

🧠 RAM   ${bar(ram, unlimited ? 0 : ramOf(name))}
      ${ram} MB / ${unlimited ? '∞' : ramOf(name) + ' MB'}

⚡ CPU   ${bar(cpu, 100)}
      ${cpu.toFixed(1)}% / ∞

💾 Disk  ${bar(disk, unlimited ? 0 : gbOf(name) * 1024)}
      ${disk} MB / ${unlimited ? '∞' : gbOf(name) + ' GB'}

🌐 ↓ —   ↑ —

🕒 Updates by itself for about a minute.${problem ? `\n\n⚠️ ${problem}` : ''}${!p && logs[name] ? `\n\n📜 Last log:\n${logs[name].slice(-700).trim()}` : ''}`;
}
async function liveUsage(chat, name, problem = '') {
  const marker = {};
  live.set(chat, marker);
  const keys = [[btn('▶️ Start', 'ustart:' + name), btn('⏸ Stop', 'ustop:' + name), btn('🔄 Restart', 'urestart:' + name)],
    [btn('🔄 Refresh', 'urefresh:' + name)], [btn('⬅️ Back', 'show:' + name)]];
  await cardMessage(chat, await usageText(name, problem), keys);
  const message_id = screen[chat];
  let rounds = 12; // every 5 seconds
  const tick = async () => {
    if (live.get(chat) !== marker || !users[name]) return;
    const text = await usageText(name, problem);
    if (live.get(chat) !== marker) return; // a button was pressed meanwhile
    await tg('editMessageText', { chat_id: chat, message_id, text, reply_markup: { inline_keyboard: keys } });
    if (--rounds) setTimeout(next, 5000);
  };
  const next = () => tick().catch((e) => console.error('live:', e.message));
  if (message_id) setTimeout(next, 5000);
}
async function panelAction(chat, id, action, name) {
  const u = users[name];
  const ret = [btn('⬅️ Back', 'show:' + name)];
  const show = (title, opts) => ui(chat, title, { ...opts, rows: [...(opts.rows || []), ret] });
  try {
    if (action === 'show') return panelCard(chat, name);
    if (action === 'start') { launch(name, ''); return panelCard(chat, name); }
    if (action === 'stop') { userStop(name); return panelCard(chat, name); }
    if (action === 'restart') { stop(name); launch(name, ''); return panelCard(chat, name); }
    if (action === 'alerts') { u.noAlert = !u.noAlert; save(); return panelCard(chat, name); }
    if (action === 'auto') { u.auto = !u.auto; save(); return panelCard(chat, name); }
    if (action === 'renew') {
      const gb = gbOf(name);
      return show('🔄 Renew', { text: `${name} · ${sizeName(gb)} · ${PLAN_DAYS} দিন\n${id === OWNER ? 'Free for owner' : `দাম: ${PLANS[gb]} pts, আপনার আছে ${points(id)} pts`}`, rows: [[btn('✅ Confirm Renew', `gb${gb}:${name}`)]] });
    }
    if (action === 'plan') return chooseSize(chat, id, name);
    if (action === 'usage') { delete screen[chat]; return liveUsage(chat, name); }
    if (action === 'urefresh') return liveUsage(chat, name);
    if (['ustart', 'ustop', 'urestart'].includes(action)) {
      let problem = '';
      try {
        if (action === 'ustop') userStop(name); else if (action === 'urestart') stop(name);
        if (action !== 'ustop' && !procs[name]) launch(name, '');
      } catch (e) { problem = e.message.slice(0, 300); }
      return liveUsage(chat, name, problem);
    }
    if (action === 'details') { delete screen[chat]; return detailsCard(chat, name); }
    if (action === 'tools') return show('🧰 Panel Tools', { rows: [[btn('📜 Logs', 'logs:' + name), btn('🧹 Clear Logs', 'clear:' + name)], [btn('📦 Reinstall Packages', 'reinstall:' + name)]] });
    if (action === 'clear') { logs[name] = ''; return show('🧹 Logs', { text: 'Log পরিষ্কার হয়েছে' }); }
    if (action === 'logs') return show('📜 Logs', { text: (logs[name] || 'কোনো log নেই').slice(-3000), rows: [[btn('🔄 Refresh', 'logs:' + name)]] });
    if (action === 'reinstall') {
      stop(name); wait[name] = Date.now() + 90000;
      await asUser(name, 'rm', ['-rf', '--', './node_modules', './.venv']);
      launch(name, '');
      return show('📦 Reinstall', { text: 'Package আবার install হচ্ছে, Logs দেখুন' });
    }
    if (action === 'file') {
      steps[id] = { step: 'main', name };
      return show('⚙️ Start File / Run Command', { text: `এখনকার start file: ${u.main || 'auto'}\n\nনতুন ফাইলের নাম পাঠান (যেমন index.js বা main.py)।\nচালু প্রোগ্রামে command পাঠাতে লিখুন: > command` });
    }
  } catch (e) {
    return show('❌ Error', { text: e.message.slice(0, 500) });
  }
}
function fileStep(chat, name, text) {
  if (!users[name]) return;
  if (text.startsWith('>')) {
    if (!procs[name]) return say(chat, 'আগে Start করুন');
    procs[name].child.stdin.write(text.slice(1).trim().slice(0, 2000) + '\n');
    return say(chat, 'Command পাঠানো হয়েছে, Panel Tools → Logs দেখুন');
  }
  try { safePath(text); } catch (e) { return say(chat, e.message); }
  users[name].main = text; save();
  return panelCard(chat, name);
}
// auto-renew in the last hour before expiry, only if the points are there
setInterval(() => {
  for (const [name, u] of Object.entries(users)) {
    if (!u.auto || u.exp - Date.now() > 36e5 || !offer(u.tg, 'paid', gbOf(name))) continue;
    consume(u.tg, 'paid', gbOf(name));
    u.exp = Math.max(u.exp, Date.now()) + PLAN_DAYS * 864e5; save();
    note(u.tg, `auto-renewed ${name}`);
  }
}, 60000);

const askDelete = (chat, id, n) => panelsOf(id).includes(n)
  ? ui(chat, '🗑 Delete', { text: `${n} প্যানেলের সব ফাইল মুছে যাবে। নিশ্চিত?`, rows: [[btn('হ্যাঁ, মুছুন', 'delyes:' + n, 'danger'), btn('না', 'show:' + n)]] })
  : myPanel(chat, id);

// ---------- support, tickets, buying points ----------
// ---------- join before use ----------
const gate = (chat, note = '') => ui(chat, '🔐 VERIFY TO CONTINUE', {
  photo: START_PHOTO,
  text: `${note}নিচের সব channel ও group-এ join করুন, তারপর VERIFY চাপুন 👇`,
  rows: [...CHANNELS.map((c, i) => [{ text: i < 2 ? `📢 CHANNEL ${i + 1}` : `👥 GROUP ${i - 1}`, url: 'https://t.me/' + c.slice(1) }]), [btn('✅ VERIFY', 'verify')]],
});
async function joined(id) {
  if (id === OWNER) return true;
  for (const channel of CHANNELS) {
    const r = await tg('getChatMember', { chat_id: channel, user_id: Number(id) });
    if (!r.ok) {
      console.error('join check:', channel, r.description);
      await ui(OWNER, '⚠️ Verify কাজ করছে না', { fresh: true, text: `বটকে ${channel}-এ admin করুন।\n${r.description}` });
      return false;
    }
    if (!(['creator', 'administrator', 'member'].includes(r.result.status) || r.result.is_member)) return false;
  }
  return true;
}
const allowed = (id) => id === OWNER || !!members[id]?.verified;
// the inviter is paid only after the friend has verified
async function payRef(id) {
  const ref = member(id).ref;
  if (!ref || !members[ref]) return;
  delete member(id).ref;
  members[ref].pts = points(ref) + REF_PTS; earned(ref, REF_PTS); members[ref].refs++; (members[ref].refAt ||= []).push(Date.now()); note(ref, `new refer +${REF_PTS} pts`);
  await plain(ref, `🎉 New referral! +${REF_PTS}pts`);
}
async function verify_(chat, id, first) {
  if (!(await joined(id))) return gate(chat, '❌ আপনি এখনো সব channel ও group-এ join করেননি।\n\n');
  member(id).verified = true; keep(); await payRef(id);
  return menu(chat, id, first);
}

const BKASH_NUMBER = '01335373877';
// rupees -> points
const PACKS = { 10: 100, 20: 200, 30: 400, 40: 600, 50: 800, 60: 1000, 70: 1200, 80: 1400, 90: 1600, 100: 1800 };
const jsonFile = (n) => { const f = path.join(DATA, n); return [fs.existsSync(f) ? JSON.parse(fs.readFileSync(f)) : {}, (v) => fs.writeFileSync(f, JSON.stringify(v), { mode: 0o600 })]; };
const [orders, saveOrders] = jsonFile('orders.json');
const [tickets, saveTickets] = jsonFile('tickets.json'); // owner's message id -> user who wrote it
const [cache, saveCache] = jsonFile('cache.json');

const helpPage = (chat, title, text, extra = []) => ui(chat, title, { text, rows: [...extra, [btn('⬅️ Back', 'support')]] });
const support = (chat) => ui(chat, '🆘 SUPPORT CENTER', {
  text: 'How can we help you today?\n\n👇 Choose a topic below:',
  rows: [
    [btn('🖥 How to create a panel?', 'h_create', 'primary')],
    [btn('💰 How to get points?', 'h_points', 'primary')],
    [btn('🗑 How to delete a panel?', 'h_delete', 'danger')],
    [btn('🔑 Forgot my password', 'h_pass', 'primary')],
    [btn('💼 What is ADP?', 'h_adp', 'primary')],
    [{ text: '🔔 Message the Owner', url: OWNER_LINK }],
    [btn('🎫 Open a Ticket', 'ticket', 'primary')],
    [btn('❌ Close', 'close', 'danger')],
    [btn('⬅️ Back', 'menu')],
  ],
});

const buyPage = (chat) => {
  const list = Object.entries(PACKS).map(([rs, pts]) => btn(`৳${rs}=${pts}pts`, 'buy:' + rs));
  const rows = [];
  for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2));
  return ui(chat, '💎 𝐕𝐈𝐏 𝐁𝐔𝐘 𝐏𝐎𝐈𝐍𝐓𝐒 👑', { text: '╭━━━༺👑༻━━━╮\n⚡ 𝐀𝐩𝐧𝐚𝐫 𝐏𝐚𝐜𝐤 𝐒𝐞𝐥𝐞𝐜𝐭 𝐊𝐨𝐫𝐮𝐧 👇\n╰━━━༺👑༻━━━╯', rows: [...rows, back] });
};

// the QR file is uploaded to Telegram once, after that its file_id is reused
async function fileId(key, file) {
  if (cache[key]) return cache[key];
  const form = new FormData();
  form.set('chat_id', OWNER); form.set('disable_notification', 'true');
  form.set('photo', new Blob([fs.readFileSync(path.join(__dirname, file))], { type: 'image/jpeg' }), file);
  const r = await (await fetch(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) })).json();
  if (!r.ok) throw new Error(r.description);
  cache[key] = r.result.photo.at(-1).file_id; saveCache(cache);
  await tg('deleteMessage', { chat_id: OWNER, message_id: r.result.message_id }).catch(() => {});
  return cache[key];
}
const qrFileId = () => fileId('bkash', 'bkash.jpg');
const methodPage = (chat, rs) => {
  if (!Object.hasOwn(PACKS, rs)) return buyPage(chat);
  return ui(chat, '╭━━━༺👑༻━━━╮', {
    text: '☠️ 𝐊𝐈𝐒𝐄 𝐏𝐀𝐘𝐌𝐄𝐍𝐓 𝐊𝐎𝐑𝐁𝐄𝐍? 💸\n╰━━━༺👑༻━━━╯\n\n⚡ 𝐀𝐩𝐧𝐚𝐫 𝐏𝐫𝐞𝐟𝐞𝐫𝐫𝐞𝐝 𝐏𝐚𝐲𝐦𝐞𝐧𝐭 𝐌𝐞𝐭𝐡𝐨𝐝 𝐒𝐞𝐥𝐞𝐜𝐭 𝐊𝐨𝐫𝐮𝐧! 👈☠️',
    rows: [[btn('Nagad', 'nagad:' + rs), btn('bKash', 'bkash:' + rs)], [btn('⬅️ Back', 'buypts')]],
  });
};
const NAGAD_NUMBER = '01335373877';
const nagadPage = (chat, rs) => {
  if (!Object.hasOwn(PACKS, rs)) return buyPage(chat);
  return ui(chat, '╭━━━༺💸༻━━━╮', {
    text: `        𝐍𝐀𝐆𝐀𝐃 𝐏𝐀𝐘𝐌𝐄𝐍𝐓\n╰━━━༺💸༻━━━╯\n\n⚡ ৳${rs} = ${PACKS[rs]} PTS\n\n📱 Nagad Number: ${NAGAD_NUMBER}\n💰 Send Money করুন।\n👑 Payment শেষে Screenshot পাঠান।\n⚡ 𝐅𝐀𝐒𝐓 & 𝐒𝐄𝐂𝐔𝐑𝐄 𝐏𝐀𝐘𝐌𝐄𝐍𝐓 ☠️`,
    rows: [[{ text: '📋 𝐂𝐎𝐏𝐘 𝐍𝐔𝐌𝐁𝐄𝐑 ✅', copy_text: { text: NAGAD_NUMBER } }], [btn('✅ I HAVE PAID', 'paid:' + rs)], [btn('⬅️ Back', 'buy:' + rs)]],
  });
};
async function payPage(chat, rs) {
  if (!Object.hasOwn(PACKS, rs)) return buyPage(chat);
  const title = '💎 𝐕𝐈𝐏 𝐏𝐀𝐘𝐌𝐄𝐍𝐓 💸';
  const text = `⚡ ৳${rs} = ${PACKS[rs]} PTS\n\n📲 QR Scan করে ৳${rs} পাঠান।\n✅ তারপর "I HAVE PAID" চাপুন।\n📸 Payment Screenshot দিন।\n\n🏦 Number: ${BKASH_NUMBER}\n📋 Copy ✅\n\n☠️ 𝐏𝐀𝐘 & 𝐄𝐍𝐉𝐎𝐘 𝐕𝐈𝐏 𝐒𝐄𝐑𝐕𝐈𝐂𝐄 👑`;
  const rows = [[{ text: '📋 Copy Number', copy_text: { text: BKASH_NUMBER } }], [btn('✅ I HAVE PAID', 'paid:' + rs)], [btn('⬅️ Back', 'buy:' + rs)]];
  const photo = await qrFileId();
  const r = await tg('sendRichMessage', { chat_id: chat, rich_message: { blocks: [
    { type: 'photo', photo: { type: 'photo', media: photo } }, { type: 'heading', size: 3, text: title },
    { type: 'paragraph', text }, ...rows.map((buttons) => ({ type: 'buttons', align: 'center', buttons })),
  ] } });
  // the QR must arrive even if the rich message is refused
  if (!r.ok) await tg('sendPhoto', { chat_id: chat, photo, caption: `${title}\n\n${text}`, reply_markup: { inline_keyboard: rows } });
}

const who = (from) => `${from.first_name || ''}${from.username ? ' @' + from.username : ''} (ID ${from.id})`;
// the message a user sends after "Open a Ticket" or "I have paid"
async function incoming(m, id, s) {
  const chat = m.chat.id;
  if (s.step === 'proof') {
    if (!m.photo && !m.document) return ui(chat, '📸 Screenshot', { fresh: true, text: 'payment screenshot (ছবি) পাঠান', rows: [[btn('❌ Cancel', 'menu', 'danger')]] });
    const oid = crypto.randomBytes(5).toString('hex');
    const c = await tg('copyMessage', { chat_id: OWNER, from_chat_id: chat, message_id: m.message_id });
    if (!c.ok) return say(chat, 'পাঠানো যায়নি, আবার চেষ্টা করুন');
    delete steps[id];
    const adp = s.rs === 'adp', rs = adp ? ADP_PRICE : s.rs;
    orders[oid] = { user: id, rs, pts: adp ? 0 : PACKS[s.rs], adp }; saveOrders(orders);
    await ui(OWNER, '💰 Payment Request', { fresh: true,
      table: [['User', who(m.from)], ['Amount', `৳${rs}`], adp ? ['Item', 'ADP'] : ['Points', PACKS[s.rs]]],
      text: 'আগে bKash / Nagad-এ টাকা এসেছে কিনা দেখুন। Screenshot নকল হতে পারে।',
      rows: [[btn('✅ Approve', 'ok:' + oid, 'success'), btn('❌ Reject', 'no:' + oid, 'danger')]] });
    return ui(chat, '⏳ 𝐏𝐀𝐘𝐌𝐄𝐍𝐓 𝐏𝐄𝐍𝐃𝐈𝐍𝐆 💎', { fresh: true, text: '    @Xmdfarabiahmed02\n\n👑 Owner Verify করলেই Points Add হবে! ⚡\n\n☠️ 𝐏𝐋𝐄𝐀𝐒𝐄 𝐖𝐀𝐈𝐓...⏳🫶', rows: [back] });
  }
  const head = await tg('sendMessage', { chat_id: OWNER, text: `🎫 New Ticket\n${who(m.from)}\n\nউত্তর দিতে এই মেসেজে reply করুন।` });
  const c = await tg('copyMessage', { chat_id: OWNER, from_chat_id: chat, message_id: m.message_id });
  if (!head.ok || !c.ok) return say(chat, 'পাঠানো যায়নি, আবার চেষ্টা করুন');
  delete steps[id];
  tickets[head.result.message_id] = id; tickets[c.result.message_id] = id; saveTickets(tickets);
  return ui(chat, '✅ Ticket Sent', { fresh: true, text: 'আপনার মেসেজ Owner-এর কাছে পৌঁছেছে।', rows: [back] });
}
async function decide(chat, oid, approve) {
  const o = Object.hasOwn(orders, oid) ? orders[oid] : null;
  if (!o) return say(chat, 'এই request আগেই শেষ করা হয়েছে');
  delete orders[oid]; saveOrders(orders);
  if (o.adp) {
    if (approve) note(o.user, `bought ADP (৳${o.rs})`);
    await ui(o.user, approve ? '✅ Payment Approved' : '❌ Payment Rejected', { fresh: true,
      text: approve ? 'ADP access দেওয়ার জন্য Owner আপনার সাথে যোগাযোগ করবেন: @Xmdfarabiahmed02' : `৳${o.rs} payment পাওয়া যায়নি। Support থেকে ticket খুলুন।`, rows: [back] });
    return ui(chat, approve ? '✅ Approved' : '❌ Rejected', { text: `ID ${o.user} · ৳${o.rs} · ADP` });
  }
  if (approve) { member(o.user).pts = points(o.user) + o.pts; earned(o.user, o.pts); note(o.user, `bought ${o.pts} pts (৳${o.rs})`); }
  await ui(o.user, approve ? '✅ Payment Approved' : '❌ Payment Rejected', { fresh: true,
    text: approve ? `+${o.pts} pts\nBalance: ${points(o.user)} pts` : `৳${o.rs} payment পাওয়া যায়নি। সমস্যা হলে Support থেকে ticket খুলুন।`, rows: [back] });
  return ui(chat, approve ? '✅ Approved' : '❌ Rejected', { text: `ID ${o.user} · ৳${o.rs} · ${o.pts} pts` });
}
// "Login / Reset Password" page
function loginPage(chat, id, name) {
  if (!panelsOf(id).includes(name)) return support(chat);
  name = loginName(name);
  const text = `🔑 LOGIN — PANEL #${numberOf(users[name])}

🌐 Panel: ${linkOf(name) || '-'}
👤 Username: ${name}
📧 Email: farabi+${name}@gmail.com

Forgot your password? Reset it below.`;
  return cardMessage(chat, text, [[btn('🔄 Reset Password', 'newpass:' + name)], [btn('⬅️ Back', 'show:' + name)]]);
}
function askNewPassword(chat, id, name) {
  if (!panelsOf(id).includes(name)) return support(chat);
  name = loginName(name);
  steps[id] = { step: 'newpass', name };
  const text = `🔄 RESET PASSWORD — Panel #${numberOf(users[name])}

Send your NEW password (min 8 characters),
or send "random" and I'll make a strong one.

🧹 I delete your message right after, for safety.
❌ /cancel to abort.`;
  return cardMessage(chat, text, [[btn('⬅️ Back', 'login:' + name)]]);
}
function setPassword(chat, id, name, typed) {
  if (!panelsOf(id).includes(name)) return support(chat);
  name = loginName(name);
  const random = typed.trim().toLowerCase() === 'random';
  const pw = random ? crypto.randomBytes(9).toString('base64url') : typed;
  const back_ = [btn('⬅️ Back', 'show:' + name)];
  if (pw.length < 8 || /\s/.test(pw)) return cardMessage(chat, '❌ Password must be at least 8 characters, no spaces. Try again or /cancel.', [back_]);
  delete steps[id];
  users[name].pass = hash(pw); creds.set(name, pw); save(); note(id, `password reset ${name}`);
  for (const [sid, n] of sessions) if (n === name) sessions.delete(sid);
  const text = `✅ Password changed!

Log in at ${linkOf(name) || '-'} with your new password.${random ? `\n\n🔑 ${pw}` : ''}`;
  return cardMessage(chat, text, [...(random ? [[{ text: '🔑 Copy Password', copy_text: { text: pw } }]] : []), back_]);
}

function balancePage(chat, id) {
  const b = (rs) => btn(`💰 ৳${rs} → ${PACKS[rs]} pts`, 'buy:' + rs);
  return ui(chat, `₿ Balance: ${points(id)} pts`, {
    text: '🎁 Referral: /ref',
    rows: [[b(10), b(20)], [b(50), b(60)], [b(100)], [btn('💳 bKash', 'pick:bkash')], [btn('💸 Nagad', 'pick:nagad')], back],
  });
}
// pay method chosen first: then pick the pack
function pickPack(chat, method) {
  const list = Object.entries(PACKS).map(([rs, pts]) => btn(`💰 ৳${rs} → ${pts} pts`, method + ':' + rs));
  const rows = [];
  for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2));
  return ui(chat, method === 'bkash' ? '💳 bKash' : '💸 Nagad', { text: 'কত টাকার Pts নিবেন? 👇', rows: [...rows, [btn('⬅️ Back', 'balance')]] });
}

function leaderboard(chat, id, by = 'points') {
  const week = Date.now() - 7 * 864e5;
  const score = {
    points: (u) => points(u),
    all: (u) => Math.max(member(u).total || 0, points(u)),
    week: (u) => (member(u).gains || []).reduce((sum, [t, n]) => sum + (t > week ? n : 0), 0),
  }[by];
  const list = Object.keys(members).map((u) => [u, score(u)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const medal = ['🥇', '🥈', '🥉'];
  const lines = list.slice(0, 10).map(([u, v], i) => `${medal[i] || i + 1 + '.'} ${member(u).name || 'User …' + u.slice(-4)} — ${v} pts`);
  const rank = list.findIndex(([u]) => u === id) + 1;
  const tab = (key, label) => btn((by === key ? '✔ ' : '') + label, 'top:' + key);
  const title = { points: 'Top Balances', all: 'All-time', week: 'This Week' }[by];
  return ui(chat, `🏆 LEADERBOARD — ${title}`, {
    text: `${lines.join('\n') || 'এখনো কেউ নেই'}\n\n🎯 Your rank: ${rank ? `#${rank} (${list[rank - 1][1]} pts)` : '-'}`,
    rows: [[tab('points', '💰 Points'), tab('all', '👥 All-time'), tab('week', '📅 Week')], back],
  });
}
const developer = (chat) => ui(chat, '👨‍💻 Developer', { text: '@Xmdfarabiahmed02', rows: [[{ text: '💬 Message Developer', url: 'https://t.me/Xmdfarabiahmed02' }], back] });

const pages = {
  dev: developer,
  buypts: buyPage,
  h_create: (chat) => helpPage(chat, '🖥 Create a panel', '1. Create Panel চাপুন\n2. NodeJS বা Python বেছে নিন\n3. সাইজ বেছে নিন\n4. username আর password দিন', [[btn('🖥 Create Panel', 'create', 'success')]]),
  h_points: (chat) => helpPage(chat, '💰 Get points', `১. Invite & Earn: প্রতি refer ${REF_PTS} pts\n২. Buy Points: ৳10 থেকে ৳100`, [[btn('Invite & Earn', 'invite', 'primary'), btn('💳 Buy Points', 'buypts', 'success')]]),
  h_delete: (chat) => helpPage(chat, '🗑 Delete a panel', 'My Panels খুলে প্যানেলের পাশে Delete চাপুন। সব ফাইল মুছে যাবে।', [[btn('My Panels', 'my', 'primary')]]),
  h_pass: (chat, id) => helpPage(chat, '🔑 Forgot password', panelsOf(id).length ? 'নতুন password পেতে প্যানেল বেছে নিন 👇' : 'আপনার কোনো প্যানেল নেই।', panelsOf(id).map((n) => [btn(`Reset ${n}`, 'reset:' + n, 'danger')])),
  h_adp: (chat) => helpPage(chat, '💼 What is ADP?', 'ADP সম্পর্কে জানতে Owner-কে মেসেজ দিন।', [[{ text: '💬 Contact Owner', url: OWNER_LINK }]]),
  ticket: (chat, id) => { steps[id] = { step: 'ticket' }; return ui(chat, '🎫 Open a Ticket', { text: 'আপনার সমস্যা লিখে পাঠান (লেখা, ছবি, ভিডিও সব চলবে)', rows: [[btn('❌ Cancel', 'support', 'danger')]] }); },
  close: async (chat) => { await tg('deleteMessage', { chat_id: chat, message_id: screen[chat] }); delete screen[chat]; },
  balance: balancePage,
  vip: (chat) => contact(chat, '👑 VIP', 'VIP প্ল্যানের জন্য মালিকের সাথে কথা বলুন।'),
  vps: (chat) => contact(chat, '╭━━━༺🖥༻━━━╮', '        亗 𝐁𝐔𝐘 𝐕𝐏𝐒 亗\n╰━━━༺💎༻━━━╯\n🚀 VPS নিতে Owner-এর সাথে যোগাযোগ করুন।\n💬 𝐂𝐎𝐍𝐓𝐀𝐂𝐓 𝐎𝐖𝐍𝐄𝐑 👑\n☠️ 𝐅𝐀𝐑𝐀𝐁𝐈 𝐏𝐀𝐍𝐄𝐋 ⚡'),
  adp: adpPage,
  support,
  history: (chat, id) => ui(chat, 'History', { text: member(id).history.join('\n') || 'কিছু নেই', rows: [back] }),
  more: (chat) => ui(chat, 'More Features', { rows: [[btn('🖥 My Panel', 'my')], back] }),
  help: (chat) => ui(chat, '╭━━━༺👑༻━━━╮', { text: '亗𝐅𝐀𝐑𝐀𝐁𝐈〆𝐏𝐀𝐍𝐄𝐋⏳\n╰━━━༺💎༻━━━╯\n🚀 𝐂𝐑𝐄𝐀𝐓𝐄 𝐘𝐎𝐔𝐑 𝐏𝐀𝐍𝐄𝐋\n➊ Create Panel → NodeJS → 1GB – Unlimited\n➋ Username & Password দিন।\n➌ Visit Panel থেকে Login করুন।\n⚠️ যত ইচ্ছা Panel খোলা যাবে, pts লাগবে।\n╭━━━༺🎁༻━━━╮\n        𝐅𝐑𝐄𝐄 𝐓𝐈𝐌𝐄\n╰━━━༺🎁༻━━━╯\n⏳ Free Trial: ৪ দিন (একবার মাত্র)\n💎 100–3000 PTS = ৩০ দিন\n━━━━━━━━━━━━━━\n👑 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐅𝐀𝐑𝐀𝐁𝐈\n☠️ 𝐏𝐑𝐄𝐌𝐈𝐔𝐌 𝐏𝐀𝐍𝐄𝐋 𝐒𝐄𝐑𝐕𝐈𝐂𝐄 ⚡', rows: [back] }),
  invite, my: myPanel, create: chooseType, node: (chat, id) => { kinds[id] = 'node'; return chooseSize(chat, id); }, py: (chat, id) => { kinds[id] = 'py'; return chooseSize(chat, id); }, free: (chat, id) => { delete kinds[id]; return beginCreate(chat, id, 'free'); },
  give: (chat, id) => { if (id !== OWNER) return; steps[id] = { step: 'give' }; return ui(chat, '➕ Give Points', { text: `লিখুন: @username 200\nএকবারে সর্বোচ্চ ${MAX_GIVE} pts`, rows: nav }); },
};
const ADP_PRICE = 2000;
function adpPage(chat) {
  const text = `╔══════════════════════════╗
   💼 BUY ADP
╚══════════════════════════╝

🎖️ ADP gives you FULL ADMIN access:
• Create unlimited servers
• Manage users
• Full panel access

💰 Price:${ADP_PRICE}
🪙 USDT: $4
⭐ Stars: 250 (paid to the owner,
@Xmdfarabiahmed02
👇 Choose payment method:`;
  return cardMessage(chat, text, [[btn('💳 Pay with bKash', 'adpay:bkash')], [btn('💳 Pay with Nagad', 'adpay:nagad')],
    [{ text: '👨‍💻 Developer', url: OWNER_LINK }], [btn('❌ Cancel', 'menu')], back], true);
}
function adpPay(chat, method) {
  const nagad = method === 'nagad', number = nagad ? NAGAD_NUMBER : BKASH_NUMBER;
  return cardMessage(chat, `💼 BUY ADP · ${nagad ? 'Nagad' : 'bKash'}\n\n📱 Number: ${number}\n💰 ৳${ADP_PRICE} Send Money করুন।\n📸 তারপর "I HAVE PAID" চেপে Screenshot পাঠান।`,
    [[{ text: '📋 Copy Number', copy_text: { text: number } }], [btn('✅ I HAVE PAID', 'paid:adp')], [btn('⬅️ Back', 'adp')]]);
}
function contact(chat, title, text) {
  return ui(chat, title, { text, rows: [[{ text: '💬 Contact Owner', url: OWNER_LINK }], back] });
}

const findMember = (who) => {
  const key = String(who || '').replace(/^@/, '').toLowerCase();
  if (!key) return '';
  return members[key] ? key : Object.keys(members).find((k) => members[k].username === key) || '';
};
const handle = (id) => (members[id]?.username ? '@' + members[id].username : members[id]?.name || `ID ${id}`);
const num = (n) => n.toLocaleString('en-US');
const plain = (chat_id, text, rows = [back]) => tg('sendMessage', { chat_id, text, reply_markup: { inline_keyboard: rows } });

const giftMenu = (chat) => ui(chat, '🎁 Gift', { text: 'কী গিফট করবেন? 👇', rows: [[btn('💎 Pts', 'giftpts', 'success'), btn('🖥 Panel', 'giftpanel', 'success')], back] });
const giftHelp = (chat) => plain(chat, `🎁 𝐆𝐈𝐅𝐓 𝐏𝐓𝐒 𝐂𝐎𝐌𝐌𝐀𝐍𝐃

"/gift @Xmdfarabiahmed02 500"

💎 Amount: 500 PTS
👤 Receiver: @Xmdfarabiahmed02

亗 𝐅𝐀𝐑𝐀𝐁𝐈 𝐏𝐀𝐍𝐄𝐋`);

async function giftPts(chat, id, who, amount) {
  const n = Number(amount), to = findMember(who);
  if (!who || !amount) return giftHelp(chat);
  if (!Number.isInteger(n) || n < 1 || n > MAX_GIVE) return plain(chat, `❌ ১ থেকে ${MAX_GIVE} pts দিন`);
  if (!to) return plain(chat, '❌ এই username পাওয়া যায়নি। তাকে আগে বটে /start দিতে হবে।');
  if (to === id) return plain(chat, '❌ নিজেকে গিফট করা যাবে না');
  if (id !== OWNER && points(id) < n) return plain(chat, `❌ আপনার balance ${num(points(id))} PTS, এত pts নেই`);
  // both balances change before anything is sent, so the same pts cannot be spent twice
  if (id !== OWNER) member(id).pts = points(id) - n;
  member(to).pts = points(to) + n;
  note(id, `gifted ${n} pts to ${handle(to)}`); note(to, `gift +${n} pts from ${handle(id)}`); keep();
  await plain(to, `🎁✨ 𝐘𝐨𝐮 𝐑𝐞𝐜𝐞𝐢𝐯𝐞𝐝 𝐚 𝐆𝐢𝐟𝐭!
╭━━━━━━━━━━━━━━╮
👤 ${handle(id)}
🎁 Gift Amount : +${num(n)} PTS
💎 New Balance : ${num(points(to))} PTS
╰━━━━━━━━━━━━━━╯
💝 Someone gifted you points!
亗 𝐅𝐀𝐑𝐀𝐁𝐈 𝐏𝐀𝐍𝐄𝐋☠️`);
  return plain(chat, `💸 𝐏𝐎𝐈𝐍𝐓𝐒 𝐒𝐄𝐍𝐃 𝐒𝐔𝐂𝐂𝐄𝐒𝐒!
╭━━━━━━━━━━━━━━╮
👤 𝐓𝐨 : ${handle(to)}
🎁 𝐒𝐞𝐧𝐭 : +${num(n)} PTS
💎 𝐁𝐚𝐥𝐚𝐧𝐜𝐞 : ${id === OWNER ? 'Unlimited' : num(points(id)) + ' PTS'}
╰━━━━━━━━━━━━━━╯
✅ 𝐏𝐓𝐒 𝐓𝐑𝐀𝐍𝐒𝐅𝐄𝐑𝐑𝐄𝐃
亗 𝐅𝐀𝐑𝐀𝐁𝐈 𝐏𝐀𝐍𝐄𝐋 ☠️⏳`);
}

// ---------- gifting a panel ----------
// the receiver and type travel in the button data, so a normal Create Panel never turns into a gift
const giftAsk = (chat, id) => { steps[id] = { step: 'giftto' }; return plain(chat, '🖥 𝐆𝐈𝐅𝐓 𝐏𝐀𝐍𝐄𝐋\n\nযাকে প্যানেল দেবেন তার @username পাঠান', [[btn('❌ Cancel', 'menu', 'danger')]]); };
function giftTo(chat, id, who) {
  const to = findMember(who);
  if (!to || to === id) return plain(chat, to ? '❌ নিজেকে গিফট করা যাবে না' : '❌ এই username পাওয়া যায়নি। তাকে আগে বটে /start দিতে হবে।');
  if (panelsOf(to).length >= MAX_PANELS) return plain(chat, `❌ ${handle(to)} এর প্যানেল limit পূর্ণ`);
  return plain(chat, `🎁 ${handle(to)}\n\n🎯 Step 1 of 4: Choose Your Type`, [[btn('🟢 NodeJS Panel', `gtype:node:${to}`, 'primary')], [btn('🐍 Python Panel', `gtype:py:${to}`, 'primary')], back]);
}
function giftSize(chat, id, type, to) {
  const buttons = Object.entries(PLANS).map(([gb, pts]) => [btn(`${+gb === UNLIMITED ? 'Unlimited' : gb + 'GB'} · ${pts}pts`, `ggb:${gb}:${type}:${to}`, 'primary')]);
  return plain(chat, `🎯 Step 2 of 4: Choose Size\n\n${id === OWNER ? 'Free for owner' : `Your balance: ${points(id)} pts`}`, [...buttons, back]);
}
function giftName(chat, id, gb, type, to) {
  if (!PLANS[gb] || !members[to] || to === id) return giftAsk(chat, id);
  if (!offer(id, 'paid', gb)) return plain(chat, `❌ Not enough points.\n${gb} GB needs ${PLANS[gb]} pts, you have ${points(id)} pts.`);
  steps[id] = { step: 'user', mode: 'paid', gb, gift: { to, type: type === 'py' ? 'py' : 'node' } };
  return cardMessage(chat, USER_NOTE, [[btn('❌ Cancel', 'menu')]], true);
}

async function givePoints(chat, who, amount) {
  const key = String(who || '').replace(/^@/, '').toLowerCase(), n = Number(amount);
  const to = members[key] ? key : Object.keys(members).find((k) => members[k].username === key);
  const fail = (text) => ui(chat, '❌ Cancelled', { text, rows: [back] });
  if (!Number.isInteger(n) || n < 1 || n > MAX_GIVE) return fail(`১ থেকে ${MAX_GIVE} pts দিন`);
  if (!to) return fail('এই username পাওয়া যায়নি। তাকে আগে বটে /start দিতে হবে।');
  member(to).pts = points(to) + n; earned(to, n); note(to, `owner gave ${n} pts`);
  await plain(to, `🎁 You received +${n} pts!`);
  return ui(chat, '✅ পাঠানো হয়েছে', { text: `${who} +${n} pts\nতার balance: ${points(to)} pts`, rows: [back] });
}
function status(chat) {
  const names = Object.keys(users);
  const table = [['Panel', 'Telegram', 'GB', 'PTS'], ...names.map((n) => {
    const u = users[n], tgName = members[u.tg]?.username;
    const cost = u.tg === OWNER ? 'Owner' : u.mode === 'free' ? 'Free' : u.paid ?? '-';
    return [`${procs[n] ? '🟢' : expired(n) ? '⌛' : '🔴'} ${n}`, tgName ? '@' + tgName : u.tg, gbOf(n), cost];
  })];
  return ui(chat, '📊 Status', { fresh: true, table: names.length ? table : [],
    text: `মোট প্যানেল: ${names.length} | মোট GB: ${names.reduce((a, n) => a + gbOf(n), 0)} | খরচ PTS: ${names.reduce((a, n) => a + (users[n].paid || 0), 0)} | বট ইউজার: ${Object.keys(members).length}` });
}
async function ping(chat) {
  const t = Date.now();
  await tg('getMe', {});
  const s = Math.floor(process.uptime());
  const caption = `🏓 Pong!\nSpeed: ${Date.now() - t} ms\nUptime: ${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m ${s % 60}s`;
  const r = await tg('sendPhoto', { chat_id: chat, photo: START_PHOTO, caption });
  if (!r.ok) await tg('sendMessage', { chat_id: chat, text: caption });
}

// /sms: reply to any message, put /sms in a photo/video caption, or write /sms <text>
let broadcasting = false;
async function broadcast(m) {
  const chat = m.chat.id, raw = m.text ?? m.caption ?? '';
  const skip = raw.match(/^\/sms(@\w+)?\s*/i)[0].length, rest = raw.slice(skip);
  const entities = (m.entities || m.caption_entities || []).filter((e) => e.offset >= skip).map((e) => ({ ...e, offset: e.offset - skip }));
  const reply = (text) => tg('sendMessage', { chat_id: chat, text });
  let method, data;
  if (m.reply_to_message) [method, data] = ['copyMessage', { from_chat_id: chat, message_id: m.reply_to_message.message_id }];
  else if (!m.text) [method, data] = ['copyMessage', { from_chat_id: chat, message_id: m.message_id, caption: rest, caption_entities: entities }];
  else if (rest) [method, data] = ['sendMessage', { text: rest, entities }];
  else return reply('যে মেসেজ পাঠাতে চান সেটায় reply করে /sms লিখুন, অথবা: /sms আপনার লেখা');
  return sendAll(chat, method, data);
}
async function sendAll(chat, method, data) {
  const reply = (text) => tg('sendMessage', { chat_id: chat, text });
  if (broadcasting) return reply('আগের পাঠানো এখনো চলছে, শেষ হলে আবার দিন');
  const list = Object.keys(members).filter((k) => k !== OWNER);
  broadcasting = true;
  await reply(`📤 ${list.length} জনকে পাঠানো হচ্ছে...`);
  // not awaited, so the bot keeps answering others while this runs
  (async () => {
    let sent = 0, failed = 0;
    for (const to of list) {
      let r;
      for (let i = 0; i < 3; i++) {
        r = await tg(method, { chat_id: to, ...data }).catch((e) => ({ ok: false, description: e.message }));
        if (r.ok || !r.parameters?.retry_after) break;
        await new Promise((s) => setTimeout(s, r.parameters.retry_after * 1000));
      }
      r.ok ? sent++ : failed++;
      await new Promise((s) => setTimeout(s, 50));
    }
    await reply(`✅ পাঠানো শেষ\nপৌঁছেছে: ${sent}\nব্যর্থ (বট block করা ইত্যাদি): ${failed}`);
  })().catch((e) => console.error('send:', e.message)).finally(() => { broadcasting = false; });
}

// /pts <amount>: the same points for everyone who has started the bot
async function giveAll(chat, amount) {
  const n = Number(amount);
  const reply = (text) => tg('sendMessage', { chat_id: chat, text });
  if (!Number.isInteger(n) || n < 1 || n > MAX_GIVE) return reply(`এভাবে লিখুন: /pts 1000 (১ থেকে ${MAX_GIVE})`);
  if (broadcasting) return reply('আগের পাঠানো এখনো চলছে, শেষ হলে আবার দিন');
  for (const id of Object.keys(members)) {
    if (id === OWNER) continue;
    members[id].pts = points(id) + n; earned(id, n);
    (members[id].history ||= []).push(`${day(Date.now())} gift +${n} pts`);
    members[id].history.splice(0, members[id].history.length - 10);
  }
  keep();
  return sendAll(chat, 'sendMessage', { text: `🎁 You received +${n} pts!` });
}
// ---------- ban ----------
const banned = (id) => !!members[id]?.banned;
function ban(chat, who, on) {
  const cmd = on ? '/ban' : '/unban';
  if (!who) return say(chat, `ব্যবহার: ${cmd} @username অথবা ${cmd} 123456789`);
  const to = findMember(who) || (/^\d{5,}$/.test(who) ? who : '');
  if (!to) return say(chat, 'এই username পাওয়া যায়নি। Telegram ID দিয়ে চেষ্টা করুন।');
  if (to === OWNER) return say(chat, 'Owner কে ban করা যায় না');
  member(to).banned = on; delete steps[to]; keep();
  if (on) for (const n of panelsOf(to)) userStop(n);
  return say(chat, on ? `🚫 ${handle(to)} কে ban করা হয়েছে। তার প্যানেল বন্ধ করা হয়েছে।` : `✅ ${handle(to)} এর ban তুলে নেওয়া হয়েছে। প্যানেল Start করতে হবে।`);
}
const BANNED_TEXT = '🚫 আপনাকে এই বট থেকে ban করা হয়েছে।';

async function onMessage(m) {
  if (m.chat.type !== 'private') return;
  live.delete(m.chat.id);
  seen(m.from);
  if (m.successful_payment) return starsPaid(m);
  if (banned(String(m.from.id))) return tg('sendMessage', { chat_id: m.chat.id, text: BANNED_TEXT });
  if (/^\/paysupport(@\w+)?$/i.test(m.text || '')) return tg('sendMessage', { chat_id: m.chat.id, text: 'Payment সমস্যা হলে Support থেকে Owner-কে জানান।' });
  if (/^\/sms(@\w+)?(\s|$)/i.test(m.text ?? m.caption ?? '')) {
    if (String(m.from.id) === OWNER) return broadcast(m);
    return tg('sendMessage', { chat_id: m.chat.id, text: 'এটা শুধু মালিক ব্যবহার করতে পারবে।' });
  }
  const from = String(m.from.id), step = steps[from], command = m.text?.startsWith('/');
  const replied = m.reply_to_message?.message_id;
  if (from === OWNER && !command && Object.hasOwn(tickets, replied)) {
    const c = await tg('copyMessage', { chat_id: tickets[replied], from_chat_id: m.chat.id, message_id: m.message_id });
    return tg('sendMessage', { chat_id: m.chat.id, text: c.ok ? '✅ উত্তর পাঠানো হয়েছে' : 'পাঠানো যায়নি: ' + c.description });
  }
  if (!command && (step?.step === 'ticket' || step?.step === 'proof')) return incoming(m, from, step);
  if (!m.text) return;
  const id = String(m.from.id), chat = m.chat.id, text = m.text.trim();
  const [cmd, a, b] = text.split(/\s+/);
  const isNew = !members[id] && !panelsOf(id).length;
  member(id).username = String(m.from.username || '').toLowerCase(); points(id); keep();
  if (/^\/ping(@\w+)?$/i.test(cmd)) return ping(chat);
  if (cmd === '/start') {
    delete steps[id];
    if (id !== OWNER) tg('sendMessage', { chat_id: OWNER, text: `✨ আপনার বটে প্রবেশ করেছেন\n👤 ${m.from.username ? '@' + m.from.username : `${m.from.first_name || ''} (ID ${id})`}` }).catch((e) => console.error('start notice:', e.message));
    delete screen[chat];
    const ref = a?.match(/^ref(\d+)$/)?.[1];
    if (isNew && ref && ref !== id && members[ref]) { member(id).ref = ref; keep(); }
    if (id !== OWNER && !member(id).bonus) { // once per account
      member(id).bonus = true; member(id).pts = points(id) + START_PTS; note(id, `start bonus ${START_PTS} pts`);
      await tg('sendMessage', { chat_id: chat, text: `🎁 You received +${START_PTS} pts!` });
    }
    if (!allowed(id) || !(await joined(id))) { member(id).verified = false; keep(); return gate(chat); }
    return menu(chat, id, m.from.first_name);
  }
  if (!allowed(id)) return gate(chat);
  if (cmd === '/create' && a) {
    await tg('deleteMessage', { chat_id: chat, message_id: m.message_id }).catch(() => {});
    const name = a.toLowerCase();
    if (!USER_RE.test(name) || !b || b.length < 8) return say(chat, 'username ৮-১০ অক্ষর, password কমপক্ষে ৮');
    return startCreate(chat, id, name, b);
  }
  if (id === OWNER) {
    if (cmd === '/ban' || cmd === '/unban') return ban(chat, a, cmd === '/ban');
    if (cmd === '/give') return givePoints(chat, a, b);
    if (cmd === '/pts') return giveAll(chat, a);
    if (cmd === '/uncombine') return uncombine(chat, text.split(/\s+/).slice(1).map(Number));
    if (cmd === '/approve' && Object.hasOwn(users, a)) { users[a].approved = true; save(); return say(chat, 'হয়েছে'); }
    if (cmd === '/remove' && Object.hasOwn(users, a)) return say(chat, remove(a));
    if (cmd === '/users') return say(chat, Object.entries(users).map(([n, u]) => `${n} ${day(u.exp)} ${procs[n] ? '🟢' : ''}`).join('\n') || 'কেউ নেই');
  }
  const s = steps[id];
  const drop = () => tg('deleteMessage', { chat_id: chat, message_id: m.message_id }).catch(() => {});
  if (s && !text.startsWith('/')) {
    await drop();
    if (s.step === 'main') { delete steps[id]; return fileStep(chat, s.name, text); }
    if (s.step === 'give') { delete steps[id]; return givePoints(chat, a ? cmd : '', a); }
    if (s.step === 'giftto') { delete steps[id]; return giftTo(chat, id, text); }
    if (s.step === 'newpass') return setPassword(chat, id, s.name, text);
    if (s.step === 'user') {
      const typed = text.trim().toLowerCase();
      const name = typed === 'random' ? randomName() : typed;
      if (!USER_RE.test(name) || taken(name)) return cardMessage(chat, '❌ Invalid username. Try again or /cancel.', nav);
      steps[id] = { step: 'pass', name, mode: s.mode, gb: s.gb, gift: s.gift };
      return askPass(chat);
    }
    const pass = text.trim().toLowerCase() === 'random' ? crypto.randomBytes(6).toString('hex') : text;
    if (pass.length < 8 || /\s/.test(pass)) return cardMessage(chat, '❌ Invalid password (min 8 characters, no spaces). Try again or /cancel.', nav);
    delete steps[id];
    return startCreate(chat, id, s.name, pass, s.mode, s.gb, s.gift);
  }
  if (cmd === '/cancel') { delete steps[id]; delete screen[chat]; return menu(chat, id, m.from.first_name); }
  if (cmd?.toLowerCase() === '/status') return id === OWNER ? status(chat) : ui(chat, '❌ Cancelled', { fresh: true, text: 'এটা শুধু মালিক ব্যবহার করতে পারবে।' });
  if (cmd === '/ref') return invite(chat, id);
  if (cmd === '/gift') { delete steps[id]; return giftPts(chat, id, a, b); }
  if (cmd === '/topup') { delete screen[chat]; return buyPage(chat); }
  if (cmd === '/delete') return myPanel(chat, id);
  if (cmd === '/create') return chooseType(chat, id);
  return menu(chat, id, m.from.first_name);
}

// label of the pressed button, wherever it sits in the message
function buttonText(node, data) {
  if (!node || typeof node !== 'object') return '';
  if (node.callback_data === data && typeof node.text === 'string') return node.text;
  for (const v of Object.values(node)) { const t = buttonText(v, data); if (t) return t; }
  return '';
}
// each user's presses run in order, without making other users wait
const queues = new Map();
function press(q) {
  const id = q.from.id;
  const next = (queues.get(id) || Promise.resolve())
    .then(() => onCallback(q)).catch((e) => console.error(e.message));
  queues.set(id, next);
  return next;
}
async function onCallback(q) {
  seen(q.from);
  if (banned(String(q.from.id))) return tg('answerCallbackQuery', { callback_query_id: q.id, text: BANNED_TEXT, show_alert: true });
  if (String(q.data).startsWith('cred:')) return credentials(q, String(q.data).slice(5));
  await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
  const id = String(q.from.id), chat = q.message?.chat.id ?? q.from.id;
  if (q.message && q.message.chat.type !== 'private') return;
  live.delete(chat);
  if (q.message) screen[chat] = q.message.message_id;
  if (q.data === 'verify') { delete steps[id]; return verify_(chat, id, q.from.first_name); }
  if (!allowed(id)) return gate(chat);
  if (q.data === 'random') {
    const s = steps[id];
    if (s?.step !== 'pass') return;
    delete steps[id];
    return startCreate(chat, id, s.name, crypto.randomBytes(6).toString('hex'), s.mode, s.gb, s.gift);
  }
  delete steps[id];
  // button data with a panel name: "renew:name", "del:name", "delyes:name", "gb5", "gb5:name"
  const [action, target = ''] = String(q.data).split(':');
  const size = action.match(/^gb(\d+)$/)?.[1];
  if (action === 'stars' && PLANS[target]) return starInvoice(chat, id, Number(target), String(q.data).split(':')[2] || '');
  if (size && PLANS[size]) return beginCreate(chat, id, 'paid', Number(size), target);
  const owned = panelsOf(id).includes(target);
  if (['show', 'start', 'stop', 'restart', 'auto', 'renew', 'usage', 'plan', 'details', 'tools', 'logs', 'clear', 'reinstall', 'file', 'alerts', 'urefresh', 'ustart', 'ustop', 'urestart'].includes(action)) return owned ? panelAction(chat, id, action, target) : myPanel(chat, id);
  if (q.data === 'gift') return giftMenu(chat);
  if (q.data === 'giftpts') return giftHelp(chat);
  if (q.data === 'giftpanel') return giftAsk(chat, id);
  if (action === 'gtype') { const [, type, to] = String(q.data).split(':'); return giftSize(chat, id, type, to); }
  if (action === 'ggb') { const [, gb, type, to] = String(q.data).split(':'); return giftName(chat, id, Number(gb), type, to); }
  if (action === 'top') return leaderboard(chat, id, ['all', 'week'].includes(target) ? target : 'points');
  if (action === 'pick') return pickPack(chat, target === 'nagad' ? 'nagad' : 'bkash');
  if (action === 'buy') return methodPage(chat, target);
  if (action === 'bkash') return payPage(chat, target);
  if (action === 'nagad') return nagadPage(chat, target);
  if (action === 'adpay') return adpPay(chat, target);
  if (action === 'paid' && (target === 'adp' || Object.hasOwn(PACKS, target))) {
    if (Object.values(orders).some((o) => o.user === id)) return say(chat, 'আপনার আগের payment এখনো যাচাই হচ্ছে');
    steps[id] = { step: 'proof', rs: target };
    return ui(chat, '📸 𝐏𝐀𝐘𝐌𝐄𝐍𝐓 𝐒𝐂𝐑𝐄𝐄𝐍𝐒𝐇𝐎𝐓 💎', { fresh: true, text: `💸 ৳${target === 'adp' ? ADP_PRICE : target} পেমেন্টের Screenshot পাঠান! ✅\n☠️ 𝐕𝐄𝐑𝐈𝐅𝐘 & 𝐆𝐄𝐓 𝐏𝐎𝐈𝐍𝐓𝐒 👑`, rows: [[btn('❌ Cancel', 'menu', 'danger')]] });
  }
  if ((action === 'ok' || action === 'no') && id === OWNER) return decide(chat, target, action === 'ok');
  if (['combine', 'cmain', 'ctog', 'cnext', 'cyes'].includes(action)) return combineAction(chat, id, action, target);
  if (action === 'login') return loginPage(chat, id, target);
  if (action === 'newpass') return askNewPassword(chat, id, target);
  // buttons under a download alert: reply in a new message so the alert stays
  if (action === 'areset' || action === 'reset') { delete screen[chat]; return loginPage(chat, id, target); }
  if (action === 'noalert' && owned) {
    users[target].noAlert = true; save();
    return plain(chat, `🔕 ${target} প্যানেলের download alert বন্ধ হয়েছে। My Panels থেকে আবার চালু করতে পারবেন।`);
  }
  if (action === 'del') return askDelete(chat, id, target);
  if (action === 'delyes' && owned) { remove(target); note(id, `deleted ${target}`); return myPanel(chat, id); }
  if (Object.hasOwn(pages, q.data)) return pages[q.data](chat, id);
  return menu(chat, id, q.from.first_name);
}
function remove(name) {
  stop(name);
  fs.rmSync(home(name), { recursive: true, force: true });
  for (const u of Object.values(users)) if (u.login === name) delete u.login; // they get their own login back
  delete users[name]; delete logs[name]; creds.delete(name); save();
  for (const [sid, n] of sessions) if (n === name) sessions.delete(sid);
  return 'মুছে ফেলা হয়েছে';
}

(async () => {
  if (!TOKEN) return console.log('BOT_TOKEN নেই, শুধু ওয়েব চলছে');
  let offset = 0, menuButtonDone = false;
  for (;;) {
    try {
      if (!botName) {
        const me = (await tg('getMe', {})).result;
        botName = me?.username || '';
        brand = (me?.first_name || brand).replace(/\s*(BOT|[𝐁𝐛][𝐎𝐨][𝐓𝐭])/giu, '');
      }
      if (!menuButtonDone) {
        menuButtonDone = true;
        const url = panelLink();
        if (!url.startsWith('https://')) console.error('Farabi বাটন বসেনি: .env-এর PANEL_URL অবশ্যই https:// দিয়ে শুরু হতে হবে');
        else {
          const set = await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Farabi', web_app: { url } } });
          if (!set.ok) console.error('menu button:', set.description);
        }
      }
      START_PHOTO ||= await fileId('banner', 'banner.jpg').catch((e) => (console.error('banner:', e.message), ''));
      const r = await tg('getUpdates', { offset, timeout: 30 });
      if (!r.ok) throw new Error(r.description);
      for (const up of r.result) {
        offset = up.update_id + 1;
        if (up.message) await onMessage(up.message).catch((e) => console.error(e.message));
        if (up.pre_checkout_query) await tg('answerPreCheckoutQuery', { pre_checkout_query_id: up.pre_checkout_query.id, ...(banned(String(up.pre_checkout_query.from.id)) ? { ok: false, error_message: BANNED_TEXT } : { ok: true }) }).catch((e) => console.error(e.message));
        if (up.callback_query) press(up.callback_query);
      }
    } catch (e) { console.error('Telegram:', e.message); await new Promise((s) => setTimeout(s, 5000)); }
  }
})();
