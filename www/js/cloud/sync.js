// Mirrors the local store to Firestore and loads it back on sign-in.
// Takes the Firestore SDK module as `f` (CDN build in the browser, npm build in tests),
// so the same code runs in both. Every write carries a server timestamp.
import { desiredDocs, collectionOf, MIRRORED, WRITE_ONCE, medicineFromDoc, adherenceFromDoc, scheduleFromDoc, profileFromDoc, evidenceDoc } from './model.js';

const MAX_OPS = 450; // Firestore allows 500 writes per batch

export function createSync({ f, db, uid, email = null }) {
  let last = new Map(); // path -> JSON of the data last written (or read)
  const known = new Set(); // write-once documents that already exist in Firestore
  const json = (d) => JSON.stringify(d);
  const ref = (path) => f.doc(db, path);
  const base = `users/${uid}`;

  // Reads the user's data. Returns null when the user has no cloud data yet.
  async function pull({ asCaregiver = false } = {}) {
    const user = await f.getDoc(ref(base));
    if (!user.exists()) return null;
    const col = async (name) => (await f.getDocs(f.collection(db, `${base}/${name}`))).docs;
    const [meds, adherence, schedules, caregivers] = await Promise.all([col('medicines'), col('adherence'), col('schedules'), asCaregiver ? [] : col('caregivers')]);
    schedules.forEach((s) => known.add(`${base}/schedules/${s.id}`));
    const d = user.data();
    return {
      profile: profileFromDoc(d),
      settings: { escalation: d.settings?.escalation !== false, escalateAfter: d.settings?.escalateAfter || 45 },
      meds: meds.map((s) => medicineFromDoc(s.data())),
      log: adherence.map((s) => adherenceFromDoc(s.data())),
      approved: schedules.map((s) => ({ ...scheduleFromDoc(s.data()), _t: s.data().approvedAt?.toMillis?.() || 0 })).sort((a, b) => b._t - a._t).map(({ _t, ...a }) => a),
      caregivers: caregivers.map((s) => ({ uid: s.id, label: s.data().label || '' })),
    };
  }

  // Marks the current local state as already in Firestore (after pull), so nothing is re-sent.
  function prime(state, doses) {
    last = new Map(Object.entries(desiredDocs(state, uid, email, doses)).map(([p, d]) => [p, json(d)]));
  }

  // Writes what changed since the last push; removes Vault medicines, reminders and caregivers deleted locally.
  async function push(state, doses) {
    const want = desiredDocs(state, uid, email, doses);
    const ops = [];
    for (const [path, data] of Object.entries(want)) {
      const j = json(data);
      if (last.get(path) === j) continue;
      const c = collectionOf(path);
      if (WRITE_ONCE.includes(c) && (last.has(path) || known.has(path))) continue; // approvals are never edited
      const stamped = { ...data, updatedAt: f.serverTimestamp() };
      if (c === 'schedules') stamped.approvedAt = f.serverTimestamp();
      if (c === 'adherence') stamped.recordedAt = f.serverTimestamp();
      if (c === 'caregivers') stamped.grantedAt = f.serverTimestamp();
      ops.push({ path, j, set: stamped });
    }
    for (const path of last.keys()) {
      if (!(path in want) && MIRRORED.includes(collectionOf(path))) ops.push({ path, j: null, del: true });
    }
    // Medicines go first so a reminder's rule check sees its confirmed medicine; deletions of reminders before medicines.
    const rank = (o) => (o.del ? (collectionOf(o.path) === 'medicines' ? 4 : 3) : o.path === base ? 0 : collectionOf(o.path) === 'medicines' ? 1 : 2);
    ops.sort((a, b) => rank(a) - rank(b));
    for (let i = 0; i < ops.length; i += MAX_OPS) {
      const chunk = ops.slice(i, i + MAX_OPS);
      const batch = f.writeBatch(db);
      for (const o of chunk) o.del ? batch.delete(ref(o.path)) : batch.set(ref(o.path), o.set);
      await batch.commit();
      for (const o of chunk) { if (o.del) last.delete(o.path); else { last.set(o.path, o.j); if (WRITE_ONCE.includes(collectionOf(o.path))) known.add(o.path); } }
    }
    return { written: ops.filter((o) => !o.del).length, deleted: ops.filter((o) => o.del).length };
  }

  // Stores one official-source lookup (history; never edited).
  async function recordEvidence(name, result) {
    const data = { ...evidenceDoc(name, result, uid), retrievedAt: f.serverTimestamp(), updatedAt: f.serverTimestamp() };
    await f.addDoc(f.collection(db, `${base}/evidence`), data);
  }

  return { pull, prime, push, recordEvidence, uid };
}

// Caregiver side: read-only view of a patient who authorised this caregiver.
export async function readPatient({ f, db, patientUid }) {
  return createSync({ f, db, uid: patientUid }).pull({ asCaregiver: true });
}
