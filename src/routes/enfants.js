import express from 'express';
import QRCode from 'qrcode';
import crypto from 'crypto';
import { prisma, ok, fail, ah, required, auth, roles, isAdmin, genCode, toDate, logSecu, notify, fullName } from '../lib/core.js';
import { assertEnfant, assertEtab, enfantScope } from '../lib/access.js';
import { assertPeutAjouterEnfant, abonnementInactif } from '../lib/limites.js';
import { sendEmail, emailService, cfg } from '../lib/services.js';

const router = express.Router();

const fields = (b) => ({
  prenom: b.prenom, nom: b.nom, dateNaissance: toDate(b.dateNaissance), sexe: b.sexe,
  etablissementId: b.etablissementId || undefined, sectionId: b.sectionId || undefined,
  groupeSanguin: b.groupeSanguin, pai: b.pai != null ? !!b.pai : undefined,
  poids: b.poids !== undefined && b.poids !== null && b.poids !== "" ? Number(b.poids) : undefined,
  taille: b.taille !== undefined && b.taille !== null && b.taille !== "" ? Number(b.taille) : undefined,
  allergies: Array.isArray(b.allergies) ? b.allergies : typeof b.allergies === "string" ? b.allergies.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
  antecedents: Array.isArray(b.antecedents) ? b.antecedents : undefined,
});

const IDENTITY_FIELDS = ["prenom", "nom", "dateNaissance", "sexe", "poids", "taille"];
const MEDICAL_FIELDS = ["groupeSanguin", "pai", "allergies", "antecedents"];

/**
 * Champs qu'un rôle peut modifier via PUT /enfants/:id.
 * - parent / médecin : identité, mesures et données médicales, jamais l'établissement ni la section.
 * - crèche : identité, mesures et section de SON établissement ; jamais les données médicales.
 * - admin / développeur : tous les champs (supervision), section validée plus bas.
 */
function updateFieldsFor(user, body) {
  const d = fields(body);
  if (isAdmin(user)) return d;
  if (user.role === "creche") {
    const allowed = {};
    for (const key of [...IDENTITY_FIELDS, "sectionId"]) if (d[key] !== undefined) allowed[key] = d[key];
    return allowed;
  }
  const allowed = {};
  for (const key of [...IDENTITY_FIELDS, ...MEDICAL_FIELDS]) if (d[key] !== undefined) allowed[key] = d[key];
  return allowed;
}

