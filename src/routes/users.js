import express from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import { prisma, ok, fail, ah, required, auth, roles, publicUser, isAdmin, fullName } from '../lib/core.js';
import { signFile, sendEmail, emailService } from '../lib/services.js';
import { persistUpload } from '../lib/file-store.js';
import { departementFromPostal, distanceKm, geocodeAddress, REGIONS_PAR_DEPARTEMENT, regionEffective, sameRegion, regionFromPostal } from '../lib/geo.js';
import { missionTerminee, missionTermineeLabel, missionsTermineesCount, missionsTermineesRsai } from '../lib/missions.js';

const router = express.Router();

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');

const upload = multer({
  storage: multer.diskStorage({ destination: UPLOAD_DIR, filename: (_r, f, cb) => cb(null, crypto.randomUUID() + path.extname(f.originalname)) }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_r, f, cb) => cb(null, /image\/(jpeg|png|webp)/.test(f.mimetype)),
});

/** Champs de fiche professionnelle (RSAI notamment) acceptés depuis les formulaires. */
const FICHE_PRO = ["adresse", "codePostal", "ville", "departement", "region", "secteur", "latitude", "longitude", "presentation", "experienceAnnees", "langues", "disponibilites"];
function pickFichePro(body) {
  const out = {};
  for (const k of FICHE_PRO) {
    if (body?.[k] === undefined) continue;
    if (k === "langues") {
      out[k] = Array.isArray(body[k]) ? body[k].map(String).filter(Boolean) : String(body[k]).split(",").map((s) => s.trim()).filter(Boolean);
    } else if (k === "experienceAnnees") {
      out[k] = body[k] === "" || body[k] == null ? null : Number(body[k]);
    } else if (k === "latitude" || k === "longitude") {
      out[k] = body[k] === "" || body[k] == null ? null : Number(body[k]);
    } else {
      out[k] = body[k] === "" ? null : body[k];
    }
  }
  if (out.codePostal && !out.departement) out.departement = departementFromPostal(out.codePostal) || null;
  if (out.departement) {
    out.departement = String(out.departement).trim() || null;
    const region = REGIONS_PAR_DEPARTEMENT[out.departement];
    if (!out.region && region) out.region = region;
  }
  if (out.codePostal && !out.region) out.region = regionFromPostal(out.codePostal);
  return out;
}

// ---------- /users ----------
router.get("/users", auth(), roles(), ah(async (req, res) => {
  const where = req.query.role ? { role: String(req.query.role) } : {};
  const u = await prisma.user.findMany({ where, orderBy: { createdAt: "desc" }, include: { etablissement: { select: { id: true, nom: true } }, groupe: { select: { id: true, nom: true } } } });
  ok(res, u.map(publicUser));
}));

async function assertGroupe(groupeId) {
  if (!groupeId) return;
  const groupe = await prisma.groupe.findUnique({ where: { id: groupeId }, select: { id: true } });
  if (!groupe) fail(404, "Groupe territorial introuvable");
}

