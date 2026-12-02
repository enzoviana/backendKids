// Sécurité d'accès, logs, RGPD, console développeur, tickets, santé.
import express from 'express';
import { execFile } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { prisma, ok, fail, ah, required, auth, roles, isDev, isAdmin, notify, adminIds, logSecu, fullName } from '../lib/core.js';
import { verifierAcces, canAccessEnfant } from '../lib/access.js';
import { rememberGeo } from '../lib/geo-session.js';
import { DEFAULT_SECURITE, effectiveSecurity, getGlobalSecurity, normalizePlages } from '../lib/security-defaults.js';
import { snapshot, metrics,  verifyFile } from '../lib/services.js';
import { readStoredFile } from '../lib/file-store.js';

const router = express.Router();
// Le backend est un module ES : `__dirname` n'existe pas nativement.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');

const devOnly = (req, _res, next) => (isDev(req.user) ? next() : next(Object.assign(new Error("Réservé au rôle développeur"), { status: 403 })));
const userSel = { select: { id: true, prenom: true, nom: true, role: true, email: true } };

// ---------- Configuration fournisseurs (développeur) ----------
import * as svc from '../lib/services.js';

/** Normalise et valide les valeurs sensibles avant enregistrement. */
const EMAIL_PROVIDERS = new Set(["auto", "smtp", "sendgrid"]);
const BOOLEAN_KEYS = new Set(["SMTP_SECURE", "SMTP_TLS_REJECT_UNAUTHORIZED", "EMAIL_MOCK_MODE"]);
// Liens publics de téléchargement de l'application mobile (QR codes du site).
const MOBILE_URL_KEYS = new Set(["MOBILE_ANDROID_APK_URL", "MOBILE_IOS_TESTFLIGHT_URL"]);
function normalizeConfigValue(key, value) {
  // Valeur vide = retour à la variable d'environnement (ou à la valeur par défaut).
  if (value === "") return "";
  if (MOBILE_URL_KEYS.has(key)) {
    const v = value.trim();
    if (v.startsWith("/")) return v; // fichier servi par le site (ex. /downloads/kidsmed.apk)
    if (!/^https?:\/\/[^\s]+$/i.test(v)) {
      fail(400, `${key} doit être une URL http(s) complète ou un chemin du site commençant par /`);
    }
    return v;
  }
  if (key === "EMAIL_PROVIDER") {
    const v = value.toLowerCase();
    if (!EMAIL_PROVIDERS.has(v)) fail(400, `EMAIL_PROVIDER invalide : « ${value} » (auto, smtp ou sendgrid attendu)`);
    return v;
  }
  if (key === "SMTP_PORT") {
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(400, `SMTP_PORT invalide : « ${value} »`);
    return String(port);
  }
  if (BOOLEAN_KEYS.has(key)) {
    const v = value.toLowerCase();
    if (v !== "true" && v !== "false") fail(400, `${key} doit valoir true ou false`);
    return v;
  }
  return value;
}

router.get("/developer/config", auth(), devOnly, ah(async (_req, res) => {
  const out = {};
  for (const k of svc.CONFIG_KEYS) {
    const v = await svc.cfg(k);
    out[k] = svc.SECRET_KEYS.includes(k) ? svc.maskSecret(v) : v ?? "";
  }
  // Variables d'infrastructure, affichées en lecture seule dans la console.
  out._lectureSeule = svc.READONLY_KEYS.map((key) => ({
    key,
    configure: !!process.env[key],
  }));
  // Origine de chaque valeur : base (console), environnement ou défaut.
  out._sources = Object.fromEntries(svc.CONFIG_KEYS.map((key) => [key, svc.cfgSource(key)]));
  ok(res, out);
}));
router.put("/developer/config", auth(), devOnly, ah(async (req, res) => {
  const enregistrees = [];
  for (const k of svc.CONFIG_KEYS) {
    const raw = req.body?.[k];
    if (typeof raw !== "string") continue;
    // Une clé secrète laissée vide est conservée (elle n'est jamais réaffichée en clair).
    if (svc.SECRET_KEYS.includes(k) && !raw.trim()) continue;
    const value = normalizeConfigValue(k, raw.trim());
    await prisma.configEntry.upsert({ where: { key: k }, create: { key: k, value }, update: { value } });
    enregistrees.push(k);
  }
  await svc.clearConfigCache();
  await logSecu(req, "config_modifiee", { autorise: true });
  ok(res, { enregistre: true, cles: enregistrees });
}));