// ---------- /enfants ----------
router.get("/enfants", auth(), ah(async (req, res) => {
  const scope = await enfantScope(req.user);
  ok(res, await prisma.enfant.findMany({ where: scope ? { id: { in: scope } } : {}, include: { etablissement: { select: { id: true, nom: true } }, section: true }, orderBy: { prenom: "asc" } }));
}));
router.get("/enfants/etablissement/:etablissementId", auth(), ah(async (req, res) => {
  await assertEtab(req.user, req.params.etablissementId);
  let liste = await prisma.enfant.findMany({ where: { etablissementId: req.params.etablissementId }, include: { section: true }, orderBy: { createdAt: "asc" } });
  // Abonnement résilié : seul le premier dossier de la crèche reste consultable.
  if (["creche", "directeur"].includes(req.user.role) && (await abonnementInactif(req.user))) liste = liste.slice(0, 1);
  ok(res, liste);
}));
router.post("/enfants", auth(), roles("creche", "parent"), ah(async (req, res) => {
  required(req.body, ["prenom", "nom"]);
  // Quota de la formule (1 enfant en découverte, plafond du pack sinon).
  await assertPeutAjouterEnfant(req.user);
  const d = fields(req.body);
  if (req.user.role === "creche") d.etablissementId = req.user.etablissementId;
  // Un administrateur / développeur gère plusieurs crèches : il doit indiquer
  // explicitement le rattachement, sinon le dossier serait orphelin.
  if (isAdmin(req.user)) {
    if (!d.etablissementId) fail(400, "Sélectionnez l'établissement de l'enfant");
    const etab = await prisma.etablissement.findUnique({ where: { id: d.etablissementId }, select: { id: true } });
    if (!etab) fail(404, "Établissement introuvable");
  }
  // Un parent qui déclare un second enfant le rattache par défaut à la crèche
  // de son enfant déjà suivi : la fratrie est ainsi immédiatement visible par
  // l'équipe, sans manipulation supplémentaire.
  if (req.user.role === "parent" && !d.etablissementId) {
    const fratrie = await prisma.liaison.findFirst({
      where: { userId: req.user.id, enfant: { etablissementId: { not: null } } },
      select: { enfant: { select: { etablissementId: true } } },
      orderBy: { createdAt: "desc" },
    });
    const etablissementId = fratrie?.enfant?.etablissementId;
    if (etablissementId) d.etablissementId = etablissementId;
  }
  if (d.etablissementId && !isAdmin(req.user) && req.user.role === "parent") {
    const etab = await prisma.etablissement.findUnique({ where: { id: d.etablissementId }, select: { id: true } });
    if (!etab) fail(404, "Établissement introuvable");
  }
  const e = await prisma.enfant.create({ data: { ...d, codeLiaison: genCode(d.prenom), urgenceToken: crypto.randomBytes(16).toString("hex") } });
  if (req.user.role === "parent") await prisma.liaison.create({ data: { enfantId: e.id, userId: req.user.id, role: "parent", source: "creation" } });
  ok(res, e, 201);
}));
router.post("/enfants/lier-code", auth(), ah(async (req, res) => {
  required(req.body, ["code"]);
  const e = await prisma.enfant.findUnique({ where: { codeLiaison: String(req.body.code).trim().toUpperCase() } });
  if (!e) fail(404, "Code de liaison invalide");
  // Une crèche qui saisit le code d'un enfant déclaré par un parent le rattache
  // à son établissement : sans ce rattachement, l'enfant resterait invisible
  // dans la liste de la crèche malgré la liaison créée.
  if (req.user.role === "creche" && req.user.etablissementId) {
    if (e.etablissementId && e.etablissementId !== req.user.etablissementId) {
      fail(409, "Cet enfant est déjà rattaché à une autre crèche");
    }
  }
  const enfant = req.user.role === "creche" && req.user.etablissementId && !e.etablissementId
    ? await prisma.enfant.update({ where: { id: e.id }, data: { etablissementId: req.user.etablissementId } })
    : e;
  await prisma.liaison.upsert({ where: { enfantId_userId: { enfantId: enfant.id, userId: req.user.id } }, update: {}, create: { enfantId: enfant.id, userId: req.user.id, role: req.user.role, source: "code" } });
  ok(res, { id: enfant.id, prenom: enfant.prenom, nom: enfant.nom });
}));
// ---------- QR code d'urgence (accès public limité) ----------
// Le QR affiché par le parent encode ce code. Il doit fonctionner sans session :
// un secouriste qui scanne le QR arrive directement sur les données vitales.
const urgenceHits = new Map();
function urgenceAutorisee(req) {
  const ip = String(req.headers["x-forwarded-for"] ?? req.ip ?? "").split(",")[0].trim() || "inconnu";
  const now = Date.now();
  const e = urgenceHits.get(ip);
  if (!e || e.reset < now) {
    if (urgenceHits.size > 5000) urgenceHits.clear();
    urgenceHits.set(ip, { n: 1, reset: now + 10 * 60e3 });
    return true;
  }
  e.n += 1;
  return e.n <= 40;
}
router.get("/urgence/:code", ah(async (req, res) => {
  if (!urgenceAutorisee(req)) fail(429, "Trop de tentatives, réessayez dans quelques minutes");
  const code = String(req.params.code ?? "").trim();
  if (!/^[A-Za-z0-9-]{4,64}$/.test(code)) fail(400, "Code d'urgence invalide");
  // Le jeton d'urgence (32 caractères aléatoires) est prioritaire. Le code de
  // liaison reste accepté pour les QR déjà imprimés avec l'ancien format.
  const e = await prisma.enfant.findFirst({
    where: { OR: [{ urgenceToken: { equals: code, mode: "insensitive" } }, { codeLiaison: code.toUpperCase() }] },
    include: {
      etablissement: { select: { nom: true, telephone: true, adresse: true, codePostal: true, ville: true } },
      liaisons: { include: { user: { select: { prenom: true, nom: true, role: true, telephone: true } } } },
      medicaments: { where: { statut: "en_cours" }, select: { nom: true, posologie: true, horaires: true, dateFin: true }, orderBy: { createdAt: "desc" }, take: 20 },
    },
  });
  if (!e) fail(404, "Dossier introuvable ou code d'urgence expiré");
  res.setHeader("Cache-Control", "no-store");

  // ---------- Fenêtre SOS : 5 scans maximum sur 5 heures ----------
  const now = new Date();
  const ip = String(req.headers["x-forwarded-for"] ?? req.ip ?? "").split(",")[0].trim() || "inconnu";
  const device = String(req.headers["user-agent"] ?? "").slice(0, 200);
  await prisma.sosUrgence
    .updateMany({ where: { enfantId: e.id, statut: "ouverte", expiresAt: { lte: now } }, data: { statut: "expiree", closedAt: now } })
    .catch(() => {});

  const activeSos = await prisma.sosUrgence.findFirst({
    where: { enfantId: e.id, statut: "ouverte", expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    include: { scans: true },
  });

  let sosMeta = null;
  if (activeSos) {
    // Transaction sérialisable : deux scans simultanés ne peuvent pas dépasser le quota.
    // Un conflit de sérialisation est réessayé : plusieurs secouristes peuvent
    // scanner au même moment sans perdre de place dans le quota.
    let result;
    let conflit = null;
    for (let tentative = 0; tentative < 3; tentative += 1) {
      try {
        result = await prisma.$transaction(async (tx) => {
          const fresh = await tx.sosUrgence.findUnique({ where: { id: activeSos.id }, include: { scans: true } });
          if (!fresh || fresh.statut !== "ouverte" || new Date(fresh.expiresAt) <= now) return { refused: "expiree" };
          const recent = fresh.scans.find((s) => s.ip === ip && s.device === device && now.getTime() - new Date(s.scannedAt).getTime() < 60_000);
          if (!recent && fresh.scans.length >= fresh.maxScans) return { refused: "quota", maxScans: fresh.maxScans, dureeHeures: fresh.dureeHeures };
          if (!recent) await tx.sosUrgenceScan.create({ data: { sosId: fresh.id, enfantId: e.id, ip, device, userAgent: device } });
          const used = fresh.scans.length + (recent ? 0 : 1);
          return { used, maxScans: fresh.maxScans, dureeHeures: fresh.dureeHeures, expiresAt: fresh.expiresAt, motif: fresh.motif };
        }, { isolationLevel: "Serializable" });
        conflit = null;
        break;
      } catch (err) {
        conflit = err;
        if (tentative < 2) await new Promise((r) => setTimeout(r, 30 * (tentative + 1)));
      }
    }
    if (!result) {
      await logSecu(req, "sos_scan_refuse", {
        enfantId: e.id,
        motif: `concurrence${conflit?.code ? `_${conflit.code}` : ""}`,
        autorise: false,
      });
      fail(429, "Trop de scans simultanés, réessayez dans quelques instants.");
    }
    if (result.refused === "quota") {
      await logSecu(req, "sos_scan_refuse", { enfantId: e.id, motif: "quota_scans", autorise: false });
      fail(429, `Fenêtre SOS terminée : ${result.maxScans} scans déjà utilisés sur ${result.dureeHeures} h.`);
    }
    if (result.refused === "expiree") {
      await logSecu(req, "sos_scan_refuse", { enfantId: e.id, motif: "fenetre_expiree", autorise: false });
      await logSecu(req, "consultation_urgence", { enfantId: e.id, motif: "qr_urgence_hors_sos" });
    } else {
      sosMeta = {
        id: activeSos.id,
        motif: result.motif,
        maxScans: result.maxScans,
        dureeHeures: result.dureeHeures,
        scansUtilises: result.used,
        scansRestants: Math.max(0, result.maxScans - result.used),
        expiresAt: result.expiresAt,
      };
      await logSecu(req, "sos_scan_autorise", { enfantId: e.id, motif: "qr_urgence" });
    }
  } else {
    await logSecu(req, "consultation_urgence", { enfantId: e.id, motif: "qr_urgence" });
  }

  const proches = e.liaisons
    .filter((l) => ["parent", "medecin"].includes(l.role))
    .map((l) => ({ prenom: l.user.prenom, nom: l.user.nom, role: l.role, telephone: l.user.telephone }));
  ok(res, {
    enfant: {
      id: e.id, prenom: e.prenom, nom: e.nom, dateNaissance: e.dateNaissance, sexe: e.sexe,
      groupeSanguin: e.groupeSanguin, allergies: e.allergies, antecedents: e.antecedents,
      pai: e.pai, photoUrl: e.photoUrl,
    },
    etablissement: e.etablissement,
    proches,
    traitements: e.medicaments,
    misAJour: e.updatedAt,
    sos: sosMeta,
  });
}));

router.get("/enfants/:enfantId", auth(), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  await logSecu(req, "consultation_dossier", { enfantId: req.params.enfantId });
  ok(res, await prisma.enfant.findUnique({ where: { id: req.params.enfantId }, include: { etablissement: true, section: true } }));
}));
router.put("/enfants/:enfantId", auth(), roles("creche", "parent", "medecin"), ah(async (req, res) => {
  const enfant = await assertEnfant(req.user, req.params.enfantId);
  const data = updateFieldsFor(req.user, req.body);
  if (data.sectionId) {
    const section = await prisma.section.findUnique({ where: { id: data.sectionId }, select: { etablissementId: true } });
    const etablissementAttendu = enfant.etablissementId ?? req.user.etablissementId;
    if (!section || section.etablissementId !== etablissementAttendu) fail(400, "Section invalide pour cet enfant");
  }
  await logSecu(req, "modification_dossier", { enfantId: req.params.enfantId });
  ok(res, await prisma.enfant.update({ where: { id: req.params.enfantId }, data }));
}));
router.delete("/enfants/:enfantId", auth(), roles("creche"), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  await prisma.enfant.delete({ where: { id: req.params.enfantId } });
  ok(res, { supprime: true });
}));
router.patch("/enfants/:enfantId/dossier-medical", auth(), roles("parent", "medecin"), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  const { groupeSanguin, allergies, antecedents, pai } = fields(req.body);
  await logSecu(req, "modification_dossier", { enfantId: req.params.enfantId });
  ok(res, await prisma.enfant.update({ where: { id: req.params.enfantId }, data: { groupeSanguin, allergies, antecedents, pai } }));
}));
router.get("/enfants/:enfantId/qrcode", auth(), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  ok(res, { code: e.codeLiaison, qrCodeUrl: await QRCode.toDataURL(e.codeLiaison) });
}));
router.post("/enfants/:enfantId/regenerer-code", auth(), roles("creche"), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  const u = await prisma.enfant.update({ where: { id: e.id }, data: { codeLiaison: genCode(e.prenom), urgenceToken: crypto.randomBytes(16).toString("hex") } });
  ok(res, { code: u.codeLiaison, urgenceToken: u.urgenceToken, qrCodeUrl: await QRCode.toDataURL(u.codeLiaison) });
}));