router.post("/users", auth(), roles(), ah(async (req, res) => {
  required(req.body, ["email", "role"]);
  { const { DEV, isDev } = await import('../lib/core.js'); if ((DEV.includes(req.body.role) || req.body.role === "superadmin") && !isDev(req.user)) fail(403, "Seul un développeur peut créer un compte développeur ou superadmin"); }
  const ROLE_SET = ["parent", "medecin", "creche", "rsai", "directeur", "admin", "superadmin", "developpeur"];
  if (!ROLE_SET.includes(req.body.role)) fail(400, "Rôle invalide");
  const { password, motDePasse, ...d } = req.body;
  if (d.role === "creche" && !d.etablissementId) fail(400, "Un compte crèche doit être rattaché à un établissement");
  if (d.role === "directeur" && !d.groupeId) fail(400, "Un directeur territorial doit être rattaché à un groupe");
  if (d.etablissementId) {
    const etablissement = await prisma.etablissement.findUnique({ where: { id: d.etablissementId }, select: { id: true } });
    if (!etablissement) fail(404, "Établissement introuvable");
  }
  await assertGroupe(d.groupeId);
  const pro = pickFichePro(d);
  if (pro.adresse && pro.latitude == null) {
    Object.assign(pro, Object.fromEntries(Object.entries(await geocodeAddress([pro.adresse, pro.codePostal, pro.ville].filter(Boolean).join(" "))).filter(([, v]) => v != null)));
  }
  const pwd = password || motDePasse || crypto.randomBytes(6).toString("base64url");
  const u = await prisma.user.create({
    data: {
      email: d.email, role: d.role, prenom: d.prenom ?? "", nom: d.nom ?? "", telephone: d.telephone,
      etablissementId: d.etablissementId || null, groupeId: d.groupeId || null, referente: !!d.referente,
      specialite: d.specialite, rpps: d.rpps, qualification: d.qualification,
      ...pro,
      motDePasseHash: await bcrypt.hash(pwd, 10),
    },
    include: { etablissement: { select: { id: true, nom: true } }, groupe: { select: { id: true, nom: true } } },
  });

  // Envoi des identifiants au nouvel utilisateur. L'échec d'envoi ne doit pas
  // annuler la création, mais il est remonté à l'administrateur.
  let emailEnvoye = false;
  let emailErreur = null;
  let emailSimule = false;
  try {
    emailEnvoye = (await sendEmail(u.email, "Votre compte Kids'Med IA a été créé", "auth-account-created", {
      prenom: u.prenom,
      nom: u.nom,
      email: u.email,
      role: u.role,
      temporaryPassword: pwd,
    })) !== false;
    emailSimule = emailService.isMock();
  } catch (err) {
    emailErreur = err?.message ?? "Envoi de l'e-mail impossible";
    console.error("Erreur lors de l'envoi des identifiants :", emailErreur);
  }

  ok(res, {
    ...publicUser(u),
    motDePasseTemporaire: password || motDePasse ? undefined : pwd,
    emailEnvoye,
    emailSimule,
    ...(emailErreur ? { emailErreur } : {}),
  }, 201);
}));

router.put("/auth/me", auth(), ah(async (req, res) => {
  const { prenom, nom, telephone } = req.body;
  ok(res, publicUser(await prisma.user.update({ where: { id: req.user.id }, data: { prenom, nom, telephone } })));
}));
router.get("/users/profile", auth(), ah(async (req, res) => ok(res, publicUser(req.user))));
router.put("/users/profile", auth(), ah(async (req, res) => {
  const { prenom, nom, telephone, specialite, adresseCabinet, qualification } = req.body;
  const pro = pickFichePro(req.body);
  if (pro.adresse && pro.latitude == null) {
    Object.assign(pro, Object.fromEntries(Object.entries(await geocodeAddress([pro.adresse, pro.codePostal, pro.ville].filter(Boolean).join(" "))).filter(([, v]) => v != null)));
  }
  ok(res, publicUser(await prisma.user.update({ where: { id: req.user.id }, data: { prenom, nom, telephone, specialite, adresseCabinet, qualification, ...pro } })));
}));

router.get("/users/export-data", auth(), ah(async (req, res) => {
  const id = req.user.id;
  const [messages, notifications, liaisons, logs] = await Promise.all([
    prisma.message.findMany({ where: { OR: [{ expediteurId: id }, { destinataireId: id }] } }),
    prisma.notification.findMany({ where: { userId: id } }),
    prisma.liaison.findMany({ where: { userId: id }, include: { enfant: true } }),
    prisma.logSecurite.findMany({ where: { userId: id } }),
  ]);
  ok(res, { profil: publicUser(req.user), messages, notifications, liaisons, logs, exporteLe: new Date() });
}));

