import 'dotenv/config';
import express from 'express';
import ExcelJS from 'exceljs';
import bcrypt from 'bcryptjs';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const port = Number(process.env.PORT || 3001);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workbookPath = path.resolve(__dirname, '../data/contact-enquiries.xlsx');
const workbookLockPath = `${workbookPath}.lock`;
const adminSitePath = path.resolve(__dirname, '../admin');
let workbookQueue = Promise.resolve();
const loginAttempts = new Map();

async function withWorkbookFileLock(action) {
  let lockHandle;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      lockHandle = await open(workbookLockPath, 'wx');
      await lockHandle.writeFile(String(process.pid));
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const ownerPid = Number((await readFile(workbookLockPath, 'utf8')).trim());
        if (Number.isInteger(ownerPid) && ownerPid > 0) {
          try { process.kill(ownerPid, 0); }
          catch (ownerError) { if (ownerError.code === 'ESRCH') await unlink(workbookLockPath); }
        } else if (Date.now() - (await stat(workbookLockPath)).mtimeMs > 30000) {
          await unlink(workbookLockPath);
        }
      } catch (lockError) {
        if (lockError.code === 'ENOENT') continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  if (!lockHandle) throw new Error('The contact workbook is busy. Try again shortly.');
  try { return await action(); }
  finally {
    await lockHandle.close().catch(() => {});
    await unlink(workbookLockPath).catch(() => {});
  }
}

app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));

const validPhone = (phone) => {
  if (!phone) return true;
  if (!/^\+?[\d\s().-]+$/.test(phone)) return false;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 && /[1-9]/.test(digits);
};