// ---------- Vaccins ----------
router.get("/enfants/:enfantId/vaccins", auth(), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  const v = await prisma.vaccin.findMany({ where: { enfantId: req.params.enfantId }, orderBy: { date: "asc" } });
  const meds = await prisma.user.findMany({ where: { id: { in: v.map((x) => x.medecinId).filter(Boolean) } }, select: { id: true, prenom: true, nom: true } });
  ok(res, v.map((x) => ({ ...x, medecin: meds.find((m) => m.id === x.medecinId) ?? null })));
}));
router.post("/enfants/:enfantId/vaccins", auth(), roles("medecin", "parent", "rsai"), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  required(req.body, ["nom", "date"]);
  const b = req.body;
  ok(res, await prisma.vaccin.create({ data: { enfantId: req.params.enfantId, nom: b.nom, dose: Number(b.dose ?? 1), date: new Date(b.date), medecinId: b.medecinId || (req.user.role === "medecin" ? req.user.id : null), lot: b.lot, rappel: toDate(b.rappel) } }), 201);
}));
router.delete("/enfants/:enfantId/vaccins/:vaccinId", auth(), roles("medecin"), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  await prisma.vaccin.delete({ where: { id: req.params.vaccinId } });
  ok(res, { supprime: true });
}));

// ---------- Consentements ----------
router.get("/enfants/:enfantId/consentements", auth(), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  const c = await prisma.consentement.findMany({ where: { enfantId: req.params.enfantId } });
  const u = await prisma.user.findMany({ where: { id: { in: c.map((x) => x.signeParId).filter(Boolean) } }, select: { id: true, prenom: true, nom: true } });
  ok(res, c.map((x) => ({ ...x, signePar: u.find((y) => y.id === x.signeParId) ?? null })));
}));
router.put("/enfants/:enfantId/consentements/:type", auth(), roles("parent"), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  const data = { accorde: !!req.body.accorde, signature: req.body.signature, signeParId: req.user.id, date: new Date() };
  const c = await prisma.consentement.upsert({ where: { enfantId_type: { enfantId: req.params.enfantId, type: req.params.type } }, update: data, create: { ...data, enfantId: req.params.enfantId, type: req.params.type } });

  // Retirer le consentement de partage d'urgence ferme immédiatement les
  // fenêtres SOS encore ouvertes : le QR redevient un simple QR public.
  let sosClotures = 0;
  if (req.params.type === "acces_urgence_qr" && data.accorde === false) {
    const ferme = await prisma.sosUrgence.updateMany({
      where: { enfantId: e.id, statut: "ouverte" },
      data: { statut: "cloturee", closedAt: new Date() },
    });
    sosClotures = ferme.count;
    if (sosClotures) await logSecu(req, "sos_consentement_retire", { enfantId: e.id, motif: "retrait_consentement_qr" });
  }
  ok(res, { ...c, sosClotures });
}));