router.post("/enfants/:enfantId/photo", auth(), upload.single("photo"), ah(async (req, res) => {
  if (!req.file) fail(400, "Champs manquants : photo (jpg/png/webp ≤ 2 Mo)");
  const { assertEnfant } = await import('../lib/access.js');
  await assertEnfant(req.user, req.params.enfantId);
  await persistUpload(req.file);
  const photoUrl = signFile(req.file.filename, 3600 * 24 * 365);
  await prisma.enfant.update({ where: { id: req.params.enfantId }, data: { photoUrl } });
  ok(res, { photoUrl });
}));

router.post("/users/me/avatar", auth(), upload.single("photo"), ah(async (req, res) => {
  if (!req.file) fail(400, "Champs manquants : photo (jpg/png/webp ≤ 2 Mo)");
  await persistUpload(req.file);
  const avatarUrl = signFile(req.file.filename, 3600 * 24 * 365);
  await prisma.user.update({ where: { id: req.user.id }, data: { avatarUrl } });
  ok(res, { avatarUrl });
}));
router.delete("/users/me/avatar", auth(), ah(async (req, res) => {
  await prisma.user.update({ where: { id: req.user.id }, data: { avatarUrl: null } });
  ok(res, { avatarUrl: null });
}));

router.put("/users/:userId/profile", auth(), roles(), ah(async (req, res) => {
  const target = await guardTarget(req);
  const { password, motDePasseHash, id, ...data } = req.body;
  if (data.groupeId !== undefined) {
    if (data.groupeId) await assertGroupe(data.groupeId);
    else data.groupeId = null;
  }
  const futurRole = data.role ?? target.role;
  const futurGroupe = data.groupeId !== undefined ? data.groupeId : target.groupeId;
  if (futurRole === "directeur" && !futurGroupe) fail(400, "Un directeur territorial doit être rattaché à un groupe");
  if (data.referente !== undefined) data.referente = !!data.referente;
  const pro = pickFichePro(data);
  if (pro.adresse && pro.latitude == null) {
    Object.assign(pro, Object.fromEntries(Object.entries(await geocodeAddress([pro.adresse, pro.codePostal, pro.ville].filter(Boolean).join(" "))).filter(([, v]) => v != null)));
  }
  Object.assign(data, pro);
  if (password) data.motDePasseHash = await bcrypt.hash(password, 10);
  ok(res, publicUser(await prisma.user.update({
    where: { id: req.params.userId },
    data,
    include: { etablissement: { select: { id: true, nom: true } }, groupe: { select: { id: true, nom: true } } },
  })));
}));

/** Alias REST utilisé par les formulaires génériques (PUT /users/:id). */
router.put("/users/:userId", auth(), roles(), ah(async (req, res) => {
  const target = await guardTarget(req);
  const { password, motDePasseHash, id, ...data } = req.body;
  if (data.groupeId !== undefined) {
    if (data.groupeId) await assertGroupe(data.groupeId);
    else data.groupeId = null;
  }
  const futurRole = data.role ?? target.role;
  const futurGroupe = data.groupeId !== undefined ? data.groupeId : target.groupeId;
  if (futurRole === "directeur" && !futurGroupe) fail(400, "Un directeur territorial doit être rattaché à un groupe");
  if (data.referente !== undefined) data.referente = !!data.referente;
  const pro = pickFichePro(data);
  if (pro.adresse && pro.latitude == null) {
    Object.assign(pro, Object.fromEntries(Object.entries(await geocodeAddress([pro.adresse, pro.codePostal, pro.ville].filter(Boolean).join(" "))).filter(([, v]) => v != null)));
  }
  Object.assign(data, pro);
  if (password) data.motDePasseHash = await bcrypt.hash(password, 10);
  ok(res, publicUser(await prisma.user.update({
    where: { id: req.params.userId },
    data,
    include: { etablissement: { select: { id: true, nom: true } }, groupe: { select: { id: true, nom: true } } },
  })));
}));

