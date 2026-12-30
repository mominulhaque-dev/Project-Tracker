require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MONGODB_URI = process.env.MONGODB_URI || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update(MONGODB_URI || 'texan-agency-dev-secret').digest('hex');
const COOKIE_NAME = 'texan_session';

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// --- Password & Session Helpers (Node built-in crypto) ---
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, key] = String(storedHash || '').split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

function setSessionCookie(res, user) {
  const token = signToken({
    id: String(user._id),
    username: user.username,
    name: user.name,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 days
  });
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function attachUser(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const authHeader = req.headers.authorization;
  const bearer = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const token = cookies[COOKIE_NAME] || bearer;
  req.user = verifyToken(token);
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ ok: false, error: 'Authentication required. Please sign in.' });
  }
  next();
}

app.use(attachUser);

// --- Mongoose Models ---
const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true },
  },
  { timestamps: true }
);

const linkSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ['Sheet', 'Store', 'Admin', 'Drive', 'Other'],
      default: 'Other',
    },
    label: { type: String, default: '' },
  },
  { _id: false }
);

const projectSchema = new mongoose.Schema(
  {
    ownerId: { type: String, required: true, index: true },
    id: { type: String, required: true, index: true },
    rawTitle: { type: String, default: '' },
    platform: { type: String, default: '' },
    profile: { type: String, default: '' },
    orderId: { type: String, default: '' },
    client: { type: String, default: '' },
    amount: { type: Number, default: 0 },
    amountRaw: { type: String, default: '' },
    projectName: { type: String, default: '' },
    deadline: { type: String, default: '' },
    deadlineRaw: { type: String, default: '' },
    // Date the work was done (YYYY-MM-DD). Decides which month it is counted in.
    workDate: { type: String, default: '' },
    workProgress: { type: String, default: '' },
    status: {
      type: String,
      enum: ['Pending', 'In Progress', 'Delivered', 'Revision', 'Cancelled'],
      default: 'Pending',
    },
    // Empty means nobody has said yet, which is not the same as unpaid.
    paymentStatus: { type: String, enum: ['', 'Unpaid', 'Partial', 'Paid'], default: '' },
    paidAmount: { type: Number, default: 0 },
    // Overrides the fee from settings when set.
    feePercent: { type: Number, min: 0, max: 100, default: null },
    rating: { type: Number, min: 0, max: 5, default: 0 },
    fiveStar: { type: Boolean, default: false },
    assignTo: { type: String, default: '' },
    assignedBy: { type: String, default: '' },
    instructions: { type: String, default: '' },
    scopeOfWork: { type: String, default: '' },
    storeName: { type: String, default: '' },
    credentials: { type: String, default: '' },
    revisionLog: {
      type: [
        new mongoose.Schema(
          {
            note: { type: String, required: true },
            status: { type: String, default: '' },
            at: { type: String, default: () => new Date().toISOString() },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    links: { type: [linkSchema], default: [] },
    source: {
      type: String,
      enum: ['sheet', 'paste', 'manual'],
      default: 'manual',
    },
  },
  { timestamps: true }
);

projectSchema.index({ ownerId: 1, id: 1 }, { unique: true });

const CONTACT_TYPES = [
  'Email', 'WhatsApp', 'Phone', 'Website', 'Facebook', 'Instagram', 'LinkedIn',
  'X', 'TikTok', 'YouTube', 'Telegram', 'Fiverr', 'Upwork', 'Other',
];

// Projects point to a client by name, so a client can exist with or without projects.
const clientSchema = new mongoose.Schema(
  {
    ownerId: { type: String, required: true },
    id: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    notes: { type: String, default: '' },
    lastContacted: { type: String, default: '' },
    noFollowUp: { type: Boolean, default: false },
    contacts: {
      type: [
        new mongoose.Schema(
          {
            type: { type: String, enum: CONTACT_TYPES, default: 'Other' },
            value: { type: String, required: true, trim: true },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  { timestamps: true }
);

clientSchema.index({ ownerId: 1, id: 1 }, { unique: true });

const settingSchema = new mongoose.Schema(
  {
    ownerId: { type: String, required: true, unique: true, index: true },
    // Databases from the first version have a unique index on `key`; without a value only one user could save.
    key: { type: String },
    deliveryOffset: { type: Number, default: 0 },
    fiveStarOffset: { type: Number, default: 0 },
    cancelledOffset: { type: Number, default: 0 },
    monthlyTarget: { type: Number, default: 0 },
    platformFeePercent: { type: Number, default: 20 },
    commissionPercent: { type: Number, default: 0 },
    feeRules: {
      type: [new mongoose.Schema({ name: String, percent: Number }, { _id: false })],
      default: undefined,
    },
    followUpDays: { type: Number, default: 60 },
    followUpMessage: { type: String },
    savedSheetUrl: { type: String, default: '' },
    theme: { type: String, enum: ['dark', 'light'], default: 'dark' },
  },
  { timestamps: true }
);

const User = mongoose.model('User', userSchema);
const Project = mongoose.model('Project', projectSchema);
const Client = mongoose.model('Client', clientSchema);
const Setting = mongoose.model('Setting', settingSchema);

// --- Database Connection ---
let lastDbError = null;
const DB_STATES = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };

function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

async function connectDatabase() {
  if (!MONGODB_URI) {
    lastDbError = 'MONGODB_URI is not set in .env';
    console.warn(`[DB] ${lastDbError}. Running in local-fallback mode.`);
    return;
  }
  try {
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    lastDbError = null;
    console.log('[DB] Connected to MongoDB via Mongoose');
  } catch (err) {
    lastDbError = err.message;
    console.warn(`[DB] MongoDB connection failed: ${err.message}`);
    // Mongoose only reconnects after a first success, so keep trying until then.
    setTimeout(connectDatabase, 15000);
  }
}

mongoose.connection.on('disconnected', () => console.warn('[DB] MongoDB disconnected'));
mongoose.connection.on('error', (err) => {
  lastDbError = err.message;
  console.error('[DB] MongoDB error:', err.message);
});

// --- Helpers ---
function toPercent(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : fallback;
}

function sanitizeProjectPayload(body = {}, ownerId) {
  const allowedStatuses = ['Pending', 'In Progress', 'Delivered', 'Revision', 'Cancelled'];
  const allowedCategories = ['Sheet', 'Store', 'Admin', 'Drive', 'Other'];
  const allowedSources = ['sheet', 'paste', 'manual'];

  const id = String(body.id || `proj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`).trim();
  const status = allowedStatuses.includes(body.status) ? body.status : 'Pending';
  const source = allowedSources.includes(body.source) ? body.source : 'manual';
  const amountNum = Number(body.amount);
  let rating = Number(body.rating);
  if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
    rating = body.fiveStar ? 5 : 0;
  }
  const fiveStar = rating === 5;

  const links = Array.isArray(body.links)
    ? body.links
        .filter((l) => l && typeof l.url === 'string' && l.url.trim())
        .map((l) => ({
          url: l.url.trim(),
          category: allowedCategories.includes(l.category) ? l.category : 'Other',
          label: String(l.label || '').trim(),
        }))
    : [];

  const revisionLog = Array.isArray(body.revisionLog)
    ? body.revisionLog
        .filter((r) => r && typeof r.note === 'string' && r.note.trim())
        .map((r) => ({
          note: r.note.trim(),
          status: String(r.status || ''),
          at: String(r.at || new Date().toISOString()),
        }))
    : [];

  return {
    ownerId,
    id,
    rawTitle: String(body.rawTitle || ''),
    platform: String(body.platform || ''),
    profile: String(body.profile || ''),
    orderId: String(body.orderId || ''),
    client: String(body.client || ''),
    amount: Number.isFinite(amountNum) ? amountNum : 0,
    amountRaw: String(body.amountRaw || ''),
    projectName: String(body.projectName || ''),
    deadline: String(body.deadline || ''),
    deadlineRaw: String(body.deadlineRaw || ''),
    workDate: /^\d{4}-\d{2}-\d{2}$/.test(body.workDate) ? String(body.workDate) : '',
    workProgress: String(body.workProgress || ''),
    status,
    paymentStatus: ['Unpaid', 'Partial', 'Paid'].includes(body.paymentStatus) ? body.paymentStatus : '',
    paidAmount: Math.max(0, Number(body.paidAmount) || 0),
    feePercent: toPercent(body.feePercent, null),
    rating,
    fiveStar,
    assignTo: String(body.assignTo || ''),
    assignedBy: String(body.assignedBy || ''),
    instructions: String(body.instructions || ''),
    scopeOfWork: String(body.scopeOfWork || ''),
    storeName: String(body.storeName || ''),
    credentials: String(body.credentials || ''),
    revisionLog,
    links,
    source,
  };
}

function sanitizeClientPayload(body = {}, ownerId) {
  const contacts = Array.isArray(body.contacts)
    ? body.contacts
        .filter((c) => c && typeof c.value === 'string' && c.value.trim())
        .map((c) => ({
          type: CONTACT_TYPES.includes(c.type) ? c.type : 'Other',
          value: c.value.trim(),
        }))
    : [];

  return {
    ownerId,
    id: String(body.id || `client_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`).trim(),
    name: String(body.name || '').trim(),
    notes: String(body.notes || ''),
    lastContacted: /^\d{4}-\d{2}-\d{2}$/.test(body.lastContacted) ? String(body.lastContacted) : '',
    noFollowUp: Boolean(body.noFollowUp),
    contacts,
  };
}

// --- Auth Routes ---
app.get('/api/auth/me', (req, res) => {
  res.json({
    ok: true,
    user: req.user ? { id: req.user.id, username: req.user.username, name: req.user.name } : null,
    dbConnected: isDbConnected(),
  });
});

app.post('/api/auth/register', async (req, res) => {
  if (!isDbConnected()) {
    return res.status(503).json({ ok: false, error: 'MongoDB is not connected. Configure MONGODB_URI in .env to use cloud accounts.' });
  }
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const name = String(req.body.name || username).trim();
    const password = String(req.body.password || '');

    if (!username || username.length < 3) {
      return res.status(400).json({ ok: false, error: 'Username or email must be at least 3 characters.' });
    }
    if (password.length < 4) {
      return res.status(400).json({ ok: false, error: 'Password must be at least 4 characters.' });
    }

    const existing = await User.findOne({ username }).lean();
    if (existing) {
      return res.status(409).json({ ok: false, error: 'An account with this username/email already exists.' });
    }

    const user = await User.create({
      username,
      name,
      passwordHash: hashPassword(password),
    });

    setSessionCookie(res, user);
    res.json({ ok: true, user: { id: String(user._id), username: user.username, name: user.name } });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  if (!isDbConnected()) {
    return res.status(503).json({ ok: false, error: 'MongoDB is not connected.' });
  }
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    const user = await User.findOne({ username });
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ ok: false, error: 'Invalid username/email or password.' });
    }

    setSessionCookie(res, user);
    res.json({ ok: true, user: { id: String(user._id), username: user.username, name: user.name } });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// --- Health & Data Routes (Scoped to logged-in user) ---
app.get('/api/health', (req, res) => {
  const state = mongoose.connection.readyState;
  res.json({
    ok: true,
    dbConnected: state === 1,
    dbState: state,
    dbStateText: DB_STATES[state] || 'unknown',
    dbError: state === 1 ? null : lastDbError,
    authenticated: Boolean(req.user),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/init', async (req, res) => {
  const defaultSettings = {
    deliveryOffset: 0,
    fiveStarOffset: 0,
    cancelledOffset: 0,
    monthlyTarget: 0,
    theme: 'dark',
  };

  if (!isDbConnected()) {
    return res.json({
      ok: true,
      dbConnected: false,
      user: req.user ? { id: req.user.id, username: req.user.username, name: req.user.name } : null,
      projects: [],
      clients: [],
      settings: defaultSettings,
      dbError: lastDbError,
    });
  }

  if (!req.user) {
    return res.json({
      ok: true,
      dbConnected: true,
      user: null,
      projects: [],
      clients: [],
      settings: defaultSettings,
    });
  }

  try {
    const [projects, clients, settingDoc] = await Promise.all([
      Project.find({ ownerId: req.user.id }).sort({ updatedAt: -1 }).lean(),
      Client.find({ ownerId: req.user.id }).lean(),
      Setting.findOne({ ownerId: req.user.id }).lean(),
    ]);

    res.json({
      ok: true,
      dbConnected: true,
      user: { id: req.user.id, username: req.user.username, name: req.user.name },
      projects,
      clients,
      settings: settingDoc || defaultSettings,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/projects', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    const payload = sanitizeProjectPayload(req.body, req.user.id);
    const project = await Project.findOneAndUpdate(
      { ownerId: req.user.id, id: payload.id },
      { $set: payload },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ ok: true, project });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.put('/api/projects/:id', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    const payload = sanitizeProjectPayload({ ...req.body, id: req.params.id }, req.user.id);
    const project = await Project.findOneAndUpdate(
      { ownerId: req.user.id, id: req.params.id },
      { $set: payload },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ ok: true, project });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/projects/bulk', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    const incoming = Array.isArray(req.body.projects) ? req.body.projects : [];
    const mode = req.body.mode === 'replace' ? 'replace' : 'merge';

    if (mode === 'replace') {
      await Project.deleteMany({ ownerId: req.user.id });
    }

    if (incoming.length > 0) {
      const ops = incoming.map((item) => {
        const sanitized = sanitizeProjectPayload(item, req.user.id);
        return {
          updateOne: {
            filter: { ownerId: req.user.id, id: sanitized.id },
            update: { $set: sanitized },
            upsert: true,
          },
        };
      });
      await Project.bulkWrite(ops, { ordered: false });
    }

    const projects = await Project.find({ ownerId: req.user.id }).sort({ updatedAt: -1 }).lean();
    res.json({ ok: true, count: projects.length, projects });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/projects/:id', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    const deleted = await Project.findOneAndDelete({ ownerId: req.user.id, id: req.params.id }).lean();
    if (!deleted) return res.status(404).json({ ok: false, error: 'Project not found' });
    res.json({ ok: true, deletedId: req.params.id });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/clients', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    const payload = sanitizeClientPayload(req.body, req.user.id);
    if (!payload.name) return res.status(400).json({ ok: false, error: 'Client name is required' });
    const client = await Client.findOneAndUpdate(
      { ownerId: req.user.id, id: payload.id },
      { $set: payload },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ ok: true, client });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/clients/:id', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    await Client.deleteOne({ ownerId: req.user.id, id: req.params.id });
    res.json({ ok: true, deletedId: req.params.id });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/settings', requireAuth, async (req, res) => {
  if (!isDbConnected()) return res.status(503).json({ ok: false, error: 'MongoDB is not connected' });
  try {
    const update = {
      ownerId: req.user.id,
      key: req.user.id,
      deliveryOffset: Number(req.body.deliveryOffset) || 0,
      fiveStarOffset: Number(req.body.fiveStarOffset) || 0,
      cancelledOffset: Number(req.body.cancelledOffset) || 0,
      monthlyTarget: Number(req.body.monthlyTarget) || 0,
      platformFeePercent: toPercent(req.body.platformFeePercent, 20),
      commissionPercent: Number.isFinite(Number(req.body.commissionPercent)) ? Number(req.body.commissionPercent) : 0,
      savedSheetUrl: String(req.body.savedSheetUrl || '').trim(),
      theme: req.body.theme === 'light' ? 'light' : 'dark',
    };

    if (Array.isArray(req.body.feeRules)) {
      update.feeRules = req.body.feeRules
        .filter((r) => r && String(r.name || '').trim())
        .map((r) => ({ name: String(r.name).trim(), percent: toPercent(r.percent, 0) }));
    }
    if (Number(req.body.followUpDays) >= 1) update.followUpDays = Math.round(Number(req.body.followUpDays));
    if (typeof req.body.followUpMessage === 'string') update.followUpMessage = req.body.followUpMessage.trim();

    const settings = await Setting.findOneAndUpdate(
      { ownerId: req.user.id },
      { $set: update },
      { upsert: true, new: true, runValidators: true }
    ).lean();

    res.json({ ok: true, settings });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

const FOLDER_SHEET_LIMIT = 50;

async function googleGet(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'TexanAgencyProjectTracker/1.0' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
  });
  return { response, text: await response.text() };
}

// Returns the sheet as CSV, or null when Google will not hand it over. No gid means the first tab.
async function fetchSheetCsv(sheetId, gid) {
  const tab = gid ? `&gid=${gid}` : '';
  for (const endpoint of [
    `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv${tab}`,
    `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv${tab}`,
  ]) {
    const { response, text } = await googleGet(endpoint);
    const contentType = response.headers.get('content-type') || '';
    if (response.ok && !contentType.includes('text/html') && !/^\s*<(!doctype|html)/i.test(text)) return text;
  }
  return null;
}

app.post('/api/fetch-sheet', async (req, res) => {
  const fail = (status, error) => res.status(status).json({ ok: false, error });
  try {
    const url = String(req.body.url || '').trim();

    const sheet = url.match(/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)/);
    if (sheet) {
      const csv = await fetchSheetCsv(sheet[1], (url.match(/[?#&]gid=(\d+)/) || [])[1]);
      if (csv === null) return fail(403, 'Google did not allow access to this sheet. Set sharing to "Anyone with the link", or paste the cells instead.');
      return res.json({ ok: true, sheets: [{ url, csv }], failed: 0 });
    }

    const folder = url.match(/^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/);
    if (!folder) return fail(400, 'This is not a Google Sheet link. Open the sheet and copy the address that starts with docs.google.com/spreadsheets');

    const { response, text } = await googleGet(`https://drive.google.com/embeddedfolderview?id=${folder[1]}`);
    if (!response.ok) return fail(403, 'Google did not allow access to this folder. Set sharing to "Anyone with the link".');
    const ids = [...new Set([...text.matchAll(/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)/g)].map((m) => m[1]))];
    if (!ids.length) return fail(400, 'There is no Google Sheet in this Drive folder. Open the project sheet itself and copy its link.');
    if (ids.length > FOLDER_SHEET_LIMIT) return fail(400, `This folder has ${ids.length} sheets. The limit is ${FOLDER_SHEET_LIMIT} at a time.`);

    const sheets = [];
    for (let i = 0; i < ids.length; i += 5) {
      const batch = await Promise.all(ids.slice(i, i + 5).map(async (id) => ({
        url: `https://docs.google.com/spreadsheets/d/${id}/edit`,
        csv: await fetchSheetCsv(id).catch(() => null),
      })));
      sheets.push(...batch.filter((x) => x.csv !== null));
    }
    if (!sheets.length) return fail(403, 'Google did not allow access to the sheets in this folder. Set sharing to "Anyone with the link".');
    res.json({ ok: true, folder: true, sheets, failed: ids.length - sheets.length });
  } catch (err) {
    fail(502, err.name === 'TimeoutError' ? 'Google took too long to answer. Try again.' : `Could not reach Google: ${err.message}`);
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

connectDatabase().finally(() => {
  app.listen(PORT, () => {
    console.log(`[Server] Texan Agency Project Tracker running at http://localhost:${PORT}`);
  });
});