// ---------- Notes crèche / médecin ----------
// Les notes médicales sont visibles par l'équipe professionnelle (crèche, RSAI,
// médecin, admin) et jamais par les parents ni par le rôle technique.
const PROS = ["creche", "medecin", "rsai", "admin", "superadmin"];
router.get("/enfants/:enfantId/notes", auth(), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  const where = { enfantId: req.params.enfantId, ...(PROS.includes(req.user.role) ? {} : { visibilite: "publique" }) };
  ok(res, await prisma.note.findMany({ where, orderBy: { createdAt: "desc" } }));
}));
router.post("/enfants/:enfantId/notes", auth(), roles("creche", "medecin", "rsai"), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  required(req.body, ["contenu"]);
  // La crèche peut elle aussi rédiger une note médicale interne : elle ne doit
  // jamais être rabattue en « publique » et rester invisible des parents.
  const visibilite = req.body.visibilite === "medicale" ? "medicale" : "publique";
  const n = await prisma.note.create({ data: { enfantId: e.id, auteurId: req.user.id, auteurNom: fullName(req.user), auteurRole: req.user.role, visibilite, destinataire: req.body.destinataire, contenu: req.body.contenu } });
  if (req.body.destinataire === "creche" && e.etablissementId) {
    const staff = await prisma.user.findMany({ where: { etablissementId: e.etablissementId, role: "creche" }, select: { id: true } });
    await notify(staff.map((s) => s.id), "Nouvelle note", `${fullName(req.user)} a ajouté une note pour ${e.prenom}`, `/enfants/${e.id}`);
  }
  ok(res, n, 201);
}));