/** Bascule l'étoile « référente de secteur » d'une RSAI (administration uniquement). */
router.patch("/users/:userId/referente", auth(), roles(), ah(async (req, res) => {
  const target = await guardTarget(req);
  if (target.role !== "rsai") fail(400, "Seule une RSAI peut être désignée référente");
  const referente = req.body?.referente !== undefined ? !!req.body.referente : !target.referente;
  ok(res, publicUser(await prisma.user.update({ where: { id: target.id }, data: { referente } })));
}));
// Seul un développeur peut modifier un compte développeur ; personne ne se suspend soi-même.
async function guardTarget(req) {
  const t = await prisma.user.findUnique({ where: { id: req.params.userId } });
  if (!t) fail(404, "Utilisateur introuvable");
  const { DEV, isDev } = await import('../lib/core.js');
  if (DEV.includes(t.role) && !isDev(req.user)) fail(403, "Seul un développeur peut modifier ce compte");
  if (req.body?.role && DEV.includes(req.body.role) && !isDev(req.user)) fail(403, "Seul un développeur peut attribuer ce rôle");
  return t;
}
router.post("/users/:userId/reset-password", auth(), roles(), ah(async (req, res) => {
  const t = await guardTarget(req);
  const pwd = crypto.randomBytes(6).toString("base64url");
  await prisma.user.update({ where: { id: t.id }, data: { motDePasseHash: await bcrypt.hash(pwd, 10) } });
  const { sendEmail, emailService } = await import('../lib/services.js');
  let emailEnvoye = false;
  let emailErreur = null;
  try {
    emailEnvoye = (await sendEmail(t.email, "Votre nouveau mot de passe Kids'Med", "mot-de-passe-oublie", {
      prenom: t.prenom,
      nom: t.nom,
      temporaryPassword: pwd,
    })) !== false;
  } catch (err) {
    emailErreur = err?.message ?? "Envoi impossible";
    console.error("Erreur lors de l'envoi de l'email de réinitialisation:", err);
  }
  const emailSimule = emailService.isMock();
  // Ne jamais annoncer « envoyé » si l'e-mail ne l'est pas : l'administrateur doit
  // pouvoir transmettre le mot de passe temporaire lui-même.
  // Le mot de passe est toujours renvoyé à l'administrateur qui a déclenché la
  // réinitialisation : certains serveurs destinataires bloquent nos e-mails (DNSBL),
  // et sans cette valeur le compte deviendrait inaccessible.
  ok(res, {
    envoye: emailEnvoye && !emailSimule,
    emailSimule,
    emailErreur,
    motDePasseTemporaire: pwd,
  });
}));
router.patch("/users/:userId/status", auth(), roles(), ah(async (req, res) => {
  await guardTarget(req);
  if (req.params.userId === req.user.id) fail(400, "Vous ne pouvez pas suspendre votre propre compte");
  const actif = req.body.actif ?? req.body.statut === "actif";
  ok(res, publicUser(await prisma.user.update({ where: { id: req.params.userId }, data: { actif: !!actif } })));
}));
router.delete("/users/:userId", auth(), roles(), ah(async (req, res) => {
  await guardTarget(req);
  if (req.params.userId === req.user.id) fail(400, "Vous ne pouvez pas supprimer votre propre compte");
  await prisma.user.delete({ where: { id: req.params.userId } });
  ok(res, { supprime: true });
}));

// ---------- Annuaire médecins ----------
async function avisStats(cibleType, ids) {
  const g = await prisma.avis.groupBy({ by: ["cibleId"], where: { cibleType, cibleId: { in: ids } }, _avg: { note: true }, _count: true });
  return new Map(g.map((x) => [x.cibleId, { noteMoyenne: +(x._avg.note ?? 0).toFixed(1), nbAvis: x._count }]));
}

