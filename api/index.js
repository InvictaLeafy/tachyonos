const crypto = require('crypto');
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
async function db(...cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd) });
  const j = await r.json(); if (j.error) throw new Error(j.error); return j.result;
}
const RANK = { user: 0, mod: 1, co: 2, owner: 3 };
const get = async n => JSON.parse(await db('GET', 'u:' + n));
const put = u => db('SET', 'u:' + u.name, JSON.stringify(u));
const hash = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');
const pub = u => ({ name: u.name, display: u.display, pfp: u.pfp, role: u.role, rules: u.rules, setup: u.setup });
const fail = m => { throw { msg: m }; };
const okPfp = p => !p || (p.length < 40000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p));
async function session(name) { const t = crypto.randomBytes(24).toString('hex'); await db('SET', 's:' + t, name, 'EX', 2592000); return t; }

async function run(b, ip) {
  const name = String(b.username || '').trim().toLowerCase();
  if (b.action === 'signup' || b.action === 'login') {
    const n = await db('INCR', 'rl:' + ip); if (n === 1) await db('EXPIRE', 'rl:' + ip, 600);
    if (n > 30) fail('Too many tries. Wait 10 minutes.');
  }
  if (b.action === 'signup') {
    const pw = String(b.password || ''), email = String(b.email || '').trim().toLowerCase().slice(0, 100);
    if (!/^[a-z0-9_]{3,20}$/.test(name)) fail('Username: 3-20 letters, numbers or _');
    if (pw.length < 8) fail('Password needs 8+ characters.');
    if (name === 'agnes' && pw !== process.env.OWNER_PASSWORD) fail('That username is reserved.');
    if (email && await db('GET', 'mail:' + email)) fail('Email already used.');
    const salt = crypto.randomBytes(16).toString('hex');
    const u = { name, salt, hash: hash(pw, salt), email, pfp: '', display: name, role: name === 'agnes' ? 'owner' : 'user', ip };
    if (!await db('SET', 'u:' + name, JSON.stringify(u), 'NX')) fail('Username taken.');
    if (email) await db('SET', 'mail:' + email, name);
    return { token: await session(name), me: pub(u) };
  }
  if (b.action === 'login') {
    const id = name.includes('@') ? await db('GET', 'mail:' + name) : name;
    const u = id && await get(id);
    if (!u || hash(String(b.password || ''), u.salt) !== u.hash) fail('Wrong username or password.');
    return { token: await session(u.name), me: pub(u) };
  }
  const who = await db('GET', 's:' + String(b.token || ''));
  const me = who && await get(who);
  if (!me) fail('Please log in again.');
  if (b.action === 'me') return { me: pub(me) };
  if (b.action === 'profile') {
    if (!okPfp(b.pfp)) fail('That picture could not be used.');
    me.display = String(b.display || me.name).slice(0, 30); me.setup = true; if (b.pfp) me.pfp = b.pfp;
    await put(me); return { me: pub(me) };
  }
  // Everything below is chat, so bans apply here
  const now = Date.now();
  if (me.role !== 'owner') {
    if (me.perm) fail('You are permanently banned from Tachyon Chat.');
    if (await db('SISMEMBER', 'ipban', ip)) fail('This network is banned from Tachyon Chat.');
    if (me.tempUntil > now) fail('Temp-banned until ' + new Date(me.tempUntil).toUTCString());
  }
  if (me.ip !== ip) { me.ip = ip; await put(me); }
  if (b.action === 'rules') { me.rules = true; await put(me); return { me: pub(me) }; }
  if (!me.rules) fail('Agree to the rules first.');
  if (b.action === 'send') {
    const text = String(b.text || '').trim().slice(0, 500);
    if (me.muteUntil > now) fail('You are muted until ' + new Date(me.muteUntil).toUTCString());
    if (!text) return {};
    if (!await db('SET', 'slow:' + me.name, 1, 'NX', 'EX', 1)) fail('Slow down a little.');
    await db('LPUSH', 'msgs', JSON.stringify({ id: crypto.randomUUID(), by: me.name, text, at: now }));
    await db('LTRIM', 'msgs', 0, 99); return {};
  }
  if (b.action === 'list') {
    const msgs = (await db('LRANGE', 'msgs', 0, 99)).map(JSON.parse).reverse();
    const ids = [...new Set(msgs.map(m => m.by))];
    const users = {};
    if (ids.length) (await db('MGET', ...ids.map(i => 'u:' + i))).forEach(s => { const u = JSON.parse(s); users[u.name] = pub(u); });
    return { msgs, users, me: pub(me) };
  }
  if (b.action === 'mod') {
    const t = await get(String(b.target || '').toLowerCase()); if (!t) fail('No such user.');
    const r = me.role, days = Math.floor(Number(b.days)), type = b.type;
    if (RANK[r] <= RANK[t.role]) fail('You cannot moderate that person.');
    const allowed = { mute: ['mod', 'co', 'owner'], temp: ['mod', 'owner'], perm: ['co', 'owner'], ip: ['owner'], unban: ['owner'], role: ['owner'] };
    if (!Object.hasOwn(allowed, type) || !allowed[type].includes(r)) fail('Your role cannot do that.');
    if (type === 'mute') { if (!(days >= 1 && days <= 30)) fail('Mute is 1-30 days.'); t.muteUntil = now + days * 864e5; }
    if (type === 'temp') { if (!(days >= 1 && days <= 10)) fail('Temp-ban is 1-10 days.'); t.tempUntil = now + days * 864e5; }
    if (type === 'perm') t.perm = true;
    if (type === 'ip') { if (t.ip === ip) fail('They share your IP.'); t.perm = true; await db('SADD', 'ipban', t.ip); }
    if (type === 'unban') { t.perm = false; t.tempUntil = t.muteUntil = 0; await db('SREM', 'ipban', t.ip); }
    if (type === 'role') { if (!['user', 'mod', 'co'].includes(b.role)) fail('Bad role.'); t.role = b.role; }
    await put(t); return { done: true };
  }
  fail('Unknown action.');
}
module.exports = async (req, res) => {
  if (req.method === 'GET') {
    let database = 'connected';
    if (!URL_ || !TOKEN) database = 'missing: connect Upstash Redis in Vercel, then redeploy';
    else try { await db('PING'); } catch (e) { database = 'error: check the Upstash connection'; }
    return res.json({ database, ownerPassword: (process.env.OWNER_PASSWORD || '').length >= 8 ? 'set' : 'missing or under 8 characters' });
  }
  if (req.method !== 'POST') return res.status(405).end();
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'local').split(',')[0].trim();
  try { res.json(await run(req.body || {}, ip)); }
  catch (e) { if (!e.msg) console.error(e); res.status(400).json({ error: e.msg || 'Server error. Check the database setup.' }); }
};