// ---------- Échanges de documents ----------
router.get("/enfants/:enfantId/echanges-documents", auth(), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  ok(res, await prisma.echangeDocument.findMany({ where: { enfantId: req.params.enfantId }, orderBy: { createdAt: "desc" } }));
}));
router.post("/enfants/:enfantId/echanges-documents", auth(), roles("creche", "medecin", "parent"), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  required(req.body, ["action", "destinataire", "type"]);
  const b = req.body;
  if (b.action === "envoi") {
    required(b, ["documentId"]);
    const d = await prisma.document.findUnique({ where: { id: b.documentId } });
    if (!d || d.enfantId !== e.id) fail(400, "Document introuvable pour cet enfant");
  }
  const x = await prisma.echangeDocument.create({ data: { enfantId: e.id, expediteurId: req.user.id, expediteurRole: req.user.role, destinataire: b.destinataire, action: b.action, type: b.type, message: b.message, documentId: b.documentId, demandeId: b.demandeId, echeance: toDate(b.echeance), statut: b.action === "envoi" ? "envoye" : "en_attente" } });
  if (b.demandeId) await prisma.echangeDocument.update({ where: { id: b.demandeId }, data: { statut: "recu" } }).catch(() => {});
  const cibles = b.destinataire === "creche" && e.etablissementId
    ? await prisma.user.findMany({ where: { etablissementId: e.etablissementId, role: "creche" }, select: { id: true } })
    : (await prisma.liaison.findMany({ where: { enfantId: e.id, role: b.destinataire }, select: { userId: true } })).map((l) => ({ id: l.userId }));
  await notify(cibles.map((c) => c.id), b.action === "demande" ? "Document demandé" : "Document reçu", `${b.type} — ${e.prenom}`, `/enfants/${e.id}`);
  ok(res, x, 201);
}));

