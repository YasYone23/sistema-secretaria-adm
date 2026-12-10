import crypto from 'node:crypto';
import { getJSON, update, putBytes, getBytes, del } from './store.mjs';

export const config = { path: '/api/*' };

const ROLES = ['admin', 'editor', 'consulta'];
const MAX_PDF = 5 * 1024 * 1024;
const MAX_IMG = 2 * 1024 * 1024;
const TTL = (+process.env.SESSION_MIN || 60) * 60000; // sessão: 1 hora sem atividade (renova a cada uso)
const fails = new Map();

const J = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const E = (msg, status = 400) => J({ erro: msg }, status);
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const b64u = b => Buffer.from(b).toString('base64url');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,200}\.[^\s@]{2,}$/;
const KEY = /^[a-z][a-z0-9_]{1,30}$/;
const FID = /^[A-Za-z0-9_-]{6,64}$/;

async function secret() {
  return update('secret', { v: '' }, c => { if (!c.v) c.v = crypto.randomBytes(32).toString('hex'); return c.v; });
}
const hashPw = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, (e, k) => e ? rej(e) : res(k.toString('hex'))));
async function mkUser({ nome, email, senha, role }) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { id: crypto.randomUUID(), nome: str(nome, 80), email: str(email, 120).toLowerCase(), role, ativo: true, salt, hash: await hashPw(senha, salt), criado: new Date().toISOString() };
}
const pub = u => ({ id: u.id, nome: u.nome, email: u.email, role: u.role, ativo: u.ativo !== false, criado: u.criado, ultimo: u.ultimo || null });

