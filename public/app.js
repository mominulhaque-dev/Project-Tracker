'use strict';

// ---------- Constants & state ----------
const STATUSES = ['Pending', 'In Progress', 'Revision', 'Delivered', 'Cancelled'];
const ACTIVE = ['Pending', 'In Progress', 'Revision'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PAYMENTS = [['', 'Not set'], ['Unpaid', 'Unpaid'], ['Partial', 'Partly paid'], ['Paid', 'Paid']];
const DEFAULT_SETTINGS = {
  deliveryOffset: 0, fiveStarOffset: 0, cancelledOffset: 0, monthlyTarget: 0, theme: 'dark',
  platformFeePercent: 20,
  feeRules: [{ name: 'Direct', percent: 0 }],
  followUpDays: 60,
  followUpMessage: 'Hi {name}, hope you are doing well! It has been a while since we worked together. Is there anything on your website I can help you with?',
};
const VIEWS = { projects: ['Projects', 'folder'], monthly: ['Monthly', 'calendar'], clients: ['Clients', 'users'] };

const state = {
  user: null,
  dbConnected: false,
  loaded: false,
  projects: [],
  clients: [],
  settings: { ...DEFAULT_SETTINGS },
  view: VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'projects',
  filters: { search: '', status: 'All', period: 'all', from: '', to: '' },
  month: todayISO().slice(0, 7),
  clientSearch: '',
};

// ---------- Small helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const nameKey = (s) => String(s || '').trim().toLowerCase();
const sum = (list) => list.reduce((t, p) => t + (p.status === 'Cancelled' ? 0 : Number(p.amount) || 0), 0);
const paymentLabel = (v) => PAYMENTS.find(([k]) => k === (v || ''))[1];

// Fee: the project's own value, else the first rule whose name appears in the profile or platform, else the default.
function autoFee(p) {
  const text = nameKey(`${p.profile} ${p.platform}`);
  const rule = (state.settings.feeRules || []).find((r) => text.includes(nameKey(r.name)));
  return Number(rule ? rule.percent : state.settings.platformFeePercent) || 0;
}
const feeOf = (p) => (p.feePercent === null || p.feePercent === undefined || p.feePercent === '' ? autoFee(p) : Number(p.feePercent));
const netOf = (p) => (p.status === 'Cancelled' ? 0 : (Number(p.amount) || 0) * (1 - feeOf(p) / 100));
const sumNet = (list) => list.reduce((t, p) => t + netOf(p), 0);

// Delivered work that is not fully paid, counted after fees.
const isOwed = (p) => p.status === 'Delivered' && ['Unpaid', 'Partial'].includes(p.paymentStatus);
function owedOf(p) {
  if (!isOwed(p)) return 0;
  const paid = p.paymentStatus === 'Partial' && p.amount ? Math.min(1, (Number(p.paidAmount) || 0) / p.amount) : 0;
  return netOf(p) * (1 - paid);
}
const noPayment = (p) => p.status === 'Delivered' && !p.paymentStatus;
const ratingOf = (p) => Number(p.rating) || (p.fiveStar ? 5 : 0);

function localISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayISO() { return localISO(new Date()); }

// The day a project is counted on: work date, then deadline, then the day it was added.
function dateOf(p) {
  if (p.workDate) return p.workDate;
  const due = normalizeDateToISO(p.deadline);
  if (due) return due;
  return p.createdAt ? localISO(new Date(p.createdAt)) : todayISO();
}
const monthOf = (p) => dateOf(p).slice(0, 7);
const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const dayLabel = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)} ${iso.slice(0, 4)}` : '');

function deadlineNote(p) {
  const iso = normalizeDateToISO(p.deadline);
  if (!iso || !ACTIVE.includes(p.status)) return null;
  const days = Math.round((new Date(`${iso}T00:00:00`) - new Date(`${todayISO()}T00:00:00`)) / 86400000);
  if (days < 0) return ['late', `${plural(-days, 'day')} late`];
  if (days === 0) return ['soon', 'Due today'];
  if (days <= 3) return ['soon', `${plural(days, 'day')} left`];
  return null;
}

// Sheet titles look like "Shopify || Profile || Order || client || $180"; show the readable part.
function titleOf(p) {
  const raw = p.projectName || p.rawTitle || '';
  if (raw.includes('||')) return p.client || p.storeName || p.orderId || raw;
  return raw || p.client || 'Untitled project';
}
function subtitleOf(p) {
  const title = titleOf(p);
  return [p.client, p.platform, p.profile, p.orderId].filter((v) => v && v !== title).join(' · ');
}

const ICONS = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.8 3-6 6.500-6s5.900 2.200 6.500 6M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.500c2 .8 3.200 2.700 3.500 5.500"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.500 20c.8-4 3.600-6 7.500-6s6.700 2 7.500 6"/>',
  sliders: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.500"/><circle cx="8" cy="17" r="2.500"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  copy: '<rect x="8.500" y="8.500" width="12" height="12" rx="2"/><path d="M15.500 8.500v-3a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="M16 16l4.500 4.500"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.500-4L3 9.500M3 4v5.500h5.500M4 13a8 8 0 0 0 14.500 4l2.500-2.500M21 20v-5.500h-5.500"/>',
  theme: '<circle cx="12" cy="12" r="8.500"/><path d="M12 3.500v17a8.500 8.500 0 0 0 0-17z" fill="currentColor"/>',
  dots: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
};
const icon = (name, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

function toast(msg, type = '', action = null) {
  const box = $('toasts');
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linkish';
    b.textContent = action.label;
    b.onclick = () => { node.remove(); action.run(); };
    node.append(b);
  }
  box.replaceChildren(node);
  // Re-open so the message sits above an open drawer.
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  setTimeout(() => {
    node.remove();
    if (!box.children.length && box.matches(':popover-open')) box.hidePopover();
  }, action || type === 'error' ? 7000 : 2600);
}

async function copyText(text, label, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ($('drawer').open ? $('drawer') : document.body).append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) return toast('Copy was blocked by the browser', 'error');
  }
  toast(label);
  if (button) {
    button.classList.add('done');
    setTimeout(() => button.classList.remove('done'), 1200);
  }
}

// ---------- Clients ----------
// Every client name used in a project is listed, even before contact info is saved for it.
function allClients() {
  const map = new Map();
  for (const c of state.clients) map.set(nameKey(c.name), { key: nameKey(c.name), name: c.name, record: c, projects: [] });
  for (const p of state.projects) {
    const key = nameKey(p.client);
    if (!key) continue;
    if (!map.has(key)) map.set(key, { key, name: p.client.trim(), record: null, projects: [] });
    map.get(key).projects.push(p);
  }
  for (const c of map.values()) {
    c.projects.sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
    c.contacts = c.record ? c.record.contacts || [] : [];
    c.last = c.projects.length ? dateOf(c.projects[0]) : '';
  }
  return [...map.values()].sort((a, b) => b.last.localeCompare(a.last) || a.name.localeCompare(b.name));
}
const findClient = (name) => allClients().find((c) => c.key === nameKey(name));

function contactHref({ type, value }) {
  if (type === 'Email') return `mailto:${value}`;
  const digits = value.replace(/\D/g, '');
  // wa.me needs a country code, so a local number starting with 0 can only be copied.
  if (type === 'WhatsApp' && !/[a-z]/i.test(value)) return /^0(?!0)/.test(digits) ? '' : `https://wa.me/${digits.replace(/^00/, '')}`;
  if (type === 'Phone') return `tel:${value.replace(/[^\d+]/g, '')}`;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(value)) return `https://${value}`;
  return '';
}

const copyChip = (label, value) =>
  `<button type="button" class="chip" data-copy="${esc(value)}" data-label="${esc(label)} copied" title="Copy ${esc(value)}">${esc(label)}${icon('copy', 14)}</button>`;

function mergeContacts(existing, incoming) {
  const out = [...existing];
  for (const c of incoming) {
    if (c.value && !out.some((o) => nameKey(o.value) === nameKey(c.value))) out.push(c);
  }
  return out;
}