// ---------- Liaisons ----------
const INVITABLE_ROLES = ["parent", "medecin"];
const frontendBase = async () => (await cfg("FRONTEND_URL", "https://kidsmedia.vercel.app")).replace(/\/+$/, "");
// Lien direct vers la page d'inscription du web app (pas l'application mobile /app),
// pour que la personne invoquée crée immédiatement son profil.
const inviteLink = async (email, token) => `${await frontendBase()}/inscription?email=${encodeURIComponent(email)}&invitation=${encodeURIComponent(token)}`;

function invitationHtml({ prenom, enfantNom, etablissementNom, role, link }) {
  const roleLabel = role === "medecin" ? "médecin" : "parent";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937">
    <h1>Kids'Med IA — invitation</h1>
    <p>Bonjour${prenom ? ` ${esc(prenom)}` : ""},</p>
    <p>La crèche${etablissementNom ? ` <strong>${esc(etablissementNom)}</strong>` : ""} vous invite à rejoindre le dossier de <strong>${esc(enfantNom)}</strong> en tant que ${roleLabel}.</p>
    <p>Créez votre compte avec cette adresse e-mail pour accéder au dossier :</p>
    <p><a href="${esc(link)}" style="display:inline-block;background:#0095ff;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">Créer mon profil</a></p>
    <p>Ce lien est valable 7 jours. Si vous avez déjà un compte, connectez-vous puis saisissez le code de liaison fourni par la crèche. En cas d'oubli du mot de passe, utilisez « Mot de passe oublié » sur la page de connexion.</p>
    <p style="font-size:12px;color:#6b7280">Si vous n'êtes pas concerné, ignorez cet e-mail.</p>
  </body></html>`;
}

router.get("/liaisons/enfant/:enfantId", auth(), ah(async (req, res) => {
  await assertEnfant(req.user, req.params.enfantId);
  const [liens, invitations] = await Promise.all([
    prisma.liaison.findMany({ where: { enfantId: req.params.enfantId }, include: { user: { select: { id: true, prenom: true, nom: true, email: true, role: true } } } }),
    prisma.liaisonInvitation.findMany({ where: { enfantId: req.params.enfantId, statut: "en_attente", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } }),
  ]);
  ok(res, [
    ...liens,
    ...invitations.map((i) => ({
      _id: `inv_${i.id}`,
      id: i.id,
      invitation: true,
      role: i.role,
      statut: i.statut,
      expiresAt: i.expiresAt,
      user: { email: i.email, prenom: i.email.split("@")[0], nom: "" },
    })),
  ]);
}));
router.get("/liaisons", auth(), roles(), ah(async (req, res) => {
  const { enfantId, userId, role } = req.query;
  ok(res, await prisma.liaison.findMany({ where: { enfantId: enfantId || undefined, userId: userId || undefined, role: role || undefined }, include: { enfant: { select: { id: true, prenom: true, nom: true } }, user: { select: { id: true, prenom: true, nom: true, email: true } } }, orderBy: { createdAt: "desc" } }));
}));
router.post("/liaisons", auth(), roles("creche"), ah(async (req, res) => {
  const enfantId = req.body.enfantId ?? req.body.enfant;
  const role = String(req.body.role ?? "").trim();
  required({ enfantId, role }, ["enfantId", "role"]);
  // assertEnfant garantit que l'auteur (crèche, parent lié, admin) a bien accès
  // au dossier avant de partager ce dernier avec une autre personne.
  const enfant = await assertEnfant(req.user, enfantId);
  const source = isAdmin(req.user) ? "admin" : req.user.role;
  const email = String(req.body.email ?? "").trim().toLowerCase();
  const user = req.body.userId
    ? await prisma.user.findUnique({ where: { id: req.body.userId } })
    : email
      ? await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } })
      : null;

  if (!user) {
    // Pas de compte : on prépare une invitation nominative. Le parent ou le médecin
    // pourra s'inscrire avec cette adresse et sera automatiquement lié au dossier.
    if (!email) fail(404, "Utilisateur introuvable (e-mail ou identifiant)");
    if (!INVITABLE_ROLES.includes(role)) {
      fail(400, "Ce rôle doit être créé par l'administrateur. Seuls un parent ou un médecin peuvent être invités par e-mail.");
    }
    const token = crypto.randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 864e5);
    const invitation = await prisma.liaisonInvitation.upsert({
      where: { enfantId_email_role: { enfantId, email, role } },
      update: { token, statut: "en_attente", expiresAt, acceptedAt: null, createdById: req.user.id },
      create: { enfantId, email, role, token, expiresAt, createdById: req.user.id },
    });
    const etablissement = enfant.etablissementId ? await prisma.etablissement.findUnique({ where: { id: enfant.etablissementId }, select: { nom: true } }) : null;
    const link = await inviteLink(email, token);
    let emailSent = false;
    try {
      const envoi = await sendEmail(
        email,
        `Invitation à rejoindre le dossier de ${enfant.prenom}`,
        invitationHtml({ enfantNom: fullName(enfant), etablissementNom: etablissement?.nom, role, link }),
      );
      // En mode QA, la boîte d'envoi fichier est la preuve que l'e-mail a bien
      // été produit. Hors QA, un fournisseur réellement configuré est requis.
      emailSent = envoi !== false && (!emailService.isMock() || Boolean(process.env.QA_EMAIL_OUTBOX));
    } catch (err) {
      console.error("Invitation liaison : envoi e-mail impossible", err?.message ?? err);
    }
    return ok(res, { id: invitation.id, invitation: true, email, role, expiresAt, emailSent, lien: link }, 201);
  }

  // Lier le compte d'une crèche à un enfant doit aussi rattacher le dossier à
  // son établissement, sinon la crèche ne le voit pas dans son périmètre.
  // On valide avant l'écriture pour ne pas créer une liaison inutile en cas de
  // conflit entre deux crèches.
  if (role === "creche" && user.role === "creche") {
    if (!user.etablissementId) fail(400, "Ce compte crèche n'est rattaché à aucun établissement");
    if (enfant.etablissementId && enfant.etablissementId !== user.etablissementId) {
      fail(409, "Cet enfant est déjà rattaché à une autre crèche");
    }
  }
  const lien = await prisma.liaison.upsert({
    where: { enfantId_userId: { enfantId, userId: user.id } },
    update: { role },
    create: { enfantId, userId: user.id, role, source },
  });
  if (role === "creche" && user.role === "creche" && !enfant.etablissementId) {
    await prisma.enfant.update({ where: { id: enfantId }, data: { etablissementId: user.etablissementId } });
  }
  await prisma.liaisonInvitation.updateMany({
    where: { enfantId, email: { equals: user.email, mode: "insensitive" }, role, statut: "en_attente" },
    data: { statut: "acceptee", acceptedAt: new Date() },
  });
  ok(res, lien, 201);
}));
router.delete("/liaisons/invitations/:invitationId", auth(), roles("creche"), ah(async (req, res) => {
  const inv = await prisma.liaisonInvitation.findUnique({ where: { id: req.params.invitationId } });
  if (!inv) fail(404, "Invitation introuvable");
  await assertEnfant(req.user, inv.enfantId);
  await prisma.liaisonInvitation.delete({ where: { id: inv.id } });
  ok(res, { supprime: true });
}));
router.delete("/liaisons/:liaisonId", auth(), roles("creche"), ah(async (req, res) => {
  const l = await prisma.liaison.findUnique({ where: { id: req.params.liaisonId } });
  if (!l) fail(404, "Liaison introuvable");
  await assertEnfant(req.user, l.enfantId);
  await prisma.liaison.delete({ where: { id: l.id } });
  ok(res, { supprime: true });
}));

export default router;
