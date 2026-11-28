// SQLite persistence using Node's built-in `node:sqlite` (DatabaseSync).
// Stores users, sessions, caregiver-patient links, patient profiles/settings,
// medicines, dose logs, reports, and approved AI schedules/warnings.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('senior', 'caregiver')),
  password_hash TEXT NOT NULL,
  link_code TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS caregiver_links (
  caregiver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  relation TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (caregiver_id, patient_id)
);

CREATE TABLE IF NOT EXISTS patient_states (
  patient_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile_json TEXT,
  settings_json TEXT,
  snoozed_json TEXT,
  meals_logged_json TEXT,
  suggestions_json TEXT,
  approved_schedules_json TEXT,
  agent_warnings_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS medicines (
  id TEXT NOT NULL,
  patient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (patient_id, id)
);

CREATE TABLE IF NOT EXISTS dose_logs (
  patient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dose_key TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  at TEXT NOT NULL,
  via TEXT,
  PRIMARY KEY (patient_id, dose_key, date)
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT,
  date TEXT,
  at TEXT NOT NULL,
  text TEXT NOT NULL,
  entry_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_links_patient ON caregiver_links(patient_id);
CREATE INDEX IF NOT EXISTS idx_logs_patient_date ON dose_logs(patient_id, date);
CREATE INDEX IF NOT EXISTS idx_reports_patient ON reports(patient_id);
`;

const plain = (row) => (row ? { ...row } : null);
const safeParse = (txt, fallback) => { try { return txt ? JSON.parse(txt) : fallback; } catch { return fallback; } };

export function openDb(dbPath = ':memory:') {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const raw = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(SCHEMA);

  const stmts = {
    insertUser: raw.prepare('INSERT INTO users (id, phone, name, role, password_hash, link_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    userByPhone: raw.prepare('SELECT * FROM users WHERE phone = ?'),
    userById: raw.prepare('SELECT * FROM users WHERE id = ?'),
    userByLinkCode: raw.prepare('SELECT * FROM users WHERE link_code = ?'),
    setLinkCode: raw.prepare('UPDATE users SET link_code = ?, updated_at = ? WHERE id = ?'),
    insertSession: raw.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'),
    sessionByHash: raw.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    deleteSession: raw.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    pruneExpiredSessions: raw.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    insertLink: raw.prepare('INSERT OR REPLACE INTO caregiver_links (caregiver_id, patient_id, relation, created_at) VALUES (?, ?, ?, ?)'),
    patientsOfCaregiver: raw.prepare('SELECT u.id, u.name, u.phone, u.link_code, l.relation, l.created_at AS linked_at FROM caregiver_links l JOIN users u ON u.id = l.patient_id WHERE l.caregiver_id = ?'),
    caregiversOfPatient: raw.prepare('SELECT u.id, u.name, u.phone, l.relation, l.created_at AS linked_at FROM caregiver_links l JOIN users u ON u.id = l.caregiver_id WHERE l.patient_id = ?'),
    stateRow: raw.prepare('SELECT * FROM patient_states WHERE patient_id = ?'),
    upsertStateRow: raw.prepare(`
      INSERT INTO patient_states (patient_id, profile_json, settings_json, snoozed_json, meals_logged_json, suggestions_json, approved_schedules_json, agent_warnings_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(patient_id) DO UPDATE SET
        profile_json = excluded.profile_json,
        settings_json = excluded.settings_json,
        snoozed_json = excluded.snoozed_json,
        meals_logged_json = excluded.meals_logged_json,
        suggestions_json = excluded.suggestions_json,
        approved_schedules_json = excluded.approved_schedules_json,
        agent_warnings_json = excluded.agent_warnings_json,
        updated_at = excluded.updated_at
    `),
    medsForPatient: raw.prepare('SELECT id, data_json, updated_at FROM medicines WHERE patient_id = ? ORDER BY rowid ASC'),
    delMeds: raw.prepare('DELETE FROM medicines WHERE patient_id = ?'),
    insMed: raw.prepare('INSERT INTO medicines (id, patient_id, data_json, updated_at) VALUES (?, ?, ?, ?)'),
    logsForPatient: raw.prepare('SELECT dose_key, entry_id, date, status, at, via FROM dose_logs WHERE patient_id = ? ORDER BY at ASC'),
    delLogs: raw.prepare('DELETE FROM dose_logs WHERE patient_id = ?'),
    insLog: raw.prepare('INSERT OR REPLACE INTO dose_logs (patient_id, dose_key, entry_id, date, status, at, via) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    reportsForPatient: raw.prepare('SELECT type, date, at, text, entry_id FROM reports WHERE patient_id = ? ORDER BY id ASC'),
    delReports: raw.prepare('DELETE FROM reports WHERE patient_id = ?'),
    insReport: raw.prepare('INSERT INTO reports (patient_id, type, date, at, text, entry_id) VALUES (?, ?, ?, ?, ?, ?)'),
  };

  return {
    raw,
    close: () => raw.close(),

    createUser({ id, phone, name, role, passwordHash, linkCode = null, now = new Date().toISOString() }) {
      stmts.insertUser.run(id, phone, name, role, passwordHash, linkCode, now, now);
      return plain(stmts.userById.get(id));
    },
    getUserByPhone: (phone) => plain(stmts.userByPhone.get(phone)),
    getUserById: (id) => plain(stmts.userById.get(id)),
    getUserByLinkCode: (code) => plain(stmts.userByLinkCode.get(code)),
    setLinkCode: (userId, code, now = new Date().toISOString()) => stmts.setLinkCode.run(code, now, userId),

    createSession({ tokenHash, userId, expiresAt, now = new Date().toISOString() }) {
      stmts.pruneExpiredSessions.run(now);
      stmts.insertSession.run(tokenHash, userId, expiresAt, now);
    },
    getSession: (tokenHash) => plain(stmts.sessionByHash.get(tokenHash)),
    deleteSession: (tokenHash) => stmts.deleteSession.run(tokenHash),

    linkCaregiver({ caregiverId, patientId, relation = '', now = new Date().toISOString() }) {
      stmts.insertLink.run(caregiverId, patientId, relation, now);
    },
    getLinkedPatients: (caregiverId) => stmts.patientsOfCaregiver.all(caregiverId).map(plain),
    getLinkedCaregivers: (patientId) => stmts.caregiversOfPatient.all(patientId).map(plain),

    getPatientState(patientId) {
      const row = plain(stmts.stateRow.get(patientId));
      const meds = stmts.medsForPatient.all(patientId).map((m) => safeParse(m.data_json, null)).filter(Boolean);
      const log = stmts.logsForPatient.all(patientId).map((l) => ({ key: l.dose_key, entryId: l.entry_id, date: l.date, status: l.status, at: l.at, via: l.via || 'tap' }));
      const reports = stmts.reportsForPatient.all(patientId).map((r) => ({ type: r.type, date: r.date, at: r.at, text: r.text, ...(r.entry_id ? { entryId: r.entry_id } : {}) }));
      if (!row && !meds.length && !log.length && !reports.length) return { hasState: false, updatedAt: null, state: null };
      return {
        hasState: true,
        updatedAt: row?.updated_at || null,
        state: {
          profile: safeParse(row?.profile_json, null),
          settings: safeParse(row?.settings_json, {}),
          snoozed: safeParse(row?.snoozed_json, {}),
          mealsLogged: safeParse(row?.meals_logged_json, {}),
          suggestions: safeParse(row?.suggestions_json, []),
          approvedSchedules: safeParse(row?.approved_schedules_json, []),
          agentWarnings: safeParse(row?.agent_warnings_json, []),
          meds,
          log,
          reports,
        },
      };
    },

    savePatientState(patientId, state, now = new Date().toISOString()) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        stmts.upsertStateRow.run(
          patientId,
          JSON.stringify(state?.profile ?? null),
          JSON.stringify(state?.settings ?? {}),
          JSON.stringify(state?.snoozed ?? {}),
          JSON.stringify(state?.mealsLogged ?? {}),
          JSON.stringify(state?.suggestions ?? []),
          JSON.stringify(state?.approvedSchedules ?? []),
          JSON.stringify(state?.agentWarnings ?? []),
          now,
        );
        stmts.delMeds.run(patientId);
        for (const m of state?.meds || []) {
          if (!m || !m.id) continue;
          stmts.insMed.run(String(m.id), patientId, JSON.stringify(m), now);
        }
        stmts.delLogs.run(patientId);
        for (const l of state?.log || []) {
          if (!l || !l.key || !l.date) continue;
          stmts.insLog.run(patientId, String(l.key), String(l.entryId || l.key.split('@')[0]), String(l.date), String(l.status || 'taken'), String(l.at || now), String(l.via || 'tap'));
        }
        stmts.delReports.run(patientId);
        for (const r of state?.reports || []) {
          if (!r || !r.text) continue;
          stmts.insReport.run(patientId, String(r.type || 'notice'), String(r.date || now.slice(0, 10)), String(r.at || now), String(r.text), r.entryId ? String(r.entryId) : null);
        }
        raw.exec('COMMIT');
        return { ok: true, updatedAt: now };
      } catch (e) {
        try { raw.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      }
    },
  };
}