function ensureClient(name) {
  let rec = state.clients.find((c) => nameKey(c.name) === nameKey(name));
  if (!rec) {
    rec = { id: newId('client'), name: name.trim(), notes: '', contacts: [] };
    state.clients.push(rec);
  }
  return rec;
}

async function addContacts(name, contacts) {
  if (!name.trim() || !contacts.length) return true;
  const rec = ensureClient(name);
  rec.contacts = mergeContacts(rec.contacts || [], contacts);
  return saveRecord('clients', rec);
}

// ---------- Follow-up ----------
function daysSince(iso) {
  return Math.round((new Date(`${todayISO()}T00:00:00`) - new Date(`${iso}T00:00:00`)) / 86400000);
}
// Past clients with finished work, nothing open now, and no contact for a while. Best earners first.
function followUps() {
  const wait = Number(state.settings.followUpDays) || 60;
  return allClients().filter((c) => {
    if (c.record?.noFollowUp || !c.projects.some((p) => p.status === 'Delivered')) return false;
    if (c.projects.some((p) => ACTIVE.includes(p.status))) return false;
    const last = [c.last, c.record?.lastContacted || ''].sort().pop();
    return daysSince(last) >= wait;
  }).sort((a, b) => sum(b.projects) - sum(a.projects));
}
const followUpText = (c) => (state.settings.followUpMessage || DEFAULT_SETTINGS.followUpMessage).replaceAll('{name}', c.name);

function followUpLinks(c) {
  const text = encodeURIComponent(followUpText(c));
  const links = [];
  const wa = c.contacts.filter((x) => x.type === 'WhatsApp').map(contactHref).find(Boolean);
  if (wa) links.push(['WhatsApp', `${wa}${wa.includes('?') ? '&' : '?'}text=${text}`]);
  const mail = c.contacts.find((x) => x.type === 'Email');
  if (mail) links.push(['Email', `mailto:${mail.value}?body=${text}`]);
  return links;
}

async function markContacted(key) {
  const c = allClients().find((x) => x.key === key);
  if (!c) return;
  const rec = ensureClient(c.name);
  const before = rec.lastContacted || '';
  rec.lastContacted = todayISO();
  render();
  if (await saveRecord('clients', rec)) {
    toast(`${c.name}: next reminder in ${plural(Number(state.settings.followUpDays) || 60, 'day')}`, '', {
      label: 'Undo', run: async () => { rec.lastContacted = before; render(); await saveRecord('clients', rec); },
    });
  }
}

// ---------- Storage ----------
const storageKey = (base) => `texan_${base}_${state.user ? state.user.id : 'guest'}`;

function saveLocal() {
  for (const k of ['projects', 'clients', 'settings']) localStorage.setItem(storageKey(k), JSON.stringify(state[k]));
}