// ---------- Liens de téléchargement de l'application mobile (public) ----------
// Utilisé par le site (QR codes Android / iPhone) sans session : seules les deux
// URL publiques et la version sont exposées, jamais le reste de la configuration.
router.get("/public/app-links", ah(async (_req, res) => {
  const android = String(await svc.cfg("MOBILE_ANDROID_APK_URL", "")).trim();
  const ios = String(await svc.cfg("MOBILE_IOS_TESTFLIGHT_URL", "")).trim();
  const version = String(await svc.cfg("MOBILE_APP_VERSION", "")).trim();
  ok(res, {
    android: { url: android, configure: !!android },
    ios: { url: ios, configure: !!ios },
    version,
  });
}));
router.get("/developer/config/email/diagnostic", auth(), devOnly, ah(async (_req, res) => {
  ok(res, await svc.emailService.diagnostic());
}));router.post("/developer/config/test", auth(), devOnly, ah(async (req, res) => {
  required(req.body, ["canal", "destinataire"]);
  if (req.body.canal === "sms") {
    const r = await svc.sendSms(req.body.destinataire, "Kids'Med : test d'envoi SMS réussi.");
    return ok(res, { envoye: true, ...r });
  }
  const html = `<p>Test d'envoi Kids'Med IA réussi le ${new Date().toLocaleString("fr-FR")}.</p>`;
  const envoye = await svc.sendEmail(req.body.destinataire, "Test Kids'Med IA", html);
  const diagnostic = await svc.emailService.diagnostic();
  ok(res, {
    envoye: envoye !== false && !diagnostic.simule,
    simule: diagnostic.simule,
    mode: diagnostic.mode,
    diagnostic,
    ...(envoye === false ? { erreur: "Envoi refusé par le fournisseur — consultez les logs du serveur." } : {}),
  });
}));

// ---------- Paiement Stripe (administration) ----------
// L'administration ne peut gérer que la clé secrète Stripe : la clé publique et
// le secret de signature du webhook restent dans la console développeur.

/** Décrit la clé secrète sans jamais la révéler. */
function stripeKeyInfo(key) {
  return {
    configuree: !!key,
    cleMasquee: key ? svc.maskSecret(key) : "",
    mode: key.startsWith("sk_live_") || key.startsWith("rk_live_") ? "live"
      : key.startsWith("sk_test_") || key.startsWith("rk_test_") ? "test"
      : key ? "inconnu" : "absent",
    source: svc.cfgSource("STRIPE_SECRET_KEY"),
  };
}

router.get("/admin/paiement/stripe", auth(), roles("admin"), ah(async (_req, res) => {
  ok(res, stripeKeyInfo(await svc.cfg("STRIPE_SECRET_KEY", "")));
}));

router.put("/admin/paiement/stripe", auth(), roles("admin"), ah(async (req, res) => {
  const cle = typeof req.body?.cle === "string" ? req.body.cle.trim() : "";
  // Une clé secrète Stripe commence par sk_live_/sk_test_ (ou rk_ pour une clé
  // restreinte) et ne contient que des caractères alphanumériques.
  if (!cle) fail(400, "Renseignez la clé secrète Stripe.");
  if (!/^(sk|rk)_(live|test)_[A-Za-z0-9]{10,}$/.test(cle)) {
    fail(400, "Clé secrète Stripe invalide : elle doit commencer par sk_live_ ou sk_test_.");
  }
  await prisma.configEntry.upsert({
    where: { key: "STRIPE_SECRET_KEY" },
    create: { key: "STRIPE_SECRET_KEY", value: cle },
    update: { value: cle },
  });
  await svc.clearConfigCache();
  await logSecu(req, "config_modifiee", { autorise: true, motif: "Clé secrète Stripe mise à jour" });
  ok(res, { enregistre: true, ...stripeKeyInfo(cle) });
}));