router.get("/medecins", auth(), ah(async (_req, res) => {
  const m = await prisma.user.findMany({ where: { role: "medecin", actif: true }, orderBy: { nom: "asc" } });
  ok(res, m.map((u) => ({ ...publicUser(u), tel: u.telephone })));
}));
router.get("/medecins/:medecinId", auth(), ah(async (req, res) => {
  const u = await prisma.user.findFirst({ where: { id: req.params.medecinId, role: "medecin" } });
  if (!u) fail(404, "Médecin introuvable");
  const liaisons = await prisma.liaison.findMany({ where: { userId: u.id }, include: { enfant: true } });
  const ordonnancesRecentes = await prisma.ordonnance.findMany({ where: { medecinId: u.id }, include: { enfant: { select: { id: true, prenom: true, nom: true } } }, orderBy: { date: "desc" }, take: 20 });
  ok(res, { ...publicUser(u), enfantsSuivis: liaisons.map((l) => ({ id: l.enfant.id, prenom: l.enfant.prenom, nom: l.enfant.nom, pai: l.enfant.pai })), ordonnancesRecentes, historiqueLiaisons: liaisons });
}));
router.get("/medecins/:medecinId/stats", auth(), ah(async (req, res) => {
  const id = req.params.medecinId;
  const debutMois = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const [patients, ordonnancesMois, consultationsMois, ordos, rdvs] = await Promise.all([
    prisma.liaison.count({ where: { userId: id } }),
    prisma.ordonnance.count({ where: { medecinId: id, date: { gte: debutMois } } }),
    prisma.rendezVous.count({ where: { medecinId: id, date: { gte: debutMois } } }),
    prisma.ordonnance.findMany({ where: { medecinId: id, date: { gte: new Date(Date.now() - 365 * 864e5) } }, select: { date: true } }),
    prisma.rendezVous.findMany({ where: { medecinId: id, date: { gte: new Date(Date.now() - 365 * 864e5) } }, select: { date: true } }),
  ]);
  const M = ["Jan", "Fév", "Mar", "Avr", "Mai", "Juin", "Juil", "Août", "Sep", "Oct", "Nov", "Déc"];
  const parMois = M.map((mois, i) => ({ mois, ordonnances: ordos.filter((o) => o.date.getMonth() === i).length, consultations: rdvs.filter((o) => o.date.getMonth() === i).length }));
  ok(res, { patients, ordonnancesMois, consultationsMois, parMois });
}));
router.get("/rendez-vous/medecin/:medecinId", auth(), ah(async (req, res) => {
  const d = req.query.date ? new Date(String(req.query.date)) : new Date();
  const start = new Date(d.toDateString()), end = new Date(start.getTime() + 864e5);
  const r = await prisma.rendezVous.findMany({ where: { medecinId: req.params.medecinId, date: { gte: start, lt: end } }, orderBy: { date: "asc" } });
  const enfants = await prisma.enfant.findMany({ where: { id: { in: r.map((x) => x.enfantId) } }, include: { etablissement: true } });
  ok(res, r.map((x) => { const e = enfants.find((y) => y.id === x.enfantId); return { ...x, heure: x.date.toTimeString().slice(0, 5), enfant: e && { prenom: e.prenom, nom: e.nom }, etablissement: e?.etablissement?.nom }; }));
}));
router.post("/rendez-vous", auth(), roles("medecin", "creche"), ah(async (req, res) => {
  required(req.body, ["enfantId", "date"]);
  ok(res, await prisma.rendezVous.create({ data: { medecinId: req.body.medecinId ?? req.user.id, enfantId: req.body.enfantId, date: new Date(req.body.date), motif: req.body.motif } }), 201);
}));

