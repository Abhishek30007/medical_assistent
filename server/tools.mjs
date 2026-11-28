// The agent's tools. Each returns plain JSON for Gemini plus evidence records collected in
// `ctx.evidence` (every record gets an id E1, E2... that answers must cite).
// Medicine retrieval reuses www/js/agents/retrieval.js (the audited DailyMed/MedlinePlus code).

import { retrieveForMedicine, checkInteractionInEvidence, validateMedicineName, SOURCES } from '../www/js/agents/retrieval.js';
import { INTERACTIONS, findMedicine } from '../www/js/data/medicines.js';
import { getDocumentText, findPassages, toEvidence, DOCUMENTS } from './sources/official-docs.mjs';
import { proposeSchedule, createFromProposal, cancelReminders } from './reminders.mjs';
import { extractPrescription } from './prescription.mjs';

// ------------------------------------------------------------------ declarations for Gemini
const S = (type, extra = {}) => ({ type, ...extra });
export const TOOL_DECLARATIONS = [
  {
    name: 'medicine_information_search',
    description: 'Retrieve official medicine information (label sections such as indications, dosage and administration, warnings, contraindications, drug interactions) from DailyMed (US NLM) and MedlinePlus (US NIH). Use for ANY question about what a medicine is, how it is taken, its warnings or side effects.',
    parameters: S('object', { properties: { medicine: S('string', { description: 'Generic or brand name as the user wrote it, e.g. "metformin" or "Glycomet"' }) }, required: ['medicine'] }),
  },
  {
    name: 'regulatory_information_search',
    description: 'Search the CDSCO (Indian drug regulator) published list of drugs and fixed-dose combinations prohibited in India. Use when the user asks whether a medicine or combination is banned or allowed in India.',
    parameters: S('object', { properties: { medicine: S('string', { description: 'Medicine or combination name' }) }, required: ['medicine'] }),
  },
  {
    name: 'nutrition_information_search',
    description: 'Retrieve dietary guidance from the ICMR-NIN Dietary Guidelines for Indians and WHO fact sheets (salt/sodium, healthy diet, hypertension, diabetes). Use for food, diet, salt, sugar or nutrient questions.',
    parameters: S('object', { properties: { topic: S('string', { description: 'e.g. "salt intake", "sugar", "fibre", "diet for diabetes"' }) }, required: ['topic'] }),
  },
  {
    name: 'medicine_safety_check',
    description: 'Check a list of medicines the user takes for potential interactions and warnings using their official labels. Separates interactions verified in a label from unverified possibilities. Never reports a combination as safe.',
    parameters: S('object', { properties: { medicines: S('array', { items: S('string'), description: 'Medicine names, at least 2' }) }, required: ['medicines'] }),
  },
  {
    name: 'prescription_extraction',
    description: 'Read the prescription photo the user attached to this message. Returns each medicine line as written (name, strength, dosage, route, frequency, duration, food), unreadable fields as null. Results must be verified by the user.',
    parameters: S('object', { properties: {} }),
  },
  {
    name: 'reminder_management',
    description: 'Propose a daily medicine schedule from VERIFIED prescription details, or create/cancel reminders. "propose" returns a schedule the user must approve with a button; "create" only succeeds for a proposal the user already approved; the agent can never approve. Never invent or change a dose or timing.',
    parameters: S('object', {
      properties: {
        action: S('string', { enum: ['propose', 'create', 'cancel'] }),
        proposal_id: S('string', { description: 'For create: the id returned by propose' }),
        medicines: S('array', {
          description: 'For propose: medicines exactly as prescribed. Use null for anything not stated.',
          items: S('object', { properties: {
            name: S('string'), strength: S('string', { nullable: true }), frequency: S('string', { nullable: true, description: 'e.g. "twice a day", "BD", "once at night"' }),
            food: S('string', { nullable: true, description: 'e.g. "after food"' }), source: S('string', { enum: ['user_vault_verified', 'user_message', 'prescription_scan'] }),
          }, required: ['name', 'source'] }),
        }),
      },
      required: ['action'],
    }),
  },
];

// ------------------------------------------------------------------ helpers
function addEvidence(ctx, ev, extra = {}) {
  const record = { id: `E${ctx.evidence.length + 1}`, ...ev, ...extra };
  ctx.evidence.push(record);
  return record;
}
const brief = (e) => ({ evidence_id: e.id, source: e.sourceName, title: e.title, section: e.section, passage: e.passage, url: e.url });