// ---------- Santé ----------
router.get("/health", ah(async (_req, res) => {
  let db = "up";
  try { await prisma.$queryRaw`SELECT 1`; } catch { db = "down"; }
  res.json({ success: true, status: db === "up" ? "ok" : "degraded", database: db, uptime: Math.round(process.uptime()), timestamp: new Date() });
}));

// ---------- Fichiers signés ----------
router.get("/fichiers/:name", async (req, res, next) => {
  try {
    const name = path.basename(req.params.name);
    if (!verifyFile(name, req.query.exp, req.query.sig)) return res.status(403).json({ success: false, error: "Lien expiré ou invalide" });
    const stored = await readStoredFile(name);
    if (!stored) return res.status(404).json({ success: false, error: "Fichier introuvable" });
    res.setHeader("Content-Disposition", `inline; filename="${name.replace(/"/g, "")}"`);
    if (stored.buffer) {
      res.setHeader("Content-Type", stored.mimeType ?? "application/octet-stream");
      return res.send(stored.buffer);
    }
    res.sendFile(stored.path);
  } catch (err) {
    next(err);
  }
});

// ---------- Règles d'accès ----------
router.get("/securite/regles-acces", auth(), roles(), ah(async (_req, res) => {
  const [r, etabs] = await Promise.all([
    prisma.reglesAcces.findUnique({ where: { id: "global" } }),
    prisma.etablissement.findMany({ orderBy: { nom: "asc" } }),
  ]);
  const defauts = await getGlobalSecurity(prisma);
  ok(res, {
    defauts,
    etablissements: etabs.map((e) => ({
      id: e.id,
      nom: e.nom,
      ville: e.ville,
      adresse: e.adresse,
      latitude: e.latitude,
      longitude: e.longitude,
      rayonMetres: e.rayonMetres,
      blocageHorsZone: e.blocageHorsZone,
      plagesHoraires: e.plagesHoraires,
      securitePersonnalisee: e.securitePersonnalisee,
      effectif: effectiveSecurity(e, defauts),
    })),
    // Champs historiques conservés pour compatibilité.
    plages: r?.plages ?? [],
    geofences: r?.geofences ?? [],
  });
}));
router.put("/securite/regles-acces", auth(), roles(), ah(async (req, res) => {
  const b = req.body ?? {};
  const data = {};
  if (b.defauts && typeof b.defauts === "object") {
    const d = b.defauts;
    if (d.rayonMetres != null) {
      const rayon = Number(d.rayonMetres);
      data.rayonDefaut = Number.isFinite(rayon) ? Math.max(10, Math.min(5000, Math.round(rayon))) : DEFAULT_SECURITE.rayonMetres;
    }
    if (d.blocageHorsZone != null) data.blocageDefaut = !!d.blocageHorsZone;
    if (Array.isArray(d.plagesHoraires)) data.plagesDefaut = normalizePlages(d.plagesHoraires);
  }
  if (b.plages !== undefined) data.plages = b.plages;
  if (b.geofences !== undefined) data.geofences = b.geofences;
  const r = await prisma.reglesAcces.upsert({
    where: { id: "global" },
    update: data,
    create: { id: "global", ...data },
  });
  const defauts = await getGlobalSecurity(prisma);
  ok(res, { defauts, plages: r.plages, geofences: r.geofences });
}));
router.post("/securite/verifier-acces", auth(), ah(async (req, res) => {
  required(req.body, ["enfantId"]);
  const r = await verifierAcces(req.user, req.body.enfantId, req.body.lat, req.body.lng);
  if (r.autorise) rememberGeo(req.user.id, req.body.lat, req.body.lng);
  await logSecu(req, r.autorise ? "consultation_dossier" : "acces_refuse", { enfantId: req.body.enfantId, autorise: r.autorise, motif: r.motif, device: req.body.device ?? req.headers["user-agent"] });
  if (!r.autorise) await notify(await adminIds(), "Accès refusé", `${fullName(req.user)} — ${r.motif}`, "/admin/securite", "alerte");
  ok(res, r);
}));
router.get("/securite/alertes", auth(), roles(), ah(async (_req, res) => {
  const l = await prisma.logSecurite.findMany({ where: { autorise: false }, orderBy: { createdAt: "desc" }, take: 200 });
  const u = await prisma.user.findMany({ where: { id: { in: l.map((x) => x.userId).filter(Boolean) } }, ...userSel });
  ok(res, l.map((x) => ({ ...x, user: u.find((y) => y.id === x.userId) ?? null, adresse_ip: x.ip })));
}));