async function withWorkbook(action, saveChanges = true) {
  const job = workbookQueue.then(async () => {
    await mkdir(path.dirname(workbookPath), { recursive: true });
    return withWorkbookFileLock(async () => {
      const workbook = new ExcelJS.Workbook();
      if (existsSync(workbookPath) && (await stat(workbookPath)).size > 0) await workbook.xlsx.readFile(workbookPath);
      let sheet = workbook.getWorksheet('Enquiries');
      if (!sheet) sheet = workbook.addWorksheet('Enquiries');
      let schemaChanged = false;
      if (sheet.rowCount === 0) {
        sheet.columns = [
          { header: 'Received at', key: 'receivedAt', width: 22 },
          { header: 'Full name', key: 'fullName', width: 26 },
          { header: 'Email', key: 'email', width: 32 },
          { header: 'Phone', key: 'phone', width: 22 },
          { header: 'Subject', key: 'subject', width: 32 },
          { header: 'Message', key: 'message', width: 70 },
          { header: 'Record ID', key: 'recordId', width: 38 },
        ];
        sheet.views = [{ state: 'frozen', ySplit: 1 }];
        schemaChanged = true;
      }
      const initialHeaders = sheet.getRow(1);
      if (initialHeaders.getCell(7).value === 'Email status' && initialHeaders.getCell(8).value === 'Resend ID') {
        sheet.spliceColumns(7, 2);
        schemaChanged = true;
      }
      const header = sheet.getRow(1);
      if (header.getCell(7).value !== 'Record ID') {
        if (header.getCell(7).value) throw new Error('The workbook has an unexpected seventh column.');
        header.getCell(7).value = 'Record ID';
        sheet.getColumn(7).width = 38;
        schemaChanged = true;
      }
      for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
        if (!sheet.getRow(rowNumber).getCell(7).value) {
          sheet.getRow(rowNumber).getCell(7).value = randomUUID();
          schemaChanged = true;
        }
      }
      if (schemaChanged) {
        header.height = 25;
        header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF285B51' } };
        header.alignment = { vertical: 'middle' };
        sheet.autoFilter = { from: 'A1', to: 'G1' };
      }
      const result = await action(sheet);
      if (saveChanges || schemaChanged) {
        const tempPath = `${workbookPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          await workbook.xlsx.writeFile(tempPath);
          await rename(tempPath, workbookPath);
        } finally { await unlink(tempPath).catch(() => {}); }
      }
      return result;
    });
  });
  workbookQueue = job.catch(() => {});
  return job;
}

function protectSpreadsheetText(value) {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

function initializeWorkbook() {
  if (existsSync(workbookPath)) {
    return stat(workbookPath).then((file) => withWorkbook(async () => null, file.size === 0));
  }
  return withWorkbook(async () => null);
}

function constantTimeTextEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function signAdminSession(username) {
  const payload = Buffer.from(JSON.stringify({ username, expiresAt: Date.now() + 8 * 60 * 60 * 1000 })).toString('base64url');
  const signature = createHmac('sha256', process.env.ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function isAdminConfigured() {
  return Boolean(
    process.env.ADMIN_USERNAME &&
    /^\$2[aby]\$\d{2}\$/.test(process.env.ADMIN_PASSWORD_HASH || '') &&
    (process.env.ADMIN_SESSION_SECRET || '').length >= 32,
  );
}

function getAdminSession(req) {
  const cookies = (req.headers.cookie || '').split(';').map((item) => item.trim());
  const raw = cookies.find((item) => item.startsWith('northline_admin='))?.slice('northline_admin='.length);
  if (!raw || !process.env.ADMIN_SESSION_SECRET) return null;
  try {
    const [payload, signature] = decodeURIComponent(raw).split('.');
    if (!payload || !signature) return null;
    const expected = createHmac('sha256', process.env.ADMIN_SESSION_SECRET).update(payload).digest('base64url');
    if (!constantTimeTextEqual(signature, expected)) return null;
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (session.username !== process.env.ADMIN_USERNAME || session.expiresAt < Date.now()) return null;
    return session;
  } catch { return null; }
}

function requireAdmin(req, res, next) {
  if (!isAdminConfigured()) return res.status(503).json({ message: 'Admin access is not configured.' });
  if (!getAdminSession(req)) return res.status(401).json({ message: 'Please sign in to continue.' });
  next();
}

function workbookCellValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') return value.text || '';
  return value ?? '';
}

async function getRecentEnquiries() {
  return withWorkbook(async (sheet) => {
    const total = Math.max(0, sheet.rowCount - 1);
    const rows = [];
    for (let rowNumber = sheet.rowCount; rowNumber >= 2 && rows.length < 500; rowNumber -= 1) {
      const row = sheet.getRow(rowNumber);
      rows.push({
        id: workbookCellValue(row.getCell(7).value),
        receivedAt: workbookCellValue(row.getCell(1).value),
        fullName: workbookCellValue(row.getCell(2).value),
        email: workbookCellValue(row.getCell(3).value),
        phone: workbookCellValue(row.getCell(4).value),
        subject: workbookCellValue(row.getCell(5).value),
        message: workbookCellValue(row.getCell(6).value),
      });
    }
    return { total, rows };
  }, false);
}

app.post('/api/contact', async (req, res) => {
  const body = req.body || {};
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const errors = {};
  if (fullName.length < 2 || fullName.length > 120) errors.fullName = 'Enter a name between 2 and 120 characters.';
  if (!/^[^\s@]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(email) || email.length > 254) errors.email = 'Enter a valid email address.';
  if (phone.length > 40 || !validPhone(phone)) errors.phone = 'Enter a valid phone number with 7 to 15 digits.';
  if (subject.length < 2 || subject.length > 160) errors.subject = 'Enter a subject between 2 and 160 characters.';
  if (message.length < 10 || message.length > 2000) errors.message = 'Enter a message between 10 and 2000 characters.';
  if (Object.keys(errors).length) return res.status(400).json({ message: 'Please correct the highlighted fields.', errors });

  const recordId = randomUUID();
  try {
    await withWorkbook(async (sheet) => {
      const row = sheet.addRow([
        new Date(),
        protectSpreadsheetText(fullName),
        protectSpreadsheetText(email),
        protectSpreadsheetText(phone),
        protectSpreadsheetText(subject),
        protectSpreadsheetText(message),
        recordId,
      ]);
      row.alignment = { vertical: 'top', wrapText: true };
      row.getCell(1).numFmt = 'dd-mmm-yyyy hh:mm';
      row.height = 36;
    });
  } catch (error) {
    console.error('Contact workbook write failed:', error.message);
    return res.status(503).json({ message: 'We couldn’t save your message right now. Please try again shortly.' });
  }

  return res.status(201).json({ ok: true, message: 'Thanks for reaching out. Your enquiry has been saved.' });
});

app.post('/api/admin/login', async (req, res) => {
  if (!isAdminConfigured()) {
    return res.status(503).json({ message: 'Admin access is not configured. Add the admin settings to .env and restart the server.' });
  }
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const attempts = loginAttempts.get(ip);
  if (attempts && now - attempts.startedAt < 15 * 60 * 1000 && attempts.count >= 5) {
    return res.status(429).json({ message: 'Too many sign-in attempts. Please wait 15 minutes and try again.' });
  }

  const username = typeof req.body?.username === 'string' ? req.body.username : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const usernameMatches = constantTimeTextEqual(username, process.env.ADMIN_USERNAME);
  let passwordMatches = false;
  try { passwordMatches = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH); } catch {}
  if (!usernameMatches || !passwordMatches) {
    const current = attempts && now - attempts.startedAt < 15 * 60 * 1000 ? attempts : { startedAt: now, count: 0 };
    current.count += 1;
    loginAttempts.set(ip, current);
    return res.status(401).json({ message: 'Username or password is incorrect.' });
  }

  loginAttempts.delete(ip);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `northline_admin=${encodeURIComponent(signAdminSession(username))}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=28800${secure}`);
  return res.json({ ok: true });
});

app.get('/api/admin/session', requireAdmin, (_req, res) => res.json({ ok: true }));

app.post('/api/admin/logout', requireAdmin, (_req, res) => {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `northline_admin=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secure}`);
  res.json({ ok: true });
});

app.get('/api/admin/enquiries', requireAdmin, async (_req, res) => {
  try { return res.json(await getRecentEnquiries()); }
  catch (error) {
    console.error('Admin enquiry read failed:', error.message);
    return res.status(503).json({ message: 'The enquiry workbook could not be read. Close it in Excel and try again.' });
  }
});

app.delete('/api/admin/enquiries/:id', requireAdmin, async (req, res) => {
  const recordId = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(recordId)) return res.status(400).json({ message: 'Invalid enquiry id.' });
  try {
    const removed = await withWorkbook(async (sheet) => {
      for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
        if (sheet.getRow(rowNumber).getCell(7).value === recordId) {
          sheet.spliceRows(rowNumber, 1);
          return true;
        }
      }
      return false;
    });
    if (!removed) return res.status(404).json({ message: 'That enquiry is no longer in the workbook.' });
    return res.json({ ok: true, message: 'Enquiry removed from the workbook.' });
  } catch (error) {
    console.error('Admin enquiry delete failed:', error.message);
    return res.status(503).json({ message: 'The workbook could not be updated. Close it in Excel and try again.' });
  }
});

app.get('/api/admin/download', requireAdmin, (_req, res) => {
  if (!existsSync(workbookPath)) return res.status(404).json({ message: 'The enquiry workbook is not available yet.' });
  return res.download(workbookPath, 'contact-enquiries.xlsx');
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

const distPath = path.resolve(__dirname, '../dist');
const staticSitePath = path.resolve(__dirname, '../html-css-js');
app.use('/admin', express.static(adminSitePath));
app.use('/html-css-js', express.static(staticSitePath));
app.use(express.static(distPath));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  if (req.path.startsWith('/html-css-js/')) return res.sendFile(path.join(staticSitePath, 'index.html'));
  return res.sendFile(path.join(distPath, 'index.html'), (error) => { if (error) next(); });
});

app.listen(port, () => {
  console.log(`Northline server listening on http://localhost:${port}`);
  initializeWorkbook().catch((error) => console.error('Contact workbook could not be initialized:', error.message));
});