// Normalises a brand name (e.g. Glycomet) to its generic via MedPay's name table, for searching
// US sources. The match is reported so the user can see it.
function resolveName(name) {
  const med = findMedicine(name);
  const generic = med ? med.generic.split(' (')[0].replace(/ \+.*/, '') : name;
  return { query: generic, matchedFrom: med && generic.toLowerCase() !== String(name).toLowerCase() ? `${name} -> ${generic} (MedPay brand table; confirm with your pharmacist)` : null };
}

// ------------------------------------------------------------------ implementations
export function createTools(deps) {
  const { fetchImpl, cacheDir, gemini, visionModel } = deps;

  return {
    async medicine_information_search({ medicine }, ctx) {
      const v = validateMedicineName(medicine);
      if (!v.ok) return { status: 'invalid_input', message: v.message };
      const { query, matchedFrom } = resolveName(v.name);
      const r = await retrieveForMedicine(query, { fetchImpl });
      const label = r.evidence.find((e) => e.source === 'dailymed');
      const formulation = label ? (label.title.match(/\b(TABLET[^[]*|CAPSULE[^[]*|SOLUTION|SUSPENSION|INJECTION)/i)?.[0] || '').trim().toLowerCase() : null;
      const records = r.evidence.map((e) => addEvidence(ctx, e, { match: { query: v.name, searchedAs: query, matchedFrom, document: e.title, formulation: e.source === 'dailymed' ? formulation : null } }));
      ctx.labels[query.toLowerCase()] = r.evidence;
      return {
        status: r.status, medicine: v.name, searched_as: query, name_match_note: matchedFrom,
        attempts: r.attempts.map((a) => ({ source: a.source, outcome: a.outcome, http_status: a.httpStatus })),
        formulation_matched: formulation, note: 'DailyMed/MedlinePlus describe US products; Indian brands may differ in strength or formulation.',
        evidence: records.filter((e) => e.source === 'medlineplus' || /interaction|warning|contraindication|dosage|indication/i.test(e.section)).map(brief),
        message: r.message,
      };
    },

    async regulatory_information_search({ medicine }, ctx) {
      const v = validateMedicineName(medicine);
      if (!v.ok) return { status: 'invalid_input', message: v.message };
      let doc;
      try { doc = await getDocumentText('cdsco_banned', { fetchImpl, cacheDir }); } catch (e) {
        return { status: e.code || 'unavailable', message: e.message, limitation: 'CDSCO has no public API; MedPay reads its published banned-drugs PDF, which could not be downloaded.' };
      }
      const terms = v.name.split(/\s*\+\s*/).map((t) => resolveName(t).query);
      const hits = findPassages(doc, [terms.join(' + '), ...terms], { max: 4 });
      const records = hits.map((h) => addEvidence(ctx, toEvidence(doc, h), { match: { query: v.name, term: h.term } }));
      return {
        status: records.length ? 'mentioned' : 'not_in_document',
        medicine: v.name, document: doc.title, document_url: doc.url, retrieved_at: doc.retrievedAt,
        evidence: records.map(brief),
        interpretation_rules: 'A mention may refer to a specific combination or age group only - read the passage. Not being mentioned does NOT mean approved or safe.',
        caveat: DOCUMENTS.cdsco_banned.caveat,
        limitation: 'CDSCO approval status cannot be checked automatically (no documented public interface).',
      };
    },

    async nutrition_information_search({ topic }, ctx) {
      const t = String(topic || '').toLowerCase();
      const words = t.split(/[^a-z]+/).filter((w) => w.length > 2 && !['and', 'for', 'the', 'diet', 'food', 'with'].includes(w));
      const syn = { salt: ['salt', 'sodium'], sodium: ['sodium', 'salt'], sugar: ['sugar'], fibre: ['fibre', 'fiber', 'whole grain'], fiber: ['fibre', 'fiber'], protein: ['protein'], diabetes: ['diabetes', 'sugar'], hypertension: ['hypertension', 'blood pressure', 'salt'], bp: ['blood pressure', 'salt'], fat: ['fat', 'oil'], oil: ['oil', 'fat'] };
      const terms = [...new Set(words.flatMap((w) => syn[w] || [w]))];
      if (!terms.length) return { status: 'invalid_input', message: 'Please name a nutrition topic, e.g. salt, sugar, fibre.' };
      const ids = ['icmr_dgi', 'who_salt', 'who_diet', ...(terms.some((x) => /pressure|hypertension/.test(x)) ? ['who_hypertension'] : []), ...(terms.includes('diabetes') ? ['who_diabetes'] : [])];
      const results = [];
      const failures = [];
      for (const id of ids) {
        try {
          const doc = await getDocumentText(id, { fetchImpl, cacheDir });
          findPassages(doc, terms, { max: 2 }).forEach((h) => results.push(addEvidence(ctx, toEvidence(doc, h), { match: { topic, term: h.term } })));
        } catch (e) { failures.push({ document: DOCUMENTS[id].title, error: e.message }); }
      }
      return {
        status: results.length ? 'ok' : failures.length === ids.length ? 'unavailable' : 'not_found',
        topic, evidence: results.map(brief), failures,
        note: 'General population guidance. Diet changes for a person with diabetes or BP should be confirmed with their doctor or dietitian.',
      };
    },

    async medicine_safety_check({ medicines }, ctx) {
      const names = [...new Set((medicines || []).map((m) => String(m).trim()).filter(Boolean))];
      if (names.length < 2) return { status: 'invalid_input', message: 'Give at least two medicines to check together.' };
      const resolved = names.map((n) => ({ name: n, ...resolveName(n) }));
      for (const r of resolved) {
        if (!ctx.labels[r.query.toLowerCase()]) {
          const res = await retrieveForMedicine(r.query, { fetchImpl });
          res.evidence.forEach((e) => addEvidence(ctx, e, { match: { query: r.name, searchedAs: r.query, document: e.title } }));
          ctx.labels[r.query.toLowerCase()] = res.evidence;
        }
      }
      const pairs = [];
      for (let i = 0; i < resolved.length; i++) {
        for (let j = i + 1; j < resolved.length; j++) {
          const A = resolved[i], B = resolved[j];
          const table = INTERACTIONS.find((x) => [x.a, x.b].includes(findMedicine(A.query)?.id) && [x.a, x.b].includes(findMedicine(B.query)?.id));
          const checks = [[A, B], [B, A]].map(([X, Y]) => {
            const ev = (ctx.labels[X.query.toLowerCase()] || []).map((e) => ctx.evidence.find((r) => r.documentId === e.documentId && r.section === e.section) || e);
            return { label_of: X.query, other: Y.query, ...checkInteractionInEvidence(ev, Y.query) };
          });
          const mention = checks.find((c) => c.result === 'mentioned');
          let rec = null;
          if (mention) {
            const base = ctx.evidence.find((r) => r.documentId === mention.evidence.documentId && r.section === mention.evidence.section);
            rec = addEvidence(ctx, { ...mention.evidence, fullText: base?.fullText || mention.evidence.fullText }, { match: { pair: [A.query, B.query], matchedTerm: mention.matchedTerm } });
          }
          pairs.push({
            pair: [A.name, B.name],
            status: mention ? 'verified_label_mention' : table ? 'unverified_possible_interaction' : checks.every((c) => c.result === 'no_data') ? 'no_label_data' : 'not_found_in_labels',
            label_evidence: rec ? brief(rec) : null,
            medpay_table_note: table ? `MedPay's built-in table (not an official source) lists: ${table.why}` : null,
            meaning: mention ? 'An official label mentions this combination or its drug class. Ask the doctor/pharmacist.'
              : table ? 'Only MedPay\'s own table lists this - not confirmed by a retrieved label. Ask the pharmacist.'
                : 'No mention was found in the retrieved labels. This does NOT mean the combination is safe.',
          });
        }
      }
      return { status: 'ok', medicines: names, pairs, rule: 'Never conclude a combination is safe because no interaction was found.' };
    },

    async prescription_extraction(_args, ctx) {
      if (!ctx.image) return { status: 'no_image', message: 'No prescription photo was attached. Ask the user to attach one with the camera button.' };
      const r = await extractPrescription(ctx.image, { gemini, model: visionModel });
      ctx.prescription = r;
      return { ...r, verification_required: true, rule: 'Every field must be checked by the user before it is used for reminders.' };
    },

    async reminder_management(args, ctx) {
      if (args.action === 'propose') {
        const p = proposeSchedule({ medicines: args.medicines || [], vault: ctx.medicines, profile: ctx.profile, sessionId: ctx.sessionId });
        ctx.proposal = p;
        return { status: 'pending_user_approval', proposal_id: p.id, schedule: p.schedule, excluded: p.excluded, message: 'Show this to the user. Reminders are created only after they press Approve.' };
      }
      if (args.action === 'create') return createFromProposal(args.proposal_id, { by: 'agent' });
      if (args.action === 'cancel') return cancelReminders(args.proposal_id, { by: 'agent' });
      return { status: 'invalid_input', message: 'action must be propose, create or cancel' };
    },
  };
}

export const SOURCE_LIST = Object.fromEntries(Object.entries(SOURCES).map(([k, v]) => [k, v.name]));