// ---------- Logs ----------
const shapeLog = (users) => (x) => ({ ...x, utilisateur: users.find((u) => u.id === x.userId) ?? null, date: x.createdAt, adresse_ip: x.ip });
router.get("/logs", auth(), roles(), ah(async (_req, res) => {
  const l = await prisma.logSecurite.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  const u = await prisma.user.findMany({ where: { id: { in: l.map((x) => x.userId).filter(Boolean) } }, ...userSel });
  ok(res, l.map(shapeLog(u)));
}));
router.get("/logs/securite", auth(), roles(), ah(async (req, res) => {
  const l = await prisma.logSecurite.findMany({ where: { action: req.query.action ? String(req.query.action) : undefined, enfantId: req.query.enfantId ? String(req.query.enfantId) : undefined }, orderBy: { createdAt: "desc" }, take: 500 });
  const u = await prisma.user.findMany({ where: { id: { in: l.map((x) => x.userId).filter(Boolean) } }, ...userSel });
  const e = await prisma.enfant.findMany({ where: { id: { in: l.map((x) => x.enfantId).filter(Boolean) } }, select: { id: true, prenom: true } });
  ok(res, l.map((x) => ({ ...shapeLog(u)(x), enfant: e.find((y) => y.id === x.enfantId) ?? null })));
}));
router.get("/logs/securite/enfant/:enfantId", auth(), roles("creche", "parent"), ah(async (req, res) => {
  if (!(await canAccessEnfant(req.user, req.params.enfantId))) fail(403, "Permissions insuffisantes");
  const l = await prisma.logSecurite.findMany({ where: { enfantId: req.params.enfantId }, orderBy: { createdAt: "desc" }, take: 200 });
  const u = await prisma.user.findMany({ where: { id: { in: l.map((x) => x.userId).filter(Boolean) } }, ...userSel });
  ok(res, l.map(shapeLog(u)));
}));

