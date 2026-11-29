// Promotions : onglet d'administration et calcul des remises applicables.
import express from 'express';
import { prisma, ok, fail, ah, required, auth, roles, toDate, fullName } from '../lib/core.js';
import { promotionPour, promotionsActives, promotionActive, promotionPublique } from '../lib/promotions.js';

const router = express.Router();

const ROLES = ["tous", "creche", "rsai", "medecin", "directeur", "parent"];
const ROLES_LABEL = {
  tous: "Tous les rôles",
  creche: "Crèches",
  rsai: "RSAI",
  medecin: "Médecins",
  directeur: "Directeurs territoriaux",
  parent: "Parents",
};
const TYPES = ["globale", "ciblee"];
const CIBLES = ["role", "utilisateur", "etablissement", "groupe"];

function texte(v) {
  const s = v === undefined || v === null ? "" : String(v).trim();
  return s || null;
}

/** Libellé lisible de la cible, calculé côté serveur à partir des identifiants. */
async function libelleCible(data) {
  if (data.type !== "ciblee") return "Toutes les structures et tous les comptes";
  if (data.groupeId) {
    const groupe = await prisma.groupe.findUnique({ where: { id: data.groupeId }, select: { nom: true } }).catch(() => null);
    return groupe?.nom ? `Groupe ${groupe.nom}` : "Groupe territorial";
  }
  if (data.etablissementId) {
    const etab = await prisma.etablissement.findUnique({ where: { id: data.etablissementId }, select: { nom: true } }).catch(() => null);
    return etab?.nom ?? "Crèche ciblée";
  }
  if (data.userId) {
    const user = await prisma.user.findUnique({ where: { id: data.userId }, select: { prenom: true, nom: true, email: true, role: true } }).catch(() => null);
    return user ? `${fullName(user)}${user.role ? ` (${ROLES_LABEL[user.role] ?? user.role})` : ""}` : "Compte ciblé";
  }
  return ROLES_LABEL[data.roleCible] ?? "Cible personnalisée";
}

function promotionData(b) {
  const type = TYPES.includes(String(b.type)) ? String(b.type) : "globale";
  const pourcentage = Math.min(100, Math.max(0, Math.trunc(Number(b.pourcentage) || 0)));
  const roleCible = ROLES.includes(String(b.roleCible)) ? String(b.roleCible) : null;
  const cible = CIBLES.includes(String(b.cible)) ? String(b.cible) : null;
  const base = {
    nom: texte(b.nom) ?? "",
    description: texte(b.description),
    type,
    pourcentage,
    code: texte(b.code)?.toUpperCase() ?? null,
    dateDebut: toDate(b.dateDebut) ?? null,
    dateFin: toDate(b.dateFin) ?? null,
    actif: b.actif !== false && b.actif !== "false",
  };
  if (type === "globale") {
    return { ...base, cible: "role", roleCible: "tous", userId: null, etablissementId: null, groupeId: null, cibleLibelle: "Toutes les structures et tous les comptes" };
  }
  return {
    ...base,
    cible: cible ?? (b.groupeId ? "groupe" : b.etablissementId ? "etablissement" : b.userId ? "utilisateur" : "role"),
    roleCible,
    userId: texte(b.userId),
    etablissementId: texte(b.etablissementId),
    groupeId: texte(b.groupeId),
  };
}

function validerPromotion(data) {
  if (!data.nom) fail(400, "Le nom de la promotion est obligatoire");
  if (!(data.pourcentage >= 1 && data.pourcentage <= 100)) fail(400, "Le pourcentage de réduction doit être compris entre 1 et 100");
  if (data.dateDebut && data.dateFin && data.dateFin < data.dateDebut) fail(400, "La date de fin doit suivre la date de début");
  if (data.type === "ciblee") {
    const cible = data.userId || data.etablissementId || data.groupeId || (data.roleCible && data.roleCible !== "tous");
    if (!cible) fail(400, "Une promotion ciblée doit désigner un rôle, un compte, une crèche ou un groupe");
  }
}

async function preparer(b) {
  const data = promotionData(b);
  validerPromotion(data);
  data.cibleLibelle = await libelleCible(data);
  return data;
}

// ---------- Administration ----------
router.get("/promotions", auth(), roles(), ah(async (_req, res) => {
  ok(res, await prisma.promotion.findMany({ orderBy: { createdAt: "desc" } }));
}));

router.post("/promotions", auth(), roles(), ah(async (req, res) => {
  required(req.body, ["nom", "pourcentage"]);
  const data = await preparer(req.body);
  ok(res, await prisma.promotion.create({ data }), 201);
}));

router.put("/promotions/:promotionId", auth(), roles(), ah(async (req, res) => {
  const existant = await prisma.promotion.findUnique({ where: { id: req.params.promotionId } });
  if (!existant) fail(404, "Promotion introuvable");
  const data = await preparer({ ...existant, ...req.body });
  ok(res, await prisma.promotion.update({ where: { id: existant.id }, data }));
}));

router.delete("/promotions/:promotionId", auth(), roles(), ah(async (req, res) => {
  await prisma.promotion.delete({ where: { id: req.params.promotionId } });
  ok(res, { supprime: true });
}));

// ---------- Côté utilisateur ----------
/** Promotions actuellement applicables au compte connecté. */
router.get("/promotions/applicables", auth(), ah(async (req, res) => {
  const meilleure = await promotionPour(req.user);
  const actives = await promotionsActives();
  ok(res, {
    promotion: promotionPublique(meilleure),
    actives: actives.filter((p) => promotionActive(p)).length,
    globales: actives.filter((p) => p.type !== "ciblee").length,
  });
}));

export default router;