function loadLocal() {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(storageKey(k))); } catch { return null; } };
  state.projects = read('projects') || [];
  state.clients = read('clients') || [];
  state.settings = { ...DEFAULT_SETTINGS, theme: state.settings.theme, ...read('settings') };
}

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `Server error (${res.status})` }));
  if (!data.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// Remembers that this browser holds changes the database does not have yet.
const hasUnsynced = () => Boolean(state.user) && localStorage.getItem(storageKey('unsynced')) === '1';
function setUnsynced(on) {
  if (on) localStorage.setItem(storageKey('unsynced'), '1');
  else localStorage.removeItem(storageKey('unsynced'));
}

async function push(path, method, body) {
  saveLocal();
  if (!state.user) return true;
  try {
    await api(path, method, body);
    return true;
  } catch (err) {
    setUnsynced(true);
    render();
    toast(`Not saved to the database: ${err.message}. Your change is kept in this browser.`, 'error');
    return false;
  }
}
const saveRecord = (kind, rec) => push(`/api/${kind}`, 'POST', rec);
const removeRecord = (kind, id) => push(`/api/${kind}/${encodeURIComponent(id)}`, 'DELETE');
const saveSettings = () => push('/api/settings', 'POST', state.settings);

async function init() {
  try {
    const data = await api('/api/init');
    state.dbConnected = Boolean(data.dbConnected);
    state.user = data.user || null;
    if (state.dbConnected && state.user && !hasUnsynced()) {
      state.projects = data.projects || [];
      state.clients = data.clients || [];
      state.settings = { ...DEFAULT_SETTINGS, ...data.settings };
      saveLocal();
    } else loadLocal();
  } catch {
    state.dbConnected = false;
    loadLocal();
  }
  // Older CSV imports kept the sheet's label in front of the platform name.
  for (const p of state.projects) p.platform = stripTitleLabel(p.platform);
  state.loaded = true;
  applyTheme(state.settings.theme);
  render();
}

async function syncAll() {
  if (!state.user) return openAccount();
  try {
    await api('/api/settings', 'POST', state.settings);
    for (const c of state.clients) await api('/api/clients', 'POST', c);
    const data = await api('/api/projects/bulk', 'POST', { projects: state.projects, mode: 'merge' });
    state.projects = data.projects;
    state.dbConnected = true;
    setUnsynced(false);
    saveLocal();
    render();
    toast(`Synced ${plural(data.count, 'project')} and ${plural(state.clients.length, 'client')}`);
  } catch (err) {
    toast(`Sync failed: ${err.message}`, 'error');
  }
}

function applyTheme(theme) {
  state.settings.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = state.settings.theme;
  localStorage.setItem('texan_theme', state.settings.theme);
}

// ---------- Rendering: shell ----------
function render() {
  const due = state.loaded ? followUps().length : 0;
  $('nav').innerHTML = Object.entries(VIEWS).map(([id, [label, ic]]) =>
    `<button type="button" data-view="${id}" ${state.view === id ? 'aria-current="page"' : ''}>${icon(ic)}${label}${id === 'clients' && due ? `<span class="badge num" title="${plural(due, 'client')} to contact again">${due}</span>` : ''}</button>`).join('');
  $('btnSettings').innerHTML = `${icon('sliders')}<span>Settings</span>`;
  $('btnTheme').innerHTML = `${icon('theme')}<span>${state.settings.theme === 'dark' ? 'Light' : 'Dark'} theme</span>`;
  $('btnTheme').setAttribute('aria-label', 'Switch theme');
  $('btnAccount').innerHTML = `${icon('user')}<span>${esc(state.user ? state.user.name : 'Sign in')}</span>`;
  $('clientNames').innerHTML = allClients().map((c) => `<option value="${esc(c.name)}"></option>`).join('');
  if (!state.loaded) return;

  let notice = '';
  if (!state.dbConnected) notice = '<div class="notice">The database is offline. Changes are kept in this browser, and the tracker reconnects by itself.</div>';
  else if (hasUnsynced()) notice = '<div class="notice">Some changes are not in the database yet. <button type="button" class="linkish" data-act="sync">Sync now</button></div>';
  else if (!state.user) notice = `<div class="notice">You are not signed in, so this list lives only in this browser. <button type="button" class="linkish" data-act="account">Sign in</button></div>`;
  $('main').innerHTML = notice + { projects: viewProjects, monthly: viewMonthly, clients: viewClients }[state.view]();
  if (state.view === 'projects') renderProjectRows();
  if (state.view === 'clients') renderClientRows();
}

// ---------- Rendering: projects ----------
function filteredProjects() {
  const f = state.filters;
  const q = f.search.trim().toLowerCase();
  const thisMonth = todayISO().slice(0, 7);
  return state.projects.filter((p) => {
    if (f.status === 'Active' && !ACTIVE.includes(p.status)) return false;
    if (f.status === '5-star' && ratingOf(p) !== 5) return false;
    if (f.status === 'owed' && !isOwed(p)) return false;
    if (f.status === 'nopay' && !noPayment(p)) return false;
    if (STATUSES.includes(f.status) && p.status !== f.status) return false;
    const d = dateOf(p);
    if (f.period === 'month' && !d.startsWith(thisMonth)) return false;
    if (f.period === 'year' && !d.startsWith(thisMonth.slice(0, 4))) return false;
    if (f.period === 'custom' && ((f.from && d < f.from) || (f.to && d > f.to))) return false;
    if (!q) return true;
    return [p.projectName, p.rawTitle, p.platform, p.profile, p.orderId, p.client, p.storeName, p.assignTo, p.scopeOfWork].join(' ').toLowerCase().includes(q);
  });
}

function viewProjects() {
  const s = state.settings;
  const all = state.projects;
  const count = (st) => all.filter((p) => p.status === st).length;
  const active = all.filter((p) => ACTIVE.includes(p.status));
  const late = active.filter((p) => (deadlineNote(p) || [])[0] === 'late').length;
  const month = todayISO().slice(0, 7);
  const earned = sum(all.filter((p) => monthOf(p) === month));
  const target = Number(s.monthlyTarget) || 0;
  const net = sumNet(all.filter((p) => monthOf(p) === month));
  const owing = all.filter(isOwed);
  const unset = all.filter(noPayment).length;
  const pct = target ? Math.round((earned / target) * 100) : 0;
  const f = state.filters;
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('');

  return `
    <div class="page-head">
      <h1>Projects</h1>
      <div class="actions">
        <button type="button" class="btn" data-act="import">${icon('upload')}Import sheet</button>
        <button type="button" class="btn primary" data-act="new-project">${icon('plus')}New project</button>
      </div>
    </div>
    <section class="summary num" aria-label="Summary">
      <div class="stat">
        <div class="stat-label">${monthLabel(month)}</div>
        <div class="stat-value">${money(earned)}</div>
        <div class="stat-note">${money(net)} after fees</div>
        ${target
          ? `<div class="progress"><i style="width:${Math.min(100, pct)}%"></i></div><div class="stat-note">${pct}% of ${money(target)} target. <button type="button" class="linkish" data-act="settings">Edit</button></div>`
          : '<button type="button" class="linkish" data-act="settings">Set a monthly target</button>'}
      </div>
      <div class="stat">
        <div class="stat-label">Owed to you, after fees</div>
        <div class="stat-value">${money(owing.reduce((t, p) => t + owedOf(p), 0))}</div>
        <div class="stat-note">${owing.length ? `<button type="button" class="linkish" data-filter="owed">${plural(owing.length, 'delivered project')}</button>` : 'Nothing unpaid'}</div>
        ${unset ? `<div class="stat-note"><button type="button" class="linkish" data-filter="nopay">${unset} with payment not set</button></div>` : ''}
      </div>
      <div class="stat"><div class="stat-label">Active now</div><div class="stat-value">${active.length}</div><div class="stat-note ${late ? 'alert' : ''}">${late ? `${late} late` : 'None late'}</div></div>
      <div class="stat"><div class="stat-label">Delivered</div><div class="stat-value">${count('Delivered') + (Number(s.deliveryOffset) || 0)}</div><div class="stat-note">All time</div></div>
      <div class="stat"><div class="stat-label">5-star reviews</div><div class="stat-value">${all.filter((p) => ratingOf(p) === 5).length + (Number(s.fiveStarOffset) || 0)}</div><div class="stat-note">All time</div></div>
      <div class="stat"><div class="stat-label">Cancelled</div><div class="stat-value">${count('Cancelled') + (Number(s.cancelledOffset) || 0)}</div><div class="stat-note">All time</div></div>
    </section>
    <div class="filters">
      <label class="search">${icon('search')}<input class="input" type="search" id="search" placeholder="Search client, order, store" aria-label="Search projects" value="${esc(f.search)}" /></label>
      <select class="input" id="fStatus" aria-label="Status">${opts([['All', 'All statuses'], ['Active', 'Active'], ...STATUSES.map((x) => [x, x]), ['5-star', '5-star only'], ['owed', 'Delivered, not fully paid'], ['nopay', 'Delivered, payment not set']], f.status)}</select>
      <select class="input" id="fPeriod" aria-label="Period">${opts([['all', 'All time'], ['month', 'This month'], ['year', 'This year'], ['custom', 'Custom dates']], f.period)}</select>
      ${f.period === 'custom' ? `<input class="input" type="date" id="fFrom" aria-label="From" value="${f.from}" /><input class="input" type="date" id="fTo" aria-label="To" value="${f.to}" />` : ''}
      <span class="muted num push" id="count"></span>
      <details class="menu">
        <summary class="btn icon" aria-label="Export and sync">${icon('dots')}</summary>
        <div>
          <button type="button" data-act="copy-tsv">${icon('copy')}Copy for Google Sheets</button>
          <button type="button" data-act="csv">${icon('download')}Download CSV</button>
          <button type="button" data-act="sync">${icon('sync')}Sync to database</button>
        </div>
      </details>
    </div>
    <section class="panel" id="rows"></section>`;
}

function projectTable(list) {
  return `<table>
    <thead><tr><th>Project</th><th class="right">Amount</th><th>Deadline</th><th>Status</th><th>Payment</th><th>Rating</th><th class="col-links">Links</th></tr></thead>
    <tbody>${list.map((p) => {
      const note = deadlineNote(p);
      const due = normalizeDateToISO(p.deadline);
      const r = ratingOf(p);
      const sub = subtitleOf(p);
      const links = p.links || [];
      return `<tr>
        <td><button type="button" class="row-title" data-project="${esc(p.id)}">${esc(titleOf(p))}</button>${sub ? `<div class="row-sub">${esc(sub)}</div>` : ''}</td>
        <td class="right num"><strong>${money(p.amount)}</strong>${feeOf(p) && p.status !== 'Cancelled' ? `<div class="row-sub">${money(netOf(p))} net</div>` : ''}</td>
        <td class="num span ${due ? '' : 'none'}">${due ? dayLabel(due) : '<span class="muted">Not set</span>'}${note ? ` <div class="${note[0]}">${note[1]}</div>` : ''}</td>
        <td><select class="status" data-s="${esc(p.status)}" data-status="${esc(p.id)}" aria-label="Status">${STATUSES.map((s) => `<option ${s === p.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
        <td><select class="status" data-pay="${esc(p.paymentStatus || '')}" data-payment="${esc(p.id)}" aria-label="Payment">${PAYMENTS.map(([v, l]) => `<option value="${v}" ${v === (p.paymentStatus || '') ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td><select class="status" data-rating="${esc(p.id)}" aria-label="Rating">${[0, 5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${n === r ? 'selected' : ''}>${n ? `${n} ★` : 'No rating'}</option>`).join('')}</select></td>
        <td class="col-links span none"><div class="chips">${links.slice(0, 3).map((l) => copyChip(l.category || 'Link', l.url)).join('')}${links.length > 3 ? `<button type="button" class="chip" data-project="${esc(p.id)}">${links.length - 3} more</button>` : ''}</div></td>
      </tr>`;
    }).join('')}</tbody></table>`;
}

function renderProjectRows() {
  const list = filteredProjects();
  $('count').textContent = `${plural(list.length, 'project')}, ${money(sum(list))}`;
  if (list.length) $('rows').innerHTML = projectTable(list);
  else if (state.projects.length) $('rows').innerHTML = `<div class="empty"><h2>Nothing matches</h2><p>Try another search or clear the filters.</p><button type="button" class="btn" data-act="clear-filters">Clear filters</button></div>`;
  else $('rows').innerHTML = `<div class="empty"><h2>No projects yet</h2><p>Add a current project, or log work you finished in earlier months.</p><div class="actions"><button type="button" class="btn primary" data-act="new-project">New project</button><button type="button" class="btn" data-act="past">Add past work</button></div></div>`;
}

// ---------- Rendering: monthly ----------
function viewMonthly() {
  const year = state.month.slice(0, 4);
  const inYear = state.projects.filter((p) => dateOf(p).startsWith(year));
  const byMonth = MONTHS.map((_, i) => inYear.filter((p) => Number(monthOf(p).slice(5)) === i + 1));
  const totals = byMonth.map(sum);
  const max = Math.max(...totals, 1);
  const clientsIn = (list) => new Set(list.map((p) => nameKey(p.client)).filter(Boolean)).size;
  const list = byMonth[Number(state.month.slice(5)) - 1].sort((a, b) => dateOf(b).localeCompare(dateOf(a)));

  return `
    <div class="page-head">
      <h1>Monthly</h1>
      <div class="actions">
        <div class="year num">
          <button type="button" class="btn quiet icon" data-year="-1" aria-label="Previous year">${icon('left')}</button>
          <strong>${year}</strong>
          <button type="button" class="btn quiet icon" data-year="1" aria-label="Next year">${icon('right')}</button>
        </div>
        <button type="button" class="btn primary" data-act="past">${icon('plus')}Add past work</button>
      </div>
    </div>
    <section class="panel chart-panel num" aria-label="Earnings by month in ${year}">
      <div class="chart-head">
        <div><div class="stat-label">Earned in ${year}</div><div class="stat-value">${money(sum(inYear))}</div></div>
        <div><div class="stat-label">After fees</div><div class="stat-value">${money(sumNet(inYear))}</div></div>
        <div><div class="stat-label">Projects</div><div class="stat-value">${inYear.length}</div></div>
        <div><div class="stat-label">Clients</div><div class="stat-value">${clientsIn(inYear)}</div></div>
      </div>
      <div class="chart">${totals.map((t, i) => {
        const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
        const label = `${MONTHS[i]}: ${money(t)}, ${money(sumNet(byMonth[i]))} after fees, ${plural(byMonth[i].length, 'project')}, ${plural(clientsIn(byMonth[i]), 'client')}`;
        return `<button type="button" class="bar" data-month="${ym}" aria-pressed="${ym === state.month}" aria-label="${label}" title="${label}">
          <span class="val">${money(Math.round(t))}</span><i style="height:${t ? Math.max(3, (t / max) * 72) : 0}%"></i><span class="mon"><b>${MONTHS[i].slice(0, 3)}</b></span></button>`;
      }).join('')}</div>
    </section>
    <div class="month-head">
      <h2>${monthLabel(state.month)}</h2>
      <span class="muted num">${plural(clientsIn(list), 'client')}, ${plural(list.length, 'project')}, ${money(sum(list))} (${money(sumNet(list))} after fees)</span>
    </div>
    <section class="panel">${list.length ? projectTable(list) : `<div class="empty"><h2>No work logged for ${monthLabel(state.month)}</h2><p>Add the clients you worked with that month and what you earned.</p><button type="button" class="btn" data-act="past">Add past work</button></div>`}</section>`;
}

// ---------- Rendering: clients ----------
function viewClients() {
  return `
    <div class="page-head">
      <h1>Clients</h1>
      <div class="actions">
        <button type="button" class="btn" data-act="clients-csv">${icon('download')}Download CSV</button>
        <button type="button" class="btn primary" data-act="new-client">${icon('plus')}New client</button>
      </div>
    </div>
    ${followUpSection()}
    <div class="filters" style="margin-top:0">
      <label class="search">${icon('search')}<input class="input" type="search" id="clientSearch" placeholder="Search name, email, number" aria-label="Search clients" value="${esc(state.clientSearch)}" /></label>
      <span class="muted num push" id="count"></span>
    </div>
    <section class="panel" id="rows"></section>`;
}

function followUpSection() {
  const list = followUps();
  if (!list.length) return '';
  const shown = state.allFollowUps ? list : list.slice(0, 4);
  return `<section class="follow">
    <div class="block-head"><h2>Contact again</h2><button type="button" class="btn quiet small" data-act="settings">Edit message</button></div>
    <p class="muted">No work or contact for ${plural(Number(state.settings.followUpDays) || 60, 'day')} or more. Links open with your message ready to send.</p>
    <div class="list panel">${shown.map((c) => {
      const links = followUpLinks(c);
      return `<div class="follow-row"><div><button type="button" class="row-title" data-client="${esc(c.key)}">${esc(c.name)}</button><div class="row-sub num">Last worked ${monthLabel(c.last.slice(0, 7))}, ${money(sum(c.projects))} total</div></div>
        <div class="actions">${links.map(([l, href]) => `<a class="btn small" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${icon('open', 15)}${l}</a>`).join('')}
          ${links.length ? '' : `<button type="button" class="btn small" data-client-edit="${esc(c.key)}">${icon('plus', 15)}Add contact info</button>`}
          <button type="button" class="btn small" data-copy="${esc(followUpText(c))}" data-label="Message copied">${icon('copy', 15)}Message</button>
          <button type="button" class="btn small" data-contacted="${esc(c.key)}">${icon('check', 15)}Contacted</button></div></div>`;
    }).join('')}</div>
    ${list.length > shown.length ? `<button type="button" class="btn small quiet" data-act="all-follow">Show all ${list.length}</button>` : ''}
  </section>`;
}

function renderClientRows() {
  const q = state.clientSearch.trim().toLowerCase();
  const all = allClients();
  const list = all.filter((c) => !q || [c.name, c.record?.notes, ...c.contacts.map((x) => x.value)].join(' ').toLowerCase().includes(q));
  $('count').textContent = plural(list.length, 'client');
  if (!list.length) {
    $('rows').innerHTML = all.length
      ? '<div class="empty"><h2>No client found</h2><p>Try a different name, email or number.</p></div>'
      : '<div class="empty"><h2>No clients yet</h2><p>Save a client with their website, email, WhatsApp and social links. Clients from your projects appear here too.</p><button type="button" class="btn primary" data-act="new-client">New client</button></div>';
    return;
  }
  $('rows').innerHTML = `<table>
    <thead><tr><th>Client</th><th>Contact, click to copy</th><th>Last worked</th><th class="right">Total</th></tr></thead>
    <tbody>${list.map((c) => `<tr>
      <td><button type="button" class="row-title" data-client="${esc(c.key)}">${esc(c.name)}</button><div class="row-sub">${plural(c.projects.length, 'project')}</div></td>
      <td class="span" style="order:3"><div class="chips">${c.contacts.length
        ? c.contacts.map((x) => copyChip(x.type, x.value)).join('')
        : `<button type="button" class="chip" data-client-edit="${esc(c.key)}">${icon('plus', 14)}Add contact info</button>`}</div></td>
      <td class="num none">${c.last ? monthLabel(c.last.slice(0, 7)) : '<span class="muted">No projects</span>'}</td>
      <td class="right num"><strong>${money(sum(c.projects))}</strong></td>
    </tr>`).join('')}</tbody></table>`;
}

// ---------- Drawer ----------
let drawerDirty = false;
let onSubmit = null;

function openDrawer({ title, body, foot = '', submit = null }) {
  const d = $('drawer');
  const tag = submit ? 'form' : 'div';
  d.innerHTML = `<${tag} style="display:flex;flex-direction:column;flex:1;min-height:0">
    <div class="d-head"><h2 id="drawerTitle">${esc(title)}</h2><button type="button" class="btn quiet icon small" data-act="close" aria-label="Close">${icon('close')}</button></div>
    <div class="d-body">${body}</div>${foot ? `<div class="d-foot">${foot}</div>` : ''}</${tag}>`;
  onSubmit = submit;
  drawerDirty = false;
  if (!d.open) d.showModal();
}
function closeDrawer() { drawerDirty = false; $('drawer').close(); }

const field = (label, name, value = '', attrs = '', cls = '') =>
  `<label class="field ${cls}"><span>${label}</span><input class="input" name="${name}" value="${esc(value)}" ${attrs} /></label>`;
const area = (label, name, value = '', attrs = '') =>
  `<label class="field wide"><span>${label}</span><textarea class="input" name="${name}" ${attrs}>${esc(value)}</textarea></label>`;
const select = (label, name, options, value) =>
  `<label class="field"><span>${label}</span><select class="input" name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
const statusSelect = (v) => select('Status', 'status', STATUSES.map((s) => [s, s]), v);
const ratingSelect = (v) => select('Rating', 'rating', [[0, 'No rating'], [5, '5 ★'], [4, '4 ★'], [3, '3 ★'], [2, '2 ★'], [1, '1 ★']], v);
const formData = (form) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()]));

function contactList(contacts) {
  return `<div class="list">${contacts.map((c) => {
    const href = contactHref(c);
    return `<div class="contact"><span class="muted type">${esc(c.type)}</span><span class="value">${esc(c.value)}</span><div class="actions">
      ${href ? `<a class="btn quiet icon small" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(c.type)}" title="Open">${icon('open', 16)}</a>` : ''}
      <button type="button" class="btn small" data-copy="${esc(c.value)}" data-label="${esc(c.type)} copied">${icon('copy', 15)}Copy</button></div></div>`;
  }).join('')}</div>`;
}

function contactBlock(name) {
  const c = findClient(name);
  const contacts = c ? c.contacts : [];
  const all = [name, ...contacts.map((x) => `${x.type}: ${x.value}`)].join('\n');
  return `<section class="block">
    <div class="block-head"><h3>Contact info</h3>${contacts.length > 1 ? `<button type="button" class="btn quiet small" data-copy="${esc(all)}" data-label="All contact info copied">${icon('copy', 15)}Copy all</button>` : ''}</div>
    ${contacts.length ? contactList(contacts) : `<div><button type="button" class="btn small" data-client-edit="${esc(nameKey(name))}">${icon('plus', 15)}Add contact info</button></div>`}
  </section>`;
}

// ---------- Drawer: project ----------
function openProject(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  const facts = [
    ['Amount', money(p.amount)], ['After fees', p.status === 'Cancelled' ? '' : `${money(netOf(p))} (${feeOf(p)}% fee)`], ['Status', p.status],
    ['Payment', p.paymentStatus === 'Partial' ? `${money(p.paidAmount)} of ${money(p.amount)} paid` : paymentLabel(p.paymentStatus)], ['Counted in', monthLabel(monthOf(p))],
    ['Deadline', dayLabel(normalizeDateToISO(p.deadline)) || p.deadlineRaw], ['Rating', ratingOf(p) ? `${ratingOf(p)} ★` : ''],
    ['Platform', p.platform], ['Profile', p.profile], ['Order ID', p.orderId], ['Store', p.storeName],
    ['Assigned to', p.assignTo], ['Assigned by', p.assignedBy],
  ].filter(([, v]) => v);
  const text = (label, value) => (value ? `<section class="block"><div class="block-head"><h3>${label}</h3><button type="button" class="btn quiet small" data-copy="${esc(value)}" data-label="${label} copied">${icon('copy', 15)}Copy</button></div><div class="prose">${esc(value)}</div></section>` : '');
  openDrawer({
    title: titleOf(p),
    body: `
      <dl class="facts num">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}
        ${p.client ? `<div><dt>Client</dt><dd><button type="button" class="linkish" data-client="${esc(nameKey(p.client))}">${esc(p.client)}</button></dd></div>` : ''}</dl>
      ${p.client ? contactBlock(p.client) : ''}
      ${(p.links || []).length ? `<section class="block"><div class="block-head"><h3>Links</h3></div>${contactList(p.links.map((l) => ({ type: l.category, value: l.url })))}</section>` : ''}
      ${text('Client instructions', p.instructions)}${text('Scope of work', p.scopeOfWork)}${text('Credentials and notes', p.credentials)}
      ${(p.revisionLog || []).length ? `<section class="block"><h3>Revisions</h3>${p.revisionLog.map((r) => `<div class="prose">${esc(r.note)}</div>`).join('')}</section>` : ''}`,
    foot: `<button type="button" class="btn primary" data-project-edit="${esc(p.id)}">Edit project</button><button type="button" class="btn quiet danger push" data-project-delete="${esc(p.id)}">Delete</button>`,
  });
}

function editProject(id, payment) {
  const existing = state.projects.find((x) => x.id === id);
  const p = existing || createEmptyProject('manual');
  openDrawer({
    title: existing ? 'Edit project' : 'New project',
    body: `
      <div class="fields">
        ${field('Project name', 'projectName', p.projectName, 'placeholder="Homepage redesign"', 'wide')}
        ${field('Client', 'client', p.client, 'list="clientNames" autocomplete="off"')}
        ${field('Amount ($)', 'amount', p.amount || '', 'type="number" min="0" step="0.01" inputmode="decimal"')}
        ${field('Deadline', 'deadline', normalizeDateToISO(p.deadline), 'type="date"')}
        ${statusSelect(p.status)}
        ${select('Payment', 'paymentStatus', PAYMENTS, payment || p.paymentStatus || '')}
        ${field('Paid so far ($)', 'paidAmount', p.paidAmount || '', 'type="number" min="0" step="0.01" inputmode="decimal"', (payment || p.paymentStatus) === 'Partial' ? '' : 'gone')}
        ${field('Platform', 'platform', p.platform, 'placeholder="Shopify, WordPress"')}
        ${field('Order ID', 'orderId', p.orderId)}
      </div>
      <details class="more" ${existing ? 'open' : ''}><summary>More details</summary>
        <div class="fields">
          <label class="field"><span>Work date</span><input class="input" type="date" name="workDate" value="${esc(p.workDate || '')}" /><span class="hint">Sets the month it counts in. Left empty, the deadline is used.</span></label>
          ${ratingSelect(ratingOf(p))}
          <label class="field"><span>Fee (%)</span><input class="input" name="feePercent" type="number" min="0" max="100" step="any" value="${esc(p.feePercent ?? '')}" placeholder="${autoFee(p)}" /><span class="hint">Leave empty to use the fee from Settings.</span></label>
          ${field('Profile', 'profile', p.profile)}
          ${field('Store name', 'storeName', p.storeName)}
          ${field('Assigned to', 'assignTo', p.assignTo)}
          ${field('Assigned by', 'assignedBy', p.assignedBy)}
          ${area('Links, one per line', 'links', (p.links || []).map((l) => l.url).join('\n'))}
          ${area('Client instructions', 'instructions', p.instructions)}
          ${area('Scope of work', 'scopeOfWork', p.scopeOfWork)}
          ${area('Credentials and notes', 'credentials', p.credentials)}
        </div>
      </details>`,
    foot: `<button class="btn primary">Save project</button><button type="button" class="btn" ${existing ? `data-project="${esc(p.id)}"` : 'data-act="close"'}>Cancel</button>`,
    async submit(form) {
      const v = formData(form);
      const pipe = parsePipeTitle(v.projectName);
      if (!v.projectName && !v.client) return toast('Enter a project name or a client', 'error');
      const known = p.links || [];
      if (pipe) for (const k of ['platform', 'profile', 'orderId', 'client']) v[k] = v[k] || pipe[k];
      Object.assign(p, v, {
        rawTitle: pipe ? pipe.rawTitle : p.rawTitle,
        amount: Number(v.amount) || (pipe ? pipe.amount : 0),
        paidAmount: v.paymentStatus === 'Partial' ? Number(v.paidAmount) || 0 : 0,
        feePercent: v.feePercent === '' ? null : Number(v.feePercent),
        rating: Number(v.rating),
        fiveStar: Number(v.rating) === 5,
        links: extractLinksFromText([v.links, v.instructions, v.scopeOfWork, v.credentials].join('\n'))
          .map((l) => known.find((k) => k.url === l.url) || l),
        updatedAt: new Date().toISOString(),
      });
      if (!existing) state.projects.unshift(p);
      const ok = await saveRecord('projects', p);
      render();
      openProject(p.id);
      if (ok) toast('Project saved');
    },
  });
}

async function deleteProject(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  state.projects = state.projects.filter((x) => x !== p);
  closeDrawer();
  render();
  if (await removeRecord('projects', id)) {
    toast('Project deleted', '', { label: 'Undo', run: async () => { state.projects.unshift(p); render(); await saveRecord('projects', p); } });
  }
}

// ---------- Drawer: past work ----------
function openPast(client = '') {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const ym = state.view === 'monthly' ? state.month : localISO(prev).slice(0, 7);
  const years = [];
  for (let y = now.getFullYear(); y >= Math.min(2015, Number(ym.slice(0, 4))); y--) years.push([y, y]);
  if (!years.some(([y]) => y === Number(ym.slice(0, 4)))) years.unshift([ym.slice(0, 4), ym.slice(0, 4)]);
  openDrawer({
    title: 'Add past work',
    body: `
      <div class="fields">
        ${select('Month', 'month', MONTHS.map((m, i) => [String(i + 1).padStart(2, '0'), m]), ym.slice(5))}
        ${select('Year', 'year', years, ym.slice(0, 4))}
        ${field('Client', 'client', client, 'list="clientNames" autocomplete="off" required', 'wide')}
        ${field('What you did', 'projectName', '', 'placeholder="Shopify store setup"', 'wide')}
        ${field('Amount ($)', 'amount', '', 'type="number" min="0" step="0.01" inputmode="decimal"')}
        ${field('Platform', 'platform', '', 'placeholder="Shopify, WordPress"')}
        ${statusSelect('Delivered')}
        ${select('Payment', 'paymentStatus', PAYMENTS.filter(([k]) => k !== 'Partial'), 'Paid')}
        ${ratingSelect(0)}
        ${field('Fee (%)', 'feePercent', '', `type="number" min="0" max="100" step="any" placeholder="${Number(state.settings.platformFeePercent) || 0}"`)}
        <label class="field wide"><span>Contact info (optional)</span><textarea class="input" name="contacts" placeholder="Paste website, email, WhatsApp, social links"></textarea><span class="hint">Saved to this client. Each item is sorted automatically.</span></label>
      </div>`,
    foot: '<button class="btn primary">Save</button><button class="btn" value="again">Save and add another</button><button type="button" class="btn quiet" data-act="close">Cancel</button>',
    async submit(form, again) {
      const v = formData(form);
      const p = createEmptyProject('manual');
      Object.assign(p, {
        client: v.client, projectName: v.projectName, amount: Number(v.amount) || 0, platform: v.platform, status: v.status,
        paymentStatus: v.paymentStatus, feePercent: v.feePercent === '' ? null : Number(v.feePercent),
        rating: Number(v.rating), fiveStar: Number(v.rating) === 5, workDate: `${v.year}-${v.month}-01`,
      });
      state.projects.unshift(p);
      const ok = (await saveRecord('projects', p)) & (await addContacts(v.client, parseContacts(v.contacts)));
      state.month = monthOf(p);
      render();
      if (ok) toast(`Saved to ${monthLabel(state.month)}`);
      if (!again) return closeDrawer();
      for (const n of ['client', 'projectName', 'amount', 'contacts']) form.elements[n].value = '';
      drawerDirty = false;
      form.elements.client.focus();
    },
  });
}

// ---------- Drawer: client ----------
function openClient(key) {
  const c = allClients().find((x) => x.key === key);
  if (!c) return;
  openDrawer({
    title: c.name,
    body: `
      <dl class="facts num"><div><dt>Total earned</dt><dd>${money(sum(c.projects))}</dd></div><div><dt>After fees</dt><dd>${money(sumNet(c.projects))}</dd></div><div><dt>Projects</dt><dd>${c.projects.length}</dd></div>${c.record?.lastContacted ? `<div><dt>Last contacted</dt><dd>${dayLabel(c.record.lastContacted)}</dd></div>` : ''}</dl>
      ${contactBlock(c.name)}
      ${c.record?.notes ? `<section class="block"><h3>Notes</h3><div class="prose">${esc(c.record.notes)}</div></section>` : ''}
      <section class="block"><div class="block-head"><h3>Work history</h3><button type="button" class="btn quiet small" data-past="${esc(c.name)}">${icon('plus', 15)}Add past work</button></div>
        ${c.projects.length ? `<div class="list num">${c.projects.map((p) => `<button type="button" class="job" data-project="${esc(p.id)}"><span>${monthLabel(monthOf(p))}<br><span class="muted">${esc(titleOf(p) === c.name ? [p.platform, p.orderId].filter(Boolean).join(' · ') || p.status : titleOf(p))}</span></span><span class="right"><strong>${money(p.amount)}</strong>${p.status === 'Delivered' ? '' : `<br><span data-s="${esc(p.status)}">${esc(p.status)}</span>`}</span></button>`).join('')}</div>` : '<p class="muted">No projects with this client yet.</p>'}
      </section>`,
    foot: `<button type="button" class="btn primary" data-client-edit="${esc(c.key)}">Edit client</button>${c.record ? `<button type="button" class="btn quiet danger push" data-client-delete="${esc(c.record.id)}">Delete contact info</button>` : ''}`,
  });
}

const contactRow = (c) => `<div class="contact-edit">
  <select class="input" aria-label="Type">${CONTACT_TYPES.map((t) => `<option ${t === c.type ? 'selected' : ''}>${t}</option>`).join('')}</select>
  <input class="input" aria-label="Value" value="${esc(c.value)}" />
  <button type="button" class="btn quiet icon" data-act="remove-contact" aria-label="Remove">${icon('close', 16)}</button></div>`;

const readContactRows = () => [...document.querySelectorAll('.contact-edit')]
  .map((r) => ({ type: r.querySelector('select').value, value: r.querySelector('input').value.trim() }))
  .filter((c) => c.value);

function sortPastedContacts() {
  const box = $('pasteContacts');
  const found = parseContacts(box.value);
  if (!found.length) return false;
  $('contactRows').innerHTML = mergeContacts(readContactRows(), found).map(contactRow).join('');
  box.value = '';
  return true;
}

function editClient(key) {
  const c = allClients().find((x) => x.key === key);
  const rec = c?.record || { id: newId('client'), name: c?.name || '', notes: '', contacts: [] };
  openDrawer({
    title: c ? `Edit ${c.name}` : 'New client',
    body: `
      ${field('Client name', 'name', rec.name, 'required autocomplete="off"')}
      <label class="field"><span>Paste contact info</span><textarea class="input" id="pasteContacts" placeholder="Paste website, email, WhatsApp, social links together"></textarea><span class="hint">Each item is sorted into the list below. You can fix the type afterwards.</span></label>
      <div class="block"><span class="field-label">Contact info</span><div id="contactRows">${(rec.contacts || []).map(contactRow).join('')}</div>
        <div><button type="button" class="btn small" data-act="add-contact">${icon('plus', 15)}Add one by hand</button></div></div>
      ${area('Notes', 'notes', rec.notes, 'placeholder="Country, preferences, how you met"')}
      <label class="check"><input type="checkbox" name="noFollowUp" ${rec.noFollowUp ? 'checked' : ''} /> Do not remind me to contact this client</label>`,
    foot: `<button class="btn primary">Save client</button><button type="button" class="btn" ${c ? `data-client="${esc(c.key)}"` : 'data-act="close"'}>Cancel</button>`,
    async submit(form) {
      const v = formData(form);
      const newKey = nameKey(v.name);
      if (!newKey) return toast('Enter a client name', 'error');
      if (newKey !== key && findClient(v.name)) return toast(`${v.name} is already in your clients`, 'error');
      const leftover = $('pasteContacts').value.trim();
      if (leftover && !sortPastedContacts()) return toast('No contact found in the pasted text. Add it by hand or clear the box.', 'error');
      Object.assign(rec, { name: v.name, notes: v.notes, noFollowUp: 'noFollowUp' in v, contacts: readContactRows() });
      if (!state.clients.includes(rec)) state.clients.push(rec);
      let ok = await saveRecord('clients', rec);
      // Projects refer to clients by name, so a rename carries over to them.
      for (const p of c ? c.projects : []) {
        if (p.client === v.name) continue;
        p.client = v.name;
        ok = (await saveRecord('projects', p)) && ok;
      }
      render();
      openClient(newKey);
      if (ok) toast('Client saved');
    },
  });
}

async function deleteClient(id) {
  const rec = state.clients.find((c) => c.id === id);
  if (!rec) return;
  state.clients = state.clients.filter((c) => c !== rec);
  closeDrawer();
  render();
  if (await removeRecord('clients', id)) {
    toast('Contact info deleted', '', { label: 'Undo', run: async () => { state.clients.push(rec); render(); await saveRecord('clients', rec); } });
  }
}

// ---------- Drawer: import, settings, account ----------
function openImport() {
  openDrawer({
    title: 'Import sheet',
    body: `
      <label class="field"><span>Google Sheet or Drive folder link</span><input class="input" type="url" name="url" placeholder="https://docs.google.com/spreadsheets/d/..." /><span class="hint">Sharing must be "Anyone with the link". A folder link imports every Google Sheet directly inside it.</span></label>
      <label class="field"><span>Or paste the copied cells</span><textarea class="input" name="raw" style="min-height:200px" placeholder="Shopify || Profile || Order ID || client || $180"></textarea></label>
      <p class="hint">Columns such as Date, Client, Amount, Status, Email, WhatsApp and Website are recognised, so a list of past work can be pasted in one go.</p>`,
    foot: '<button class="btn primary">Import</button><button type="button" class="btn" data-act="close">Cancel</button>',
    async submit(form) {
      const { url, raw } = formData(form);
      if (!url && !raw) return toast('Add a sheet link or paste some cells', 'error');
      let parsed;
      let missed = 0;
      if (raw) {
        parsed = parseSheetInput(raw, 'paste');
        if (url) for (const p of parsed) p.links = extractLinksFromText(url, p.links);
      } else {
        const button = form.querySelector('.d-foot .primary');
        button.textContent = 'Importing...';
        let data;
        try { data = await api('/api/fetch-sheet', 'POST', { url }); } finally { button.textContent = 'Import'; }
        missed = data.failed;
        parsed = data.sheets.flatMap((sheet) => {
          // A folder can hold sheets that are not project sheets.
          const found = parseSheetInput(sheet.csv, 'sheet').filter((p) => !data.folder || p.client || p.orderId || p.amount);
          if (!found.length) missed += 1;
          for (const p of found) p.links = extractLinksFromText(sheet.url, p.links);
          return found;
        });
      }
      if (!parsed.length) return toast('No project details found in that sheet', 'error');
      const { fresh, repeated } = splitDuplicates(parsed);
      const ok = await addImported(fresh);
      render();
      if (repeated.length) return showRepeated(fresh.length, repeated);
      closeDrawer();
      if (ok) toast(`Imported ${plural(fresh.length, 'project')}${missed ? `. ${plural(missed, 'sheet')} could not be read as projects` : ''}`);
    },
  });
}

// Same order ID means the same project. Rows without one must match on every detail.
function importKey(p) {
  const order = nameKey(p.orderId);
  // Direct clients often keep the template text "Order_ID", so only a value with digits counts.
  if (/\d/.test(order)) return `order:${order}`;
  return JSON.stringify([nameKey(p.client), nameKey(p.projectName), p.workDate || '', normalizeDateToISO(p.deadline), Number(p.amount) || 0]);
}

// Each saved project cancels out one matching row, so two equal jobs in one sheet both survive the first import.
function splitDuplicates(parsed) {
  const saved = new Map();
  for (const p of state.projects) saved.set(importKey(p), (saved.get(importKey(p)) || 0) + 1);
  const fresh = [];
  const repeated = [];
  for (const p of parsed) {
    const left = saved.get(importKey(p)) || 0;
    if (left) { saved.set(importKey(p), left - 1); repeated.push(p); } else fresh.push(p);
  }
  return { fresh, repeated };
}

async function addImported(list) {
  for (const p of list) {
    const contacts = p.contacts || [];
    delete p.contacts;
    if (!p.paymentStatus && p.status !== 'Delivered') p.paymentStatus = 'Unpaid';
    state.projects.unshift(p);
    if (!(await saveRecord('projects', p)) || !(await addContacts(p.client, contacts))) return false;
  }
  return true;
}

function showRepeated(added, repeated) {
  openDrawer({
    title: `${plural(added, 'project')} imported, ${repeated.length} skipped`,
    body: `<p>These are already in your tracker, so they were not added again. The saved versions were not changed.</p>
      <div class="list num">${repeated.map((p) => `<div class="job"><span>${esc(titleOf(p))}<br><span class="muted">${esc([p.orderId, dayLabel(p.workDate || normalizeDateToISO(p.deadline))].filter(Boolean).join(' · '))}</span></span><strong>${money(p.amount)}</strong></div>`).join('')}</div>`,
    foot: '<button type="button" class="btn primary" data-act="close">Done</button><button class="btn">Add them anyway</button>',
    async submit() {
      const ok = await addImported(repeated);
      render();
      closeDrawer();
      if (ok) toast(`Added ${plural(repeated.length, 'project')}`);
    },
  });
}

const feeRow = (r) => `<div class="fee-edit"><input class="input" list="feeNames" aria-label="Profile or platform" placeholder="Profile or platform" value="${esc(r.name)}" />
  <input class="input" type="number" min="0" max="100" step="any" aria-label="Fee percent" placeholder="%" value="${esc(r.percent)}" />
  <button type="button" class="btn quiet icon" data-act="remove-fee" aria-label="Remove">${icon('close', 16)}</button></div>`;

function openSettings() {
  const s = state.settings;
  openDrawer({
    title: 'Settings',
    body: `
      ${field('Monthly target ($)', 'monthlyTarget', s.monthlyTarget || '', 'type="number" min="0" step="any"')}
      <div class="block"><h3>Fees</h3><p class="muted">Taken off each amount to show what you really receive.</p>
        ${field('Usual fee (%)', 'platformFeePercent', s.platformFeePercent ?? 20, 'type="number" min="0" max="100" step="any"')}
        <span class="field-label">Different fee for</span>
        <div id="feeRows">${(s.feeRules || []).map(feeRow).join('')}</div>
        <datalist id="feeNames">${[...new Map(state.projects.flatMap((p) => [p.profile, p.platform]).filter(Boolean).map((n) => [nameKey(n), n])).values()].map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist>
        <div><button type="button" class="btn small" data-act="add-fee">${icon('plus', 15)}Add another</button></div></div>
      <div class="block"><h3>Contact again</h3>
        ${field('Remind me after (days)', 'followUpDays', s.followUpDays || 60, 'type="number" min="1" step="1" required')}
        <label class="field"><span>Message</span><textarea class="input" name="followUpMessage" style="min-height:110px">${esc(s.followUpMessage || DEFAULT_SETTINGS.followUpMessage)}</textarea><span class="hint">{name} becomes the client's name.</span></label></div>
      <div class="block"><h3>Starting counts</h3><p class="muted">Work from before this tracker, added to the all-time numbers.</p>
        <div class="fields">
          ${field('Delivered', 'deliveryOffset', s.deliveryOffset || 0, 'type="number"')}
          ${field('5-star reviews', 'fiveStarOffset', s.fiveStarOffset || 0, 'type="number"')}
          ${field('Cancelled', 'cancelledOffset', s.cancelledOffset || 0, 'type="number"')}
        </div></div>`,
    foot: '<button class="btn primary">Save</button><button type="button" class="btn" data-act="close">Cancel</button>',
    async submit(form) {
      for (const [k, v] of Object.entries(formData(form))) state.settings[k] = k === 'followUpMessage' ? v : Number(v) || 0;
      state.settings.feeRules = [...form.querySelectorAll('.fee-edit')]
        .map((r) => { const [n, pct] = r.querySelectorAll('input'); return { name: n.value.trim(), percent: Number(pct.value) || 0 }; })
        .filter((r) => r.name);
      const ok = await saveSettings();
      closeDrawer();
      render();
      if (ok) toast('Saved');
    },
  });
}

function openAccount(mode = 'login') {
  if (state.user) {
    return openDrawer({
      title: 'Account',
      body: `<dl class="facts"><div><dt>Name</dt><dd>${esc(state.user.name)}</dd></div><div><dt>Username</dt><dd>${esc(state.user.username)}</dd></div></dl><p class="muted">Your projects and clients are visible only to this account.</p>`,
      foot: '<button type="button" class="btn danger" data-act="logout">Sign out</button>',
    });
  }
  const reg = mode === 'register';
  openDrawer({
    title: reg ? 'Create account' : 'Sign in',
    body: `
      <div class="tabs"><button type="button" class="btn small" data-auth="login" aria-pressed="${!reg}">Sign in</button><button type="button" class="btn small" data-auth="register" aria-pressed="${reg}">Create account</button></div>
      ${reg ? field('Your name', 'name', '', 'autocomplete="name"') : ''}
      ${field('Username or email', 'username', '', 'required autocomplete="username"')}
      ${field('Password', 'password', '', `type="password" required autocomplete="${reg ? 'new' : 'current'}-password"`)}`,
    foot: `<button class="btn primary">${reg ? 'Create account' : 'Sign in'}</button>`,
    async submit(form) {
      const v = Object.fromEntries(new FormData(form));
      const data = await api(`/api/auth/${mode}`, 'POST', v);
      closeDrawer();
      await init();
      toast(`Signed in as ${data.user.name}`);
    },
  });
}

// ---------- Export ----------
const PROJECT_COLUMNS = {
  'Project Name': (p) => p.projectName || p.rawTitle, Month: monthOf, Platform: (p) => p.platform, Profile: (p) => p.profile,
  'Order ID': (p) => p.orderId, Client: (p) => p.client, Amount: (p) => p.amount, Deadline: (p) => p.deadline || p.deadlineRaw,
  'Assign To': (p) => p.assignTo, 'Assigned By': (p) => p.assignedBy, Status: (p) => p.status,
  Payment: (p) => (p.paymentStatus ? paymentLabel(p.paymentStatus) : ''), 'Paid Amount': (p) => p.paidAmount || '', 'Fee %': feeOf, 'After Fees': (p) => Number(netOf(p).toFixed(2)),
  Rating: (p) => ratingOf(p) || '', 'Store Name': (p) => p.storeName, Links: (p) => (p.links || []).map((l) => l.url).join(' | '),
};
const toRows = (columns, list) => [Object.keys(columns), ...list.map((x) => Object.values(columns).map((f) => String(f(x) ?? '')))];

function downloadCsv(rows, name) {
  const csv = rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${name}-${todayISO()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Events ----------
const ACTIONS = {
  close: closeDrawer,
  account: () => openAccount(),
  import: openImport,
  settings: openSettings,
  sync: syncAll,
  past: () => openPast(),
  'new-project': () => editProject(null),
  'new-client': () => editClient(null),
  theme: () => { applyTheme(state.settings.theme === 'dark' ? 'light' : 'dark'); render(); saveSettings(); },
  'clear-filters': () => { state.filters = { search: '', status: 'All', period: 'all', from: '', to: '' }; render(); },
  'copy-tsv': () => {
    const list = filteredProjects();
    copyText(toRows(PROJECT_COLUMNS, list).map((r) => r.map((v) => v.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n'), `Copied ${plural(list.length, 'row')}`);
  },
  csv: () => downloadCsv(toRows(PROJECT_COLUMNS, filteredProjects()), 'texan-projects'),
  'clients-csv': () => {
    const columns = { Client: (c) => c.name };
    for (const t of CONTACT_TYPES) columns[t] = (c) => c.contacts.filter((x) => x.type === t).map((x) => x.value).join(' | ');
    Object.assign(columns, { Projects: (c) => c.projects.length, Total: (c) => sum(c.projects), 'Last Worked': (c) => c.last.slice(0, 7), Notes: (c) => c.record?.notes });
    downloadCsv(toRows(columns, allClients()), 'texan-clients');
  },
  'add-contact': () => {
    $('contactRows').insertAdjacentHTML('beforeend', contactRow({ type: 'Email', value: '' }));
    $('contactRows').lastElementChild.querySelector('input').focus();
  },
  'remove-contact': (el) => { el.closest('.contact-edit').remove(); drawerDirty = true; },
  'all-follow': () => { state.allFollowUps = true; render(); },
  'add-fee': () => {
    $('feeRows').insertAdjacentHTML('beforeend', feeRow({ name: '', percent: '' }));
    $('feeRows').lastElementChild.querySelector('input').focus();
  },
  'remove-fee': (el) => { el.closest('.fee-edit').remove(); drawerDirty = true; },
  logout: async () => {
    try { await api('/api/auth/logout', 'POST'); } catch (err) { return toast(err.message, 'error'); }
    closeDrawer();
    await init();
    toast('Signed out');
  },
};

const DATA_CLICKS = {
  act: (v, el) => ACTIONS[v](el),
  copy: (v, el) => copyText(v, el.dataset.label || 'Copied', el),
  view: (v) => { state.view = v; history.replaceState(null, '', `#${v}`); render(); scrollTo(0, 0); },
  filter: (v) => { state.filters = { search: '', status: v, period: 'all', from: '', to: '' }; render(); $('fStatus').focus(); },
  contacted: markContacted,
  project: openProject,
  projectEdit: (v) => editProject(v),
  projectDelete: deleteProject,
  client: openClient,
  clientEdit: editClient,
  clientDelete: deleteClient,
  past: openPast,
  auth: openAccount,
  month: (v) => { state.month = v; render(); document.querySelector(`[data-month="${v}"]`).focus({ preventScroll: true }); },
  year: (v) => { state.month = `${Number(state.month.slice(0, 4)) + Number(v)}${state.month.slice(4)}`; render(); },
};

document.addEventListener('click', (e) => {
  const menu = document.querySelector('.menu[open]');
  if (menu && !e.target.closest('.menu summary')) menu.open = false;
  const el = e.target.closest('button');
  if (!el) return;
  for (const [k, run] of Object.entries(DATA_CLICKS)) {
    if (k in el.dataset) return run(el.dataset[k], el);
  }
});

$('main').addEventListener('input', (e) => {
  if (e.target.id === 'search') { state.filters.search = e.target.value; renderProjectRows(); }
  if (e.target.id === 'clientSearch') { state.clientSearch = e.target.value; renderClientRows(); }
});

$('main').addEventListener('change', async (e) => {
  const el = e.target;
  const filter = { fStatus: 'status', fPeriod: 'period', fFrom: 'from', fTo: 'to' }[el.id];
  if (filter) {
    state.filters[filter] = el.value;
    render();
    $(el.id)?.focus();
    return;
  }
  const id = el.dataset.status || el.dataset.rating || el.dataset.payment;
  const p = id && state.projects.find((x) => x.id === id);
  if (!p) return;
  if (el.dataset.payment && el.value === 'Partial') {
    // The amount received is needed, so ask for it; nothing changes until Save.
    render();
    editProject(id, 'Partial');
    $('drawer').querySelector('[name=paidAmount]').focus();
    return;
  }
  if (el.dataset.status) p.status = el.value;
  else if (el.dataset.payment) { p.paymentStatus = el.value; p.paidAmount = 0; }
  else { p.rating = Number(el.value); p.fiveStar = p.rating === 5; }
  p.updatedAt = new Date().toISOString();
  render();
  if (await saveRecord('projects', p)) toast(el.dataset.status ? `Marked ${p.status}` : el.dataset.payment ? `Payment: ${paymentLabel(p.paymentStatus)}` : 'Rating saved');
});

$('drawer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!onSubmit) return;
  const buttons = [...e.target.querySelectorAll('.d-foot button')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await onSubmit(e.target, e.submitter?.value === 'again');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
});
$('drawer').addEventListener('input', () => { drawerDirty = true; });
$('drawer').addEventListener('paste', (e) => {
  if (e.target.id === 'pasteContacts') setTimeout(sortPastedContacts);
});
$('drawer').addEventListener('change', (e) => {
  if (e.target.id === 'pasteContacts') sortPastedContacts();
  const paid = e.target.form?.elements.paidAmount;
  if (e.target.name === 'paymentStatus' && paid) paid.closest('.field').classList.toggle('gone', e.target.value !== 'Partial');
});
// Esc or a click outside should not throw away typed text.
const keepDraft = () => drawerDirty && (toast('You have unsaved changes. Save or cancel first.'), true);
$('drawer').addEventListener('cancel', (e) => { if (keepDraft()) e.preventDefault(); });
$('drawer').addEventListener('mousedown', (e) => {
  if (e.target === $('drawer') && e.clientX < $('drawer').getBoundingClientRect().left && !keepDraft()) closeDrawer();
});

// While offline, check for the database and reload once it is back, unless a form is open.
setInterval(async () => {
  if (!state.loaded || state.dbConnected || $('drawer').open) return;
  const health = await api('/api/health').catch(() => null);
  if (health?.dbConnected) init();
}, 10000);

render();
init();
