'use strict';

// Turns pasted sheets, CSV and free text into projects, links and contacts.

const CONTACT_TYPES = ['Email', 'WhatsApp', 'Phone', 'Website', 'Facebook', 'Instagram', 'LinkedIn', 'X', 'TikTok', 'YouTube', 'Telegram', 'Fiverr', 'Upwork', 'Other'];

function newId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseAmount(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const num = parseFloat(String(raw || '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(num) ? num : 0;
}

function normalizeDateToISO(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // A bare "2025-11" would be read as UTC and could land in the previous month.
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// --- Contacts ---
const CONTACT_HOSTS = [
  [/(^|\.)(wa\.me|whatsapp\.com)$/, 'WhatsApp'], [/(^|\.)(facebook\.com|fb\.com|fb\.me|m\.me|messenger\.com)$/, 'Facebook'],
  [/(^|\.)instagram\.com$/, 'Instagram'], [/(^|\.)linkedin\.com$/, 'LinkedIn'], [/(^|\.)(x|twitter)\.com$/, 'X'],
  [/(^|\.)tiktok\.com$/, 'TikTok'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'], [/(^|\.)(t\.me|telegram\.me)$/, 'Telegram'],
  [/(^|\.)fiverr\.com$/, 'Fiverr'], [/(^|\.)upwork\.com$/, 'Upwork'],
];

function contactTypeFromLabel(label) {
  const l = label.toLowerCase().replace(/[^a-z]/g, '');
  if (l === 'wa' || l.includes('whatsapp')) return 'WhatsApp';
  if (l === 'fb') return 'Facebook';
  if (l === 'ig' || l === 'insta') return 'Instagram';
  if (l === 'twitter') return 'X';
  if (/^(phone|mobile|cell|telephone|call|tel$)/.test(l)) return 'Phone';
  if (/^(web|website|site|store|url)$/.test(l)) return 'Website';
  return CONTACT_TYPES.find((t) => t !== 'Other' && l === t.toLowerCase()) || '';
}

function parseContacts(text) {
  const out = [];
  const add = (type, value) => {
    if (!out.some((c) => c.value.toLowerCase() === value.toLowerCase())) out.push({ type, value });
  };
  let pendingLabel = '';
  for (const raw of String(text || '').split(/[\r\n\t]+/)) {
    let line = raw.trim();
    if (!line) continue;
    let m = line.match(/^([A-Za-z][A-Za-z -]{0,24}?)\s*(?:number|no\.?|link|id)?\s*[:=]\s*(?!\/\/)(.*)$/i);
    if (!m) {
      // "Instagram @name" without a colon.
      const spaced = line.match(/^([A-Za-z]+)\s+(\S+)$|^(whats\s?app|wa)\s+(.*\d.*)$/i);
      const type = spaced && contactTypeFromLabel(spaced[1] || spaced[3]);
      if (type && !/^(number|no|link|id)$/i.test(spaced[2] || '') && !['Phone', 'Website'].includes(type)) m = [line, spaced[1] || spaced[3], spaced[2] || spaced[4]];
    }
    const hint = (m && contactTypeFromLabel(m[1])) || pendingLabel;
    pendingLabel = '';
    if (m) line = m[2].trim();
    // A label alone on its line belongs to the next line.
    const alone = /[\d@]/.test(raw) ? '' : contactTypeFromLabel(raw.replace(/[:=]\s*$/, ''));
    if (alone && (!m || !line)) { pendingLabel = alone; continue; }

    const before = out.length;
    line = line.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (v) => { add('Email', v); return ' '; });
    line = line.replace(/https?:\/\/[^\s<>"',;]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"',;]*)?/gi, (v) => {
      const url = v.replace(/[.)\]]+$/, '');
      let host = '';
      try { host = new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname; } catch { return v; }
      const known = CONTACT_HOSTS.find(([re]) => re.test(host));
      add(known ? known[1] : 'Website', url);
      return ' ';
    });
    line = line.replace(/(?:\+|\b)\(?\d[\d\s().-]{5,}\d/g, (v) => {
      const digits = v.replace(/\D/g, '').length;
      if (digits < 7 || digits > 15) return v;
      add(hint === 'WhatsApp' || /whats\s?app/i.test(raw) ? 'WhatsApp' : hint === 'Telegram' ? 'Telegram' : 'Phone', v.trim());
      return ' ';
    });
    // "Instagram: @name" has no link to detect, so trust the label.
    if (out.length === before && hint && line.trim()) add(hint, line.trim());
  }
  return out;
}

// --- Link Extractor & Categorizer ---
function categorizeUrl(url, hint = '') {
  const u = url.toLowerCase();
  const h = hint.toLowerCase();
  if (u.includes('docs.google.com/spreadsheets')) return 'Sheet';
  if (u.includes('drive.google.com') || u.includes('docs.google.com/document') || u.includes('dropbox.com')) return 'Drive';
  if (u.includes('/admin') || u.includes('admin.shopify.com') || u.includes('wp-admin') || h.includes('admin')) return 'Admin';
  if (u.includes('myshopify.com') || u.includes('shopify.com') || u.includes('wixsite.com') || u.includes('webflow.io') || h.includes('store') || h.includes('live')) return 'Store';
  return 'Other';
}

function extractLinksFromText(text, existing = []) {
  const seen = new Set(existing.map((l) => l.url));
  const results = [...existing];
  const regex = /(?:https?:\/\/|www\.)[^\s<>"'`)\]]+/gi;
  for (const line of String(text || '').split(/\r?\n/)) {
    const matches = line.match(regex);
    if (!matches) continue;
    for (let rawUrl of matches) {
      rawUrl = rawUrl.replace(/[.,;!?]+$/, '');
      const url = rawUrl.startsWith('www.') ? `https://${rawUrl}` : rawUrl;
      if (seen.has(url)) continue;
      seen.add(url);
      results.push({ url, category: categorizeUrl(url, line), label: '' });
    }
  }
  return results;
}

// A sheet fetched as CSV gives ',Project Name,Shopify || ...'; keep only the title.
function stripTitleLabel(text) {
  return String(text || '').replace(/^[\s,"]*project\s*name\s*[",:\t]+\s*/i, '').replace(/^[\s,"]+/, '');
}

function parsePipeTitle(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line.includes('||')) {
      const parts = stripTitleLabel(line).split('||').map((p) => p.trim().replace(/^"|[",]+$/g, ''));
      if (parts.length >= 3) {
        const [platform = '', profile = '', orderId = '', client = '', amountRaw = ''] = parts;
        return { rawTitle: parts.join(' || '), platform, profile, orderId, client, amountRaw, amount: parseAmount(amountRaw) };
      }
    }
  }
  return null;
}

function parseDelimitedRows(text, delimiter) {
  const rows = [];
  let row = [], cell = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    if (ch === '"') {
      if (inQuotes && next === '"') { cell += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      row.push(cell.trim()); cell = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && next === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function mapStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('deliver') || s.includes('complete') || s.includes('done')) return 'Delivered';
  if (s.includes('progress') || s.includes('working') || s.includes('active')) return 'In Progress';
  if (s.includes('revis')) return 'Revision';
  if (s.includes('cancel')) return 'Cancelled';
  return 'Pending';
}

function mapPayment(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('part')) return 'Partial';
  if (/unpaid|not|due|pending|^no$/.test(s)) return 'Unpaid';
  if (/paid|yes|received|done|complete|clear/.test(s)) return 'Paid';
  return '';
}

function applyLabelField(project, labelRaw, valRaw) {
  const label = String(labelRaw || '').toLowerCase().trim();
  const val = String(valRaw || '').trim();
  if (!label || !val) return false;
  const contact = label.match(/\b(e-?mail|whats\s?app|phone|website|facebook|instagram|linkedin|telegram|tiktok)\b/);
  if (contact) { project.contacts = [...(project.contacts || []), ...parseContacts(`${contact[1]}: ${val}`)]; return true; }
  if (label.includes('paid amount') || label === 'amount paid') { project.paidAmount = parseAmount(val); return true; }
  if (label.includes('payment') || label === 'paid') { project.paymentStatus = mapPayment(val); return true; }
  // Fee and net are worked out from settings, so exported columns are not read back.
  if (label.startsWith('fee') || label === 'after fees') return true;
  if (['date', 'month', 'work date', 'delivery date', 'delivered on'].includes(label)) { project.workDate = normalizeDateToISO(val); return true; }
  if (label.includes('project name') || label === 'title' || label === 'project') {
    const pipe = parsePipeTitle(val);
    if (pipe) { Object.assign(project, pipe); project.projectName = project.projectName || pipe.rawTitle; }
    else project.projectName = val;
    return true;
  }
  if (label.includes('deadline') || label.includes('due')) { project.deadlineRaw = val; project.deadline = normalizeDateToISO(val); return true; }
  if (label.includes('work progress') || label === 'progress') { project.workProgress = val; project.status = mapStatus(val); return true; }
  if (label === 'status') { project.status = mapStatus(val); return true; }
  if (label.includes('assign to') || label === 'assignee') { project.assignTo = val; return true; }
  if (label.includes('assigned by')) { project.assignedBy = val; return true; }
  if (label.includes('instruction')) { project.instructions = project.instructions ? `${project.instructions}\n${val}` : val; return true; }
  if (label.includes('scope')) { project.scopeOfWork = project.scopeOfWork ? `${project.scopeOfWork}\n${val}` : val; return true; }
  if (label.includes('store name') || label === 'store') { project.storeName = val; return true; }
  if (label.includes('credential') || label.includes('cpanel') || label.includes('login') || label.includes('note')) { project.credentials = project.credentials ? `${project.credentials}\n${val}` : val; return true; }
  if (label.includes('amount') || label.includes('price')) { project.amountRaw = val; project.amount = parseAmount(val); return true; }
  if (/\bclient( name| username)?$/.test(label)) { project.client = val; return true; }
  // Not "Order Page Screenshot".
  if (/\border( id| no\.?| number)?$/.test(label)) { project.orderId = val; return true; }
  if (label.includes('platform')) { project.platform = val; return true; }
  if (label.includes('5-star') || label.includes('5 star') || label === 'rating' || label.includes('review')) {
    const numMatch = val.match(/[1-5]/);
    if (numMatch) {
      project.rating = Number(numMatch[0]);
      project.fiveStar = project.rating === 5;
    } else {
      const isFive = ['yes', 'true', '★'].some((k) => val.toLowerCase().includes(k));
      project.rating = isFive ? 5 : 0;
      project.fiveStar = isFive;
    }
    return true;
  }
  return false;
}

function createEmptyProject(source = 'manual') {
  return {
    id: newId('proj'), rawTitle: '', platform: '', profile: '', orderId: '', client: '',
    amount: 0, amountRaw: '', projectName: '', deadline: '', deadlineRaw: '', workDate: '',
    workProgress: '', status: 'Pending', paymentStatus: source === 'manual' ? 'Unpaid' : '', paidAmount: 0, feePercent: null, rating: 0, fiveStar: false, assignTo: '', assignedBy: '',
    instructions: '', scopeOfWork: '', storeName: '', credentials: '', links: [],
    source, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
}

function parseSheetInput(rawText, source = 'paste') {
  const text = String(rawText || '').trim();
  if (!text) return [];
  const rows = parseDelimitedRows(text, text.includes('\t') ? '\t' : ',');

  // A title line with || is a value, never a row of column names.
  if (rows.length >= 2 && rows[0].length >= 3 && !rows[0].some((h) => h.includes('||'))) {
    const headerLower = rows[0].map((h) => h.toLowerCase());
    const knownMatches = headerLower.filter((h) =>
      ['project', 'date', 'month', 'email', 'whatsapp', 'website', 'deadline', 'status', 'assign', 'client', 'order', 'amount', 'scope', 'store', 'progress'].some((k) => h.includes(k))
    ).length;
    if (knownMatches >= 2) {
      return rows.slice(1).map((row, idx) => {
        const proj = createEmptyProject(source);
        row.forEach((cell, i) => applyLabelField(proj, rows[0][i], cell));
        const joined = row.join(' ');
        const pipe = parsePipeTitle(joined);
        if (pipe && !proj.orderId) Object.assign(proj, pipe);
        proj.links = extractLinksFromText(joined);
        if (!proj.projectName) proj.projectName = proj.rawTitle || proj.storeName || proj.client || `Project #${idx + 1}`;
        return proj;
      });
    }
  }

  const proj = createEmptyProject(source);
  const topPipe = parsePipeTitle(text);
  if (topPipe) { Object.assign(proj, topPipe); proj.projectName = topPipe.rawTitle; }
  let currentLabel = '';
  // Label and value in neighbouring cells, tab or comma separated, with or without a blank first column.
  const filled = rows.map((r) => r.filter(Boolean)).filter((r) => r.length);
  const labelled = filled.filter((r) => r.length >= 2);
  const isSheet = text.includes('\t') || labelled.filter((r) => /^(project name|deadline|work progress|assign(ed)? (to|by)|store name|instruction|scope|credential)/i.test(r[0])).length >= 2;
  if (isSheet) {
    const longFields = [[/instruction/i, 'instructions'], [/scope/i, 'scopeOfWork'], [/credential|note/i, 'credentials']];
    for (const cells of filled) {
      const colon = cells.length === 1 && cells[0].match(/^([A-Za-z0-9 _/-]{2,36}):\s*(.+)$/);
      const [label, value] = colon ? [colon[1], colon[2]] : [cells[0], cells.slice(1).join(' ')];
      // In a project sheet "Date" rows belong to the revision log, not to the project.
      if (/^date$/i.test(label)) { currentLabel = ''; continue; }
      if (applyLabelField(proj, label, value)) { currentLabel = label; continue; }
      // A lone cell is the next line of the long text above it.
      const long = longFields.find(([re]) => re.test(currentLabel));
      if (long && cells.length === 1 && !cells[0].includes('||')) proj[long[1]] += `\n${cells[0]}`;
    }
  } else for (const line of text.split(/\r?\n/)) {
    const colon = line.match(/^([A-Za-z0-9 _/-]{2,36}):\s*(.+)$/);
    if (colon && applyLabelField(proj, colon[1], colon[2])) { currentLabel = colon[1]; continue; }
    if (currentLabel && line.trim() && !line.includes('||')) {
      const l = currentLabel.toLowerCase();
      if (l.includes('instruction')) proj.instructions += `\n${line.trim()}`;
      else if (l.includes('scope')) proj.scopeOfWork += `\n${line.trim()}`;
      else if (l.includes('credential') || l.includes('note')) proj.credentials += `\n${line.trim()}`;
    }
  }
  // The title line is the reliable source for who, what and how much.
  if (topPipe) Object.assign(proj, topPipe);
  proj.links = extractLinksFromText(text);
  if (!proj.projectName) proj.projectName = proj.rawTitle || proj.storeName || proj.orderId || 'Untitled Project';
  return [proj];
}