// ---------- Annuaire RSAI ----------
async function listeRsais(req, options = {}) {
  const q = req.query;
  const now = new Date();
  const r = await prisma.user.findMany({
    where: { role: "rsai", actif: true },
    include: { affectations: { where: { statut: "active" }, include: { etablissement: { select: { id: true, nom: true } } } } },
  });
  const st = await avisStats("rsai", r.map((x) => x.id));

  // Une mission terminée = affectation commencée et finie (date de fin passée) ou marquée terminée.
  const terminees = await prisma.affectation.findMany({
    where: { statut: { not: "revoquee" }, dateDebut: { lte: now }, OR: [{ statut: "terminee" }, { dateFin: { not: null, lte: now } }] },
    select: { rsaiId: true, etablissementId: true },
  });
  const nbTerminees = new Map();
  for (const a of terminees) nbTerminees.set(a.rsaiId, (nbTerminees.get(a.rsaiId) ?? 0) + 1);

  const cibleId = req.user.role === "creche" ? req.user.etablissementId : (q.etablissementId ? String(q.etablissementId) : null);
  const cible = cibleId ? await prisma.etablissement.findUnique({ where: { id: cibleId } }) : null;
  const avecCible = options.proximite !== false && !!cible && cible.latitude != null && cible.longitude != null;
  const lat = q.lat != null ? Number(q.lat) : (avecCible ? cible.latitude : null);
  const lng = q.lng != null ? Number(q.lng) : (avecCible ? cible.longitude : null);

  // Avis déjà déposés par la crèche / l'utilisateur courant.
  const mesAvis = req.user.role === "creche"
    ? await prisma.avis.findMany({ where: { auteurId: req.user.id, cibleType: "rsai" }, select: { cibleId: true, note: true } })
    : [];
  const dejaNote = new Map(mesAvis.map((a) => [a.cibleId, a.note]));
  const missionsAvecCreche = new Set(
    cibleId ? terminees.filter((a) => a.etablissementId === cibleId).map((a) => a.rsaiId) : [],
  );

  let liste = r.map((u) => {
    const region = regionEffective(u);
    const distance = lat != null && lng != null && u.latitude != null && u.longitude != null
      ? distanceKm(lat, lng, u.latitude, u.longitude)
      : null;
    return {
      ...publicUser(u),
      tel: u.telephone,
      region,
      regionInconnue: !region,
      departement: u.departement || (u.codePostal ? departementFromPostal(u.codePostal) : null),
      missionEnCours: u.affectations.some((a) => new Date(a.dateDebut) <= now && (!a.dateFin || new Date(a.dateFin) >= now)),
      distanceKm: distance,
      memeRegion: cible ? sameRegion(cible, u) : null,
      etablissements: u.affectations.map((a) => a.etablissement.nom),
      missionsTerminees: nbTerminees.get(u.id) ?? 0,
      dejaNote: dejaNote.get(u.id) ?? null,
      peutNoter: !!cibleId && missionsAvecCreche.has(u.id),
      ...(st.get(u.id) ?? { noteMoyenne: 0, nbAvis: 0 }),
    };
  });

  // Pour une crèche : les RSAI de la même région d'abord, puis celles dont la
  // région n'est pas encore renseignée (fiches importées). Les RSAI connues dans
  // une autre région sont masquées. L'administration peut compléter les fiches.
  if (cibleId && regionEffective(cible)) {
    const memeRegion = liste.filter((x) => x.memeRegion);
    const regionInconnue = liste.filter((x) => !x.region);
    liste = [...memeRegion, ...regionInconnue];
  }
  liste.sort((a, b) => {
    if (a.distanceKm != null && b.distanceKm != null) return a.distanceKm - b.distanceKm;
    if (a.distanceKm != null) return -1;
    if (b.distanceKm != null) return 1;
    return fullName(a).localeCompare(fullName(b), "fr");
  });
  return liste;
}

router.get("/rsai", auth(), roles("creche", "medecin", "directeur", "rsai"), ah(async (req, res) => {
  ok(res, await listeRsais(req));
}));

