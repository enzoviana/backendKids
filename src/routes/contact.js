// Formulaire de contact public du site vitrine + suivi des demandes par l'admin.
import express from 'express';
import { prisma, ok, fail, ah, required, auth, roles, notify, adminIds, DEV } from '../lib/core.js';

const router = express.Router();

const ROLES = new Set(["creche", "groupe", "rsai", "medecin", "parent", "autre"]);
const SUJETS = new Set(["demo", "tarifs", "fonctionnalites", "rgpd", "partenariat", "support", "autre"]);
const STATUTS = new Set(["nouveau", "traite", "archive"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Limite simple en mémoire : 5 demandes par IP et par heure.
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || entry.reset < now) {
    if (hits.size > 5000) hits.clear();
    hits.set(ip, { count: 1, reset: now + 3600_000 });
    return false;
  }
  entry.count += 1;
  return entry.count > 5;
}

function text(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

router.post("/contact", ah(async (req, res) => {
  const b = req.body ?? {};

  // Champ piège invisible : les robots le remplissent, les humains non.
  if (text(b.website, 200)) return ok(res, { recu: true }, 201);

  const nom = text(b.nom, 120);
  const email = text(b.email, 200).toLowerCase();
  const message = text(b.message, 5000);
  required({ nom, email, message }, ["nom", "email", "message"]);
  if (!EMAIL_RE.test(email)) fail(400, "Adresse e-mail invalide");
  if (message.length < 10) fail(400, "Le message doit contenir au moins 10 caractères");
  if (b.consentement !== true && b.consentement !== "true") fail(400, "Le consentement est nécessaire pour traiter la demande");

  const ip = String(req.headers["x-forwarded-for"] ?? req.ip ?? "").split(",")[0].trim().replace(/^::ffff:/, "");
  if (rateLimited(ip)) fail(429, "Trop de demandes envoyées. Réessayez dans une heure ou écrivez à contact@kidsmed.fr.");

  const role = ROLES.has(String(b.role)) ? String(b.role) : "autre";
  const sujet = SUJETS.has(String(b.sujet)) ? String(b.sujet) : "autre";
  const demande = await prisma.messageContact.create({
    data: {
      nom,
      email,
      telephone: text(b.telephone, 40) || null,
      etablissement: text(b.etablissement, 160) || null,
      role,
      sujet,
      message,
      consentement: true,
      ip: ip || null,
      userAgent: text(req.headers["user-agent"], 300) || null,
    },
  });

  // Notification interne, sans exposer les coordonnées dans le titre.
  try {
    const devs = await prisma.user.findMany({ where: { role: { in: DEV } }, select: { id: true } });
    const ids = [...new Set([...(await adminIds()), ...devs.map((d) => d.id)])];
    await notify(ids, "Nouveau message du site", `${nom} — ${sujet}`, "/admin/contacts", "info");
  } catch (err) {
    console.warn("Contact : notification admin impossible", err?.message ?? err);
  }

  ok(res, { recu: true, id: demande.id }, 201);
}));

router.get("/contact/messages", auth(), roles(), ah(async (req, res) => {
  const statut = req.query.statut ? String(req.query.statut) : null;
  const where = statut && STATUTS.has(statut) ? { statut } : {};
  ok(res, await prisma.messageContact.findMany({ where, orderBy: { createdAt: "desc" }, take: 500 }));
}));

router.put("/contact/messages/:id", auth(), roles(), ah(async (req, res) => {
  const statut = String(req.body?.statut ?? "");
  if (!STATUTS.has(statut)) fail(400, "Statut invalide (nouveau, traite ou archive)");
  ok(res, await prisma.messageContact.update({ where: { id: req.params.id }, data: { statut } }));
}));

router.delete("/contact/messages/:id", auth(), roles(), ah(async (req, res) => {
  await prisma.messageContact.delete({ where: { id: req.params.id } });
  ok(res, { supprime: true });
}));

export default router;