async function sign(uid) {
  const p = b64u(JSON.stringify({ u: uid, e: Date.now() + TTL }));
  const sig = crypto.createHmac('sha256', await secret()).update(p).digest('base64url');
  return p + '.' + sig;
}
async function auth(req) {
  const h = req.headers.get('authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [p, sig] = t.split('.');
  if (!p || !sig) return null;
  const ok = crypto.createHmac('sha256', await secret()).update(p).digest('base64url');
  if (sig.length !== ok.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(ok))) return null;
  let d; try { d = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { return null; }
  if (!d.e || d.e < Date.now()) return null;
  const us = await getJSON('users', { list: [] });
  const u = us.list.find(x => x.id === d.u);
  return u && u.ativo !== false ? u : null;
}
async function log(u, a) {
  try { await update('log', { l: [] }, c => { c.l.unshift({ t: new Date().toISOString(), u: u.email || u, n: u.nome || '', a }); c.l = c.l.slice(0, 1000); }); } catch { /* registro é opcional */ }
}
async function readJSON(req) { try { return await req.json(); } catch { return {}; } }

// ---- mescla por "id": junta o que duas pessoas alteraram ao mesmo tempo, sem apagar o trabalho de ninguém
function mergeItems(cur, base, mine) {
  const idOf = r => (r && r.id != null ? String(r.id) : null);
  const bm = new Map((Array.isArray(base) ? base : []).map(r => [idOf(r), JSON.stringify(r)]));
  const mm = new Map(mine.map(r => [idOf(r), r]));
  let out = cur.filter(r => { const id = idOf(r); return !(bm.has(id) && !mm.has(id)); }); // apagados por mim
  const pos = new Map(out.map((r, i) => [idOf(r), i]));
  for (const r of mine) {
    const id = idOf(r);
    if (bm.has(id) && bm.get(id) === JSON.stringify(r)) continue; // não mexi
    if (pos.has(id)) out[pos.get(id)] = r; else { pos.set(id, out.length); out.push(r); }
  }
  return out;
}
function mergeObj(cur, base, mine) {
  const out = { ...cur }, b = base || {};
  for (const k of Object.keys(mine)) if (JSON.stringify(mine[k]) !== JSON.stringify(b[k])) out[k] = mine[k];
  for (const k of Object.keys(b)) if (!(k in mine)) delete out[k];
  return out;
}
const magic = buf => buf.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf' : (buf[0] === 0xff && buf[1] === 0xd8) ? 'image/jpeg' : (buf[0] === 0x89 && buf.subarray(1, 4).toString() === 'PNG') ? 'image/png' : '';

export default async (req) => {
  const st = {};
  const res = await handle(req, st);
  if (st.tok) res.headers.set('x-token', st.tok);
  return res;
};

async function handle(req, st) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const me = req.method;
  try {
    // ---------- público ----------
    if (path[0] === 'status' && me === 'GET') {
      const us = await getJSON('users', { list: [] });
      return J({ setup: us.list.length === 0, codigo: !!process.env.SETUP_CODE });
    }
    if (path[0] === 'setup' && me === 'POST') {
      const b = await readJSON(req);
      if (process.env.SETUP_CODE && b.codigo !== process.env.SETUP_CODE) return E('Código de instalação incorreto.', 403);
      if (str(b.senha, 100).length < 6) return E('A senha precisa ter ao menos 6 caracteres.');
      if (!str(b.nome)) return E('Informe o seu nome.');
      if (!EMAIL.test(str(b.email))) return E('Informe um e-mail válido.');
      const u = await mkUser({ nome: b.nome, email: b.email, senha: str(b.senha, 100), role: 'admin' });
      const done = await update('users', { list: [] }, c => { if (c.list.length) return { __abort: true, value: false }; c.list.push(u); return true; });
      if (done === false) return E('O administrador já foi criado.', 409);
      await log(u, 'Administrador criado');
      return J({ ok: true });
    }
    if (path[0] === 'login' && me === 'POST') {
      const b = await readJSON(req);
      const email = str(b.email, 120).toLowerCase();
      const ip = req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for') || '-';
      const key = email + '|' + ip, f = fails.get(key) || { n: 0, t: Date.now() };
      if (Date.now() - f.t > 600000) { f.n = 0; f.t = Date.now(); }
      if (f.n >= 6) return E('Muitas tentativas. Aguarde alguns minutos.', 429);
      const us = await getJSON('users', { list: [] });
      const u = us.list.find(x => x.email === email);
      const ok = u && u.ativo !== false && (await hashPw(String(b.senha ?? ''), u.salt)) === u.hash;
      if (!ok) { f.n++; fails.set(key, f); await sleep(500); await log({ email: email || '?' }, 'Tentativa de acesso recusada'); return E('E-mail ou senha incorretos.', 401); }
      fails.delete(key);
      await update('users', { list: [] }, c => { const x = c.list.find(y => y.id === u.id); if (x) x.ultimo = new Date().toISOString(); });
      await log(u, 'Entrou no sistema');
      return J({ token: await sign(u.id), user: pub(u) });
    }

    // ---------- autenticado ----------
    const u = await auth(req);
    if (!u) return E('Sessão expirada. Entre novamente.', 401);
    st.tok = await sign(u.id);
    const isAdmin = u.role === 'admin', canEdit = isAdmin || u.role === 'editor';

    if (path[0] === 'me') return J({ user: pub(u) });

    // ----- dados dos módulos -----
    if (path[0] === 'rev' && me === 'GET') return J({ revs: await getJSON('revs', {}) });
    if (path[0] === 'data' && !path[1] && me === 'GET') {
      const keys = str(url.searchParams.get('keys'), 2000).split(',').filter(k => KEY.test(k)).slice(0, 80);
      const docs = {}, revs = await getJSON('revs', {});
      for (const k of keys) { const d = await getJSON('d:' + k, null); if (d) docs[k] = d; }
      return J({ docs, revs });
    }
    if (path[0] === 'data' && path[1] && me === 'PUT') {
      if (!canEdit) return E('Seu perfil é somente de consulta.', 403);
      const k = path[1]; if (!KEY.test(k)) return E('Módulo inválido.');
      const b = await readJSON(req);
      const isObj = !Array.isArray(b.items) && b.obj && typeof b.obj === 'object';
      if (!isObj && !Array.isArray(b.items)) return E('Conteúdo inválido.');
      if (JSON.stringify(isObj ? b.obj : b.items).length > 4.5e6) return E('Conteúdo grande demais.', 413);
      let res;
      await update('d:' + k, { rev: 0, items: [], obj: {} }, c => {
        if (b.rev === c.rev || (!c.rev && !(c.items || []).length && !Object.keys(c.obj || {}).length)) {
          if (isObj) c.obj = b.obj; else c.items = b.items;
        } else if (isObj) c.obj = mergeObj(c.obj || {}, b.base, b.obj);
        else c.items = mergeItems(c.items || [], b.base, b.items);
        c.rev = (c.rev || 0) + 1; c.por = u.nome; c.em = new Date().toISOString();
        res = { rev: c.rev, items: c.items, obj: c.obj };
      });
      await update('revs', {}, c => { c[k] = { rev: res.rev, por: u.nome, em: new Date().toISOString() }; });
      return J(res);
    }
    if (path[0] === 'file') {
      const id = path[1]; if (!id || !FID.test(id)) return E('Arquivo inválido.');
      if (me === 'GET') {
        const f = await getBytes('f:' + id);
        if (!f) return E('Arquivo não encontrado.', 404);
        const nome = (f.metadata && f.metadata.name) || 'arquivo';
        const tipo = (f.metadata && f.metadata.type) || 'application/octet-stream';
        return new Response(f.data, { headers: { 'content-type': tipo, 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(nome)}`, 'cache-control': 'private, max-age=3600' } });
      }
      if (!canEdit) return E('Seu perfil é somente de consulta.', 403);
      if (me === 'PUT') {
        const buf = Buffer.from(await req.arrayBuffer());
        if (!buf.length) return E('Arquivo vazio.');
        const tipo = magic(buf);
        if (!tipo) return E('Envie um PDF ou uma imagem (JPG/PNG).');
        if (tipo === 'application/pdf' && buf.length > MAX_PDF) return E('O PDF deve ter no máximo 5 MB.', 413);
        if (tipo !== 'application/pdf' && buf.length > MAX_IMG) return E('A imagem deve ter no máximo 2 MB.', 413);
        const nome = str(decodeURIComponent(req.headers.get('x-filename') || 'arquivo'), 150) || 'arquivo';
        await putBytes('f:' + id, buf, { name: nome, type: tipo });
        await log(u, 'Anexou arquivo: ' + nome);
        return J({ id, name: nome, size: buf.length, type: tipo });
      }
      if (me === 'DELETE') { await del('f:' + id).catch(() => {}); return J({ ok: true }); }
    }

    // ---------- administração ----------
    if (!isAdmin) return E('Acesso restrito ao administrador.', 403);

    if (path[0] === 'users') {
      if (!path[1] && me === 'GET') { const us = await getJSON('users', { list: [] }); return J({ users: us.list.map(pub) }); }
      if (!path[1] && me === 'POST') {
        const b = await readJSON(req);
        if (!str(b.nome)) return E('Informe o nome.');
        if (!EMAIL.test(str(b.email))) return E('Informe um e-mail válido.');
        if (str(b.senha, 100).length < 6) return E('A senha precisa ter ao menos 6 caracteres.');
        if (!ROLES.includes(b.role)) return E('Perfil inválido.');
        const nu = await mkUser({ nome: b.nome, email: b.email, senha: str(b.senha, 100), role: b.role });
        const r = await update('users', { list: [] }, c => { if (c.list.some(x => x.email === nu.email)) throw new Error('Esse e-mail já está cadastrado.'); c.list.push(nu); return nu; });
        await log(u, `Cadastrou o usuário ${r.email} (${r.role})`);
        return J({ user: pub(r) }, 201);
      }
      if (path[1] && me === 'PUT') {
        const b = await readJSON(req);
        const r = await update('users', { list: [] }, async c => {
          const x = c.list.find(y => y.id === path[1]); if (!x) throw new Error('Usuário não encontrado.');
          if (b.nome !== undefined) x.nome = str(b.nome, 80) || x.nome;
          if (b.email !== undefined) {
            const l = str(b.email, 120).toLowerCase();
            if (!EMAIL.test(l)) throw new Error('Informe um e-mail válido.');
            if (c.list.some(y => y.id !== x.id && y.email === l)) throw new Error('Esse e-mail já está cadastrado.');
            x.email = l;
          }
          if (b.role !== undefined) { if (!ROLES.includes(b.role)) throw new Error('Perfil inválido.'); x.role = b.role; }
          if (b.ativo !== undefined) x.ativo = !!b.ativo;
          if (b.senha) { if (str(b.senha, 100).length < 6) throw new Error('A senha precisa ter ao menos 6 caracteres.'); x.salt = crypto.randomBytes(16).toString('hex'); x.hash = await hashPw(str(b.senha, 100), x.salt); }
          if (!c.list.some(y => y.role === 'admin' && y.ativo !== false)) throw new Error('Precisa existir ao menos um administrador ativo.');
          return x;
        });
        await log(u, 'Alterou o usuário ' + r.email);
        return J({ user: pub(r) });
      }
      if (path[1] && me === 'DELETE') {
        if (path[1] === u.id) return E('Você não pode excluir o seu próprio acesso.');
        const r = await update('users', { list: [] }, c => { const i = c.list.findIndex(y => y.id === path[1]); if (i < 0) throw new Error('Usuário não encontrado.'); return c.list.splice(i, 1)[0]; });
        await log(u, 'Excluiu o usuário ' + r.email);
        return J({ ok: true });
      }
    }
    if (path[0] === 'log' && me === 'GET') { const l = await getJSON('log', { l: [] }); return J({ log: l.l.slice(0, 300) }); }
    if (path[0] === 'import' && me === 'POST') {
      // restaura/importa tudo de uma vez: { docs: { modulo: [itens] }, cfg: {…} }
      const b = await readJSON(req);
      const docs = b.docs && typeof b.docs === 'object' ? b.docs : {};
      let n = 0;
      for (const k of Object.keys(docs)) {
        if (!KEY.test(k)) continue;
        const items = docs[k];
        let rev = 0;
        if (k === 'cfg' && items && !Array.isArray(items)) await update('d:cfg', { rev: 0, items: [], obj: {} }, c => { c.obj = items; c.rev = (c.rev || 0) + 1; c.por = u.nome; c.em = new Date().toISOString(); rev = c.rev; });
        else if (Array.isArray(items)) await update('d:' + k, { rev: 0, items: [], obj: {} }, c => { c.items = items; c.rev = (c.rev || 0) + 1; c.por = u.nome; c.em = new Date().toISOString(); rev = c.rev; });
        else continue;
        await update('revs', {}, c => { c[k] = { rev, por: u.nome, em: new Date().toISOString() }; });
        n++;
      }
      await log(u, `Importou/restaurou dados (${n} módulos)`);
      return J({ modulos: n });
    }
    return E('Rota não encontrada.', 404);
  } catch (e) {
    return E(e.message || 'Erro inesperado.', 400);
  }
}