// ---------- RGPD ----------
router.post("/rgpd/demandes", auth(), ah(async (req, res) => {
  required(req.body, ["type"]);
  const d = await prisma.demandeRgpd.create({ data: { userId: req.user.id, type: req.body.type, enfantId: req.body.enfantId || null, motif: req.body.motif, delaiLegal: new Date(Date.now() + 30 * 864e5) } });
  await notify(await adminIds(), "Demande RGPD", `${req.body.type} — ${fullName(req.user)}`, "/admin", "rgpd");
  ok(res, d, 201);
}));
router.get("/rgpd/demandes", auth(), roles(), ah(async (_req, res) => {
  const d = await prisma.demandeRgpd.findMany({ orderBy: { createdAt: "desc" } });
  const u = await prisma.user.findMany({ where: { id: { in: d.map((x) => x.userId) } }, ...userSel });
  ok(res, d.map((x) => ({ ...x, user: u.find((y) => y.id === x.userId) })));
}));
router.patch("/rgpd/demandes/:id", auth(), roles(), ah(async (req, res) => ok(res, await prisma.demandeRgpd.update({ where: { id: req.params.id }, data: { statut: req.body.statut } }))));
const periode = (q) => ({ gte: q.du ? new Date(String(q.du)) : new Date(0), lte: q.au ? new Date(String(q.au) + "T23:59:59") : new Date() });
router.get("/rgpd/registre", auth(), roles(), ah(async (req, res) => {
  const p = periode(req.query);
  const [consentements, demandes, accesDossiers, refus] = await Promise.all([
    prisma.consentement.count({ where: { date: p } }), prisma.demandeRgpd.count({ where: { createdAt: p } }),
    prisma.logSecurite.count({ where: { action: "consultation_dossier", createdAt: p } }), prisma.logSecurite.findMany({ where: { autorise: false, createdAt: p }, take: 50 }),
  ]);
  ok(res, {
    traitements: [
      { nom: "Dossier santé de l'enfant", finalite: "Suivi médical en collectivité", baseLegale: "Consentement explicite (art. 9-2-a RGPD)", duree: "Durée de l'accueil + 1 an" },
      { nom: "Comptes utilisateurs", finalite: "Authentification et sécurité", baseLegale: "Exécution du contrat", duree: "Durée du compte + 3 ans" },
      { nom: "Journaux d'accès", finalite: "Traçabilité des accès aux données de santé", baseLegale: "Obligation légale", duree: "1 an" },
      { nom: "Diagnostics IA", finalite: "Aide à l'orientation (non diagnostique)", baseLegale: "Consentement explicite", duree: "Durée de l'accueil" },
    ],
    consentements, demandes, accesDossiers,
    incidents: refus.map((r) => ({ date: r.createdAt, description: `Accès refusé (${r.motif})`, notifieCnil: false })),
  });
}));
router.get("/rgpd/export", auth(), roles(), ah(async (req, res) => {
  const p = periode(req.query), type = String(req.query.type ?? "tout"), format = String(req.query.format ?? "json");
  const data = {};
  if (type === "logs" || type === "tout") data.logs = await prisma.logSecurite.findMany({ where: { createdAt: p } });
  if (type === "consentements" || type === "tout") data.consentements = await prisma.consentement.findMany({ where: { date: p } });
  if (type === "demandes" || type === "tout") data.demandes = await prisma.demandeRgpd.findMany({ where: { createdAt: p } });
  if (format === "csv") {
    const rows = Object.entries(data).flatMap(([k, list]) => list.map((r) => ({ table: k, ...r })));
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const esc = (v) => `"${String(v instanceof Date ? v.toISOString() : typeof v === "object" && v ? JSON.stringify(v) : v ?? "").replace(/"/g, '""')}"`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="export-rgpd-${type}.csv"`);
    return res.send([cols.join(";"), ...rows.map((r) => cols.map((c) => esc(r[c])).join(";"))].join("\n"));
  }
  res.setHeader("Content-Disposition", `attachment; filename="export-rgpd-${type}.json"`);
  res.json({ success: true, data });
}));

// ---------- Tickets ----------
const TICKET_STATUTS = ["ouvert", "en_cours", "resolu", "ferme"];
const TICKET_PRIORITES = ["basse", "normale", "haute", "urgente"];

/** Numéro suivant : on se base sur le plus grand numéro existant, jamais sur count(). */
async function prochainNumeroTicket() {
  const rows = await prisma.ticket.findMany({ select: { numero: true } });
  const max = rows.reduce((m, r) => Math.max(m, parseInt(String(r.numero).replace(/\D/g, ""), 10) || 0), 0);
  return `TCK-${String(max + 1).padStart(4, "0")}`;
}

/** Crée le ticket en réessayant si deux créations simultanées visent le même numéro. */
async function creerTicket(data) {
  for (let i = 0; i < 5; i += 1) {
    try {
      return await prisma.ticket.create({ data: { ...data, numero: await prochainNumeroTicket() } });
    } catch (e) {
      if (e?.code === "P2002") continue;
      throw e;
    }
  }
  fail(503, "Impossible d'attribuer un numéro de ticket, réessayez dans un instant");
}

/** Ajoute les informations d'auteur et le nombre de réponses publiques. */
async function enrichirTickets(tickets) {
  const ids = [...new Set(tickets.map((t) => t.auteurId).filter(Boolean))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: userSel.select }) : [];
  return tickets.map((t) => {
    const messages = t.messages ?? [];
    return {
      ...t,
      auteur: users.find((u) => u.id === t.auteurId) ?? null,
      reponses: messages.filter((m) => !m.interne).length,
      dernierMessage: messages.length ? messages[messages.length - 1].createdAt : null,
    };
  });
}

const messagesPubliques = { messages: { where: { interne: false }, orderBy: { createdAt: "asc" } } };

/** Un ticket est visible par son auteur et par l'équipe technique. */
async function ticketAccessible(req, id) {
  const t = await prisma.ticket.findUnique({ where: { id } });
  if (!t) fail(404, "Ticket introuvable");
  if (!isDev(req.user) && t.auteurId !== req.user.id) fail(403, "Accès refusé à ce ticket");
  return t;
}

router.post("/developer/support/tickets", auth(), ah(async (req, res) => {
  required(req.body, ["titre", "description"]);
  const statut = TICKET_STATUTS.includes(req.body.statut) ? req.body.statut : "ouvert";
  const priorite = TICKET_PRIORITES.includes(req.body.priorite) ? req.body.priorite : "normale";
  const t = await creerTicket({
    auteurId: req.user.id,
    titre: String(req.body.titre).slice(0, 200),
    description: String(req.body.description).slice(0, 5000),
    priorite,
    categorie: req.body.categorie ?? "question",
    statut,
    page: req.body.page ?? null,
    device: req.body.device ?? null,
  });
  const devs = await prisma.user.findMany({ where: { role: { in: ["developpeur", "superadmin"] } }, select: { id: true } });
  await notify(devs.map((d) => d.id), `Nouveau ticket ${t.numero}`, t.titre, "/dev/support", "alerte");
  ok(res, t, 201);
}));

router.get("/developer/support/tickets/mine", auth(), ah(async (req, res) => {
  const liste = await prisma.ticket.findMany({ where: { auteurId: req.user.id }, include: messagesPubliques, orderBy: [{ createdAt: "desc" }] });
  ok(res, await enrichirTickets(liste));
}));

router.get("/developer/support/tickets", auth(), devOnly, ah(async (_req, res) => {
  const liste = await prisma.ticket.findMany({ include: messagesPubliques, orderBy: [{ createdAt: "desc" }] });
  ok(res, await enrichirTickets(liste));
}));

router.get("/developer/support/tickets/:id", auth(), ah(async (req, res) => {
  const base = await ticketAccessible(req, req.params.id);
  const t = await prisma.ticket.findUnique({
    where: { id: base.id },
    include: isDev(req.user)
      ? { messages: { orderBy: { createdAt: "asc" } } }
      : messagesPubliques,
  });
  const [enrichi] = await enrichirTickets([t]);
  ok(res, enrichi);
}));

router.post("/developer/support/tickets/:id/messages", auth(), ah(async (req, res) => {
  const t = await ticketAccessible(req, req.params.id);
  const message = String(req.body.message ?? "").trim();
  if (!message) fail(400, "Le message est vide");
  if (message.length > 5000) fail(400, "Message trop long (5000 caractères maximum)");
  const interne = !!req.body.interne && isDev(req.user);
  const auteur = await prisma.user.findUnique({ where: { id: req.user.id }, select: userSel.select });

  const created = await prisma.ticketMessage.create({
    data: {
      ticketId: t.id,
      auteurId: req.user.id,
      auteurNom: auteur ? fullName(auteur) : "Utilisateur",
      auteurRole: auteur?.role ?? req.user.role,
      message,
      interne,
    },
  });

  // Les statuts suivent la conversation, sans intervention manuelle.
  let statut = t.statut;
  if (!interne) {
    if (isDev(req.user) && ["ouvert", "ferme"].includes(t.statut)) statut = "en_cours";
    if (!isDev(req.user) && ["resolu", "ferme"].includes(t.statut)) statut = "ouvert";
  }
  const ticket = statut !== t.statut ? await prisma.ticket.update({ where: { id: t.id }, data: { statut } }) : t;

  if (!interne) {
    if (isDev(req.user)) {
      if (t.auteurId) await notify([t.auteurId], `Réponse au ticket ${t.numero}`, message.slice(0, 160), "/profil", "info");
    } else {
      const devs = await prisma.user.findMany({ where: { role: { in: ["developpeur", "superadmin"] } }, select: { id: true } });
      await notify(devs.map((d) => d.id), `Ticket ${t.numero} — nouvelle réponse`, message.slice(0, 160), "/dev/support", "info");
    }
  }
  ok(res, { message: created, ticket }, 201);
}));

router.patch("/developer/support/tickets/:id", auth(), devOnly, ah(async (req, res) => {
  const data = {};
  if (req.body.statut !== undefined) {
    if (!TICKET_STATUTS.includes(req.body.statut)) fail(400, "Statut invalide");
    data.statut = req.body.statut;
  }
  if (req.body.priorite !== undefined) {
    if (!TICKET_PRIORITES.includes(req.body.priorite)) fail(400, "Priorité invalide");
    data.priorite = req.body.priorite;
  }
  if (!Object.keys(data).length) fail(400, "Aucune modification valide");
  const t = await prisma.ticket.update({ where: { id: req.params.id }, data });
  if (t.auteurId && data.statut) await notify([t.auteurId], `Ticket ${t.numero} : ${t.statut.replace("_", " ")}`, t.titre, "/profil", "info");
  ok(res, t);
}));

// ---------- Console développeur ----------
router.get("/developer/metrics", auth(), devOnly, (_req, res) => res.json({ success: true, data: snapshot() }));
router.get("/developer/health-detailed", auth(), devOnly, ah(async (_req, res) => {
  const t = Date.now();
  let db = "up";
  try { await prisma.$queryRaw`SELECT 1`; } catch { db = "down"; }
  const dbMs = Date.now() - t;
  const [twilioSid, smtpUser, sendgridKey, stripeKey] = await Promise.all([
    svc.cfg("TWILIO_ACCOUNT_SID", ""),
    svc.cfg("SMTP_USER", ""),
    svc.cfg("SENDGRID_API_KEY", ""),
    svc.cfg("STRIPE_SECRET_KEY", ""),
  ]);
  ok(res, { services: [
    { name: "PostgreSQL", status: db, latency: dbMs },
    { name: "API", status: "up", latency: 0 },
    { name: "SMS (Twilio)", status: twilioSid ? "up" : "degraded", latency: 0 },
    { name: "E-mail (SMTP/SendGrid)", status: smtpUser || sendgridKey ? "up" : "degraded", latency: 0 },
    { name: "Stripe", status: stripeKey ? "up" : "degraded", latency: 0 },
    { name: "Stockage fichiers", status: fs.existsSync(UPLOAD_DIR) ? "up" : "down", latency: 0 },
  ] });
}));
router.get("/developer/errors", auth(), devOnly, ah(async (_req, res) => ok(res, await prisma.erreurServeur.findMany({ orderBy: { lastSeen: "desc" }, take: 200 }))));
router.patch("/developer/errors/:id", auth(), devOnly, ah(async (req, res) => ok(res, await prisma.erreurServeur.update({ where: { id: req.params.id }, data: { resolved: !!req.body.resolved } }))));
router.get("/developer/database/stats", auth(), devOnly, ah(async (_req, res) => {
  const rows = await prisma.$queryRaw`SELECT relname AS name, n_live_tup::int AS count, (pg_total_relation_size(relid) / 1048576.0)::float AS "sizeMB" FROM pg_stat_user_tables ORDER BY relname`;
  ok(res, { collections: rows, totalSizeMB: +rows.reduce((s, r) => s + Number(r.sizeMB), 0).toFixed(2) });
}));
router.get("/developer/endpoints", auth(), devOnly, (_req, res) => {
  const now = Date.now();
  const data = [...metrics.perEndpoint.entries()].map(([k, v]) => {
    const [method, ...p] = k.split(" ");
    return { method, path: p.join(" "), calls24h: v.calls.filter((t) => now - t < 864e5).length, avgMs: Math.round(v.totalMs / v.n) };
  }).sort((a, b) => b.calls24h - a.calls24h);
  res.json({ success: true, data });
});
const prismaCmd = (args) => new Promise((resolve) => {
  execFile("npx", ["prisma", ...args], { cwd: path.join(__dirname, "..", ".."), timeout: 120000 }, (err, stdout, stderr) => resolve({ ok: !err, output: `${stdout}\n${stderr}`.trim() }));
});
router.get("/developer/database/migrations/pending", auth(), devOnly, ah(async (_req, res) => {
  const r = await prismaCmd(["migrate", "status"]);
  res.json({ success: true, hasPendingMigrations: /not yet been applied|have not yet been applied|following migration/i.test(r.output), output: r.output });
}));
router.post("/developer/database/migrate", auth(), devOnly, ah(async (_req, res) => {
  const r = await prismaCmd(["migrate", "deploy"]);
  res.status(r.ok ? 200 : 500).json({ success: r.ok, output: r.output });
}));

export default router;
export { isAdmin };