/** Annuaire géolocalisé réservé à la crèche : RSAI de la même région, triées par distance. */
router.get("/rsai/alentours", auth(), roles("creche"), ah(async (req, res) => {
  const liste = await listeRsais(req, { proximite: true });
  ok(res, liste);
}));
router.get("/rsai/me/affectations", auth(), roles("rsai"), ah(async (req, res) => {
  const a = await prisma.affectation.findMany({ where: { rsaiId: req.user.id, statut: "active" }, include: { etablissement: true } });
  const counts = await prisma.enfant.groupBy({ by: ["etablissementId"], where: { etablissementId: { in: a.map((x) => x.etablissementId) } }, _count: true });
  ok(res, a.map((x) => ({
    ...x,
    etablissement: { id: x.etablissement.id, nom: x.etablissement.nom, adresse: x.etablissement.adresse, lat: x.etablissement.latitude, lng: x.etablissement.longitude, rayonM: x.etablissement.rayonMetres },
    horaires: x.jours.map((jour) => ({ jour, debut: x.debut, fin: x.fin })),
    enfants: counts.find((c) => c.etablissementId === x.etablissementId)?._count ?? 0,
  })));
}));
router.get("/rsai/:rsaiId", auth(), roles("creche", "medecin", "directeur", "rsai"), ah(async (req, res) => {
  const u = await prisma.user.findFirst({
    where: { id: req.params.rsaiId, role: "rsai" },
    include: { affectations: { include: { etablissement: true }, orderBy: { dateDebut: "desc" } } },
  });
  if (!u) fail(404, "RSAI introuvable");
  const avis = await prisma.avis.findMany({ where: { cibleType: "rsai", cibleId: u.id }, orderBy: { createdAt: "desc" } });
  const moy = avis.length ? +(avis.reduce((s, a) => s + a.note, 0) / avis.length).toFixed(1) : 0;
  const now = new Date();
  const region = regionEffective(u);
  const cible = req.user.role === "creche" && req.user.etablissementId
    ? await prisma.etablissement.findUnique({ where: { id: req.user.etablissementId } })
    : null;
  const peutNoter = cible ? !!(await missionTerminee(u.id, cible.id)) : false;
  const dejaNote = req.user.role === "creche"
    ? await prisma.avis.findUnique({ where: { auteurId_cibleType_cibleId: { auteurId: req.user.id, cibleType: "rsai", cibleId: u.id } } })
    : null;
  ok(res, {
    ...publicUser(u),
    region,
    departement: u.departement || departementFromPostal(u.codePostal) || null,
    missionEnCours: u.affectations.some((a) => a.statut === "active" && new Date(a.dateDebut) <= now && (!a.dateFin || new Date(a.dateFin) >= now)),
    noteMoyenne: moy,
    nbAvis: avis.length,
    missionsTerminees: await missionsTermineesRsai(u.id),
    missionsTermineesAvecCreche: cible ? await missionsTermineesCount(u.id, cible.id) : 0,
    peutNoter,
    dejaNote: dejaNote?.note ?? null,
    distanceKm: cible && cible.latitude != null && cible.longitude != null && u.latitude != null && u.longitude != null
      ? distanceKm(cible.latitude, cible.longitude, u.latitude, u.longitude)
      : null,
    affectations: u.affectations.map((a) => ({
      ...a,
      terminee: a.statut === "terminee" || (a.dateFin != null && new Date(a.dateFin) <= now),
      creche: {
        id: a.etablissement.id,
        nom: a.etablissement.nom,
        ville: a.etablissement.ville,
        region: regionEffective(a.etablissement),
        adresse: a.etablissement.adresse,
      },
    })),
    avis: avis.map((a) => ({ ...a, auteur: { nom: a.auteurNom } })),
  });
}));
router.post("/rsai/:rsaiId/avis", auth(), roles("creche"), ah(async (req, res) => {
  if (req.user.role !== "creche") fail(403, "Seule une crèche peut noter une RSAI");
  const note = Number(req.body.note);
  if (!(note >= 1 && note <= 5)) fail(400, "La note doit être comprise entre 1 et 5");
  const rsai = await prisma.user.findFirst({ where: { id: req.params.rsaiId, role: "rsai" } });
  if (!rsai) fail(404, "RSAI introuvable");
  if (!req.user.etablissementId) fail(400, "Votre compte n'est rattaché à aucun établissement");
  // Un avis n'a de sens qu'après une mission réellement effectuée puis terminée.
  if (!(await missionTerminee(rsai.id, req.user.etablissementId))) {
    fail(403, missionTermineeLabel, { motif: "mission_non_terminee" });
  }
  const key = { auteurId_cibleType_cibleId: { auteurId: req.user.id, cibleType: "rsai", cibleId: rsai.id } };
  await prisma.avis.upsert({ where: key, update: { note, commentaire: req.body.commentaire },
    create: { auteurId: req.user.id, auteurNom: fullName(req.user), auteurRole: req.user.role, cibleType: "rsai", cibleId: rsai.id, cibleNom: fullName(rsai), note, commentaire: req.body.commentaire } });
  const st = (await avisStats("rsai", [rsai.id])).get(rsai.id);
  ok(res, st, 201);
}));

