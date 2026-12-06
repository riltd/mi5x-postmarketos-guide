// WorkBuddy 工作空间管理小工具：list / new <名字> / clean
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const WebSocket = require('/root/workbuddy/runtime/node_modules/ws');

const TOKEN = process.env.WB_TOKEN || 'e4cf7c2d-3c0a-4d19-be62-f0917edf4151';
const DB = '/root/workbuddy-data/.workbuddy/workbuddy.db';
const ROOT = '/root/workbuddy-data/workbuddy';

function rpc(channel, args = [], ctx = { cwd: '' }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:28471/_wb/ws?mode=host&token=${TOKEN}`);
    const id = 'a1';
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('timeout')); }, 10000);
    ws.on('open', () => ws.send(JSON.stringify({ kind: 'hostInvoke', id, channel, args, context: ctx })));
    ws.on('message', (d) => {
      const s = String(d);
      if (!s.includes('"kind":"hostResult"')) return;
      const m = JSON.parse(s);
      if (m.id !== id) return;
      clearTimeout(t); ws.close();
      m.ok ? resolve(m.result) : reject(new Error(m.error?.message || 'rpc failed'));
    });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

(async () => {
  const [cmd, name] = process.argv.slice(2);
  if (cmd === 'list') {
    const [r, dn] = await Promise.all([rpc('wb:workspaces:list'), rpc('wb:workspaces:getDisplayNames', [{}])]);
    const map = dn?.displayNames || {};
    for (const it of r.items || []) {
      const label = (map[it.path] || it.label || '').trim() || '(无名)';
      console.log(label.padEnd(18), it.path);
    }
    return;
  }
  if (cmd === 'new') {
    if (!name) { console.error('用法: wb-ws new <名字>'); process.exit(1); }
    const r = await rpc('wb:workspaces:generate', [{ name }]);
    console.log('已创建:', r.path);
    return;
  }
  if (cmd === 'clean') {
    const r = await rpc('wb:workspaces:list');
    const items = r.items || [];
    const db = new DatabaseSync(DB);
    const del = db.prepare('delete from workspaces where path = ?');
    const trash = path.join(ROOT, '.stale-workspaces');
    fs.mkdirSync(trash, { recursive: true });
    let n = 0;
    for (const it of items) {
      const p = it.path;
      if (!p.startsWith(ROOT + path.sep)) continue;
      const rel = path.relative(ROOT, p);
      if (rel.includes(path.sep) || rel.startsWith('.')) continue;
      let names = [];
      try { names = fs.readdirSync(p); } catch { continue; }
      if (names.length !== 0) continue;
      fs.renameSync(p, path.join(trash, `${path.basename(p)}-${Date.now()}`));
      del.run(p);
      console.log('清理空目录:', p);
      n++;
    }
    console.log(`共清理 ${n} 个空目录`);
    return;
  }

  if (cmd === 'label') {
    const target = name, newName = process.argv[4];
    if (!target || !newName) { console.error('用法: wb-ws label <目录名或完整路径> <显示名>'); process.exit(1); }
    const full = target.startsWith('/') ? target : path.join(ROOT, target);
    const r = await rpc('wb:workspaces:setDisplayName', [{ workspaceId: full, displayName: newName, path: full }]);
    console.log('已设置显示名:', newName, '->', full);
    return;
  }
  if (cmd === 'relabel') {
    const r = await rpc('wb:workspaces:list');
    const items = r.items || [];
    let n = 0;
    for (const it of items) {
      if ((it.label || '').trim()) continue;
      const base = path.basename(it.path);
      let dn = base;
      const m = base.match(/^(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})$/);
      if (m) dn = `会话 ${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
      try {
        await rpc('wb:workspaces:setDisplayName', [{ workspaceId: it.path, displayName: dn, path: it.path }]);
        console.log('补名:', dn, '<-', it.path);
        n++;
      } catch (e) { console.log('失败:', it.path, e.message); }
    }
    console.log(`共补 ${n} 个显示名`);
    return;
  }
  console.log('用法: wb-ws list | wb-ws new <名字> | wb-ws label <目录> <显示名> | wb-ws relabel | wb-ws clean');
})();