// ---------- Parents ----------
router.get("/parents/me/enfants", auth(), ah(async (req, res) => {
  const l = await prisma.liaison.findMany({ where: { userId: req.user.id }, include: { enfant: { include: { etablissement: { select: { id: true, nom: true } } } } } });
  const today = new Date(new Date().toDateString());
  const out = [];
  for (const { enfant } of l) {
    const t = await prisma.transmission.findMany({ where: { enfantId: enfant.id, createdAt: { gte: today } }, orderBy: { createdAt: "desc" } });
    const pres = await prisma.presence.findFirst({ where: { enfantId: enfant.id, date: { gte: today } } });
    out.push({ ...enfant, aujourdhui: { present: pres?.present ?? false, humeur: t.find((x) => x.humeur)?.humeur ?? null, repas: t.find((x) => x.type === "repas")?.contenu ?? null, sieste: t.find((x) => x.type === "sieste")?.contenu ?? null } });
  }
  ok(res, out);
}));
router.get("/parents/me/transmissions", auth(), ah(async (req, res) => {
  const ids = (await prisma.liaison.findMany({ where: { userId: req.user.id } })).map((l) => l.enfantId);
  const d = req.query.date ? new Date(String(req.query.date)) : new Date();
  const start = new Date(d.toDateString());
  ok(res, await prisma.transmission.findMany({ where: { enfantId: { in: ids }, createdAt: { gte: start, lt: new Date(start.getTime() + 864e5) } }, include: { enfant: { select: { id: true, prenom: true } } }, orderBy: { createdAt: "desc" } }));
}));
router.get("/parents/me/alertes", auth(), ah(async (req, res) => {
  const ids = (await prisma.liaison.findMany({ where: { userId: req.user.id } })).map((l) => l.enfantId);
  const d = await prisma.diagnostic.findMany({ where: { enfantId: { in: ids }, niveauRisque: { in: ["moyen", "eleve"] } }, include: { enfant: { select: { prenom: true } } }, orderBy: { createdAt: "desc" }, take: 50 });
  const a = await prisma.alerteSymptome.findMany({ where: { enfantId: { in: ids } }, orderBy: { createdAt: "desc" }, take: 50 });
  const enf = await prisma.enfant.findMany({ where: { id: { in: ids } }, select: { id: true, prenom: true } });
  ok(res, [
    ...d.map((x) => ({ id: x.id, enfant: x.enfant, niveau: x.niveauRisque, message: x.diagnosticSuggere ?? "Analyse IA", createdAt: x.createdAt, lu: false })),
    ...a.map((x) => ({ id: x.id, enfant: enf.find((e) => e.id === x.enfantId), niveau: x.gravite === "elevee" ? "eleve" : x.gravite === "moyenne" ? "moyen" : "faible", message: x.symptome, createdAt: x.createdAt, lu: false })),
  ].sort((x, y) => +y.createdAt - +x.createdAt));
}));

export default router;
export { isAdmin };
