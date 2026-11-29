import dotenv from 'dotenv';
dotenv.config();
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import { prisma, HttpError } from './lib/core.js';
import { metricsMiddleware, emailService } from './lib/services.js';
import authRoutes from './routes/auth.js';
import etablissementsRoutes from './routes/etablissements.js';
import coordinationRoutes from './routes/coordination.js';
import usersRoutes from './routes/users.js';
import enfantsRoutes from './routes/enfants.js';
import quotidienRoutes from './routes/quotidien.js';
import communicationRoutes from './routes/communication.js';
import abonnementsRoutes, { stripeWebhook } from './routes/abonnements.js';
import promotionsRoutes from './routes/promotions.js';
import adminRoutes from './routes/admin.js';
import terrainRoutes from './routes/terrain.js';
import groupesRoutes from './routes/groupes.js';
import contactRoutes from './routes/contact.js';
import sosRoutes from './routes/sos.js';
import vaccinsRoutes from './routes/vaccins.js';
import { readStoredFile } from './lib/file-store.js';
import { preloadConfig, cfgSync } from './lib/runtime-config.js';

// Charge les valeurs enregistrées dans la console développeur avant de construire
// l'application : CORS et les services d'envoi en ont besoin dès le démarrage.
await preloadConfig();

const app = express();
app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

// Origines relues à chaque requête : une modification dans la console développeur
// prend effet sans redémarrage.
const corsOrigins = () => (cfgSync('CORS_ORIGINS', '*') || '*').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors({
  origin(origin, cb) {
    const allowed = corsOrigins();
    if (allowed.includes('*') || !origin) return cb(null, true);
    cb(null, allowed.includes(origin));
  },
  credentials: true,
}));
app.use(morgan("dev"));
app.use(metricsMiddleware);

// Webhook Stripe : corps brut, AVANT express.json
app.post("/api/webhooks/stripe", express.raw({ type: "application/json" }), async (req, res, next) => {
  try {
    await stripeWebhook(req, res);
  } catch (err) {
    next(err);
  }
});

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/", (_req, res) => res.json({ success: true, name: "Kids'Med IA API", docs: "/api/health" }));
app.use("/api/auth", authRoutes);
app.use("/api/etablissements", etablissementsRoutes);
app.use("/api/coordination", coordinationRoutes);
app.use("/api", usersRoutes);
app.use("/api", enfantsRoutes);
app.use("/api", quotidienRoutes);
app.use("/api", communicationRoutes);
app.use("/api", abonnementsRoutes);
app.use("/api", promotionsRoutes);
app.use("/api", adminRoutes);
app.use("/api", terrainRoutes);
app.use("/api", groupesRoutes);
app.use("/api", contactRoutes);
app.use("/api", sosRoutes);
app.use("/api", vaccinsRoutes);

// Compatibilité des anciennes URL d'images : `/uploads/<fichier>.png` (avatars, photos
// d'enfants, de crèches, de diagnostics) est encore présent en base. Seules les images
// sont servies ici : les PDF et documents de santé restent derrière les liens signés
// `/api/fichiers/<nom>?exp=…&sig=…`.
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
app.get("/uploads/:name", async (req, res, next) => {
  try {
    const name = path.basename(req.params.name);
    if (!IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase())) {
      return res.status(404).json({ success: false, error: "Fichier introuvable" });
    }
    const stored = await readStoredFile(name);
    if (!stored) {
      return res.status(404).json({ success: false, error: "Fichier introuvable" });
    }
    if (stored.buffer) {
      res.setHeader("Content-Type", stored.mimeType ?? "application/octet-stream");
      return res.send(stored.buffer);
    }
    res.sendFile(stored.path);
  } catch (err) {
    next(err);
  }
});

app.use("/api", (req, res) => res.status(404).json({ success: false, error: "Route non trouvée", method: req.method, path: req.originalUrl }));

// Gestion des erreurs → { success:false, error } + journal des erreurs serveur
app.use(async (err, req, res, _next) => {
  let status = err.status || err.statusCode || 500;
  let message = err.message || "Erreur serveur";
  if (err.code === "P2002") { status = 409; message = `Valeur déjà utilisée : ${err.meta?.target}`; }
  if (err.code === "P2025") { status = 404; message = "Élément introuvable"; }
  if (err.code === "P2003") { status = 400; message = `Référence invalide : ${err.meta?.field_name}`; }
  if (err.name === "PrismaClientValidationError") { status = 400; message = message.split("\n").filter(Boolean).slice(-1)[0]; }
  if (err.name === "MulterError") { status = 400; message = `Fichier refusé : ${err.message}`; }
  if (status >= 500) {
    console.error(err);
    const endpoint = `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;
    await prisma.erreurServeur.upsert({ where: { message_endpoint: { message: message.slice(0, 300), endpoint } }, update: { count: { increment: 1 }, lastSeen: new Date(), resolved: false }, create: { message: message.slice(0, 300), endpoint } }).catch(() => {});
  }
  res.status(status).json({ success: false, error: message, ...(err instanceof HttpError ? err.extra : {}) });
});

const port = process.env.PORT || 4000;

// Initialise l'envoi d'e-mails au démarrage : le fournisseur réellement retenu et
// l'origine de son réglage apparaissent immédiatement dans les logs.
emailService.initialize()
  .then(() => console.log(`📧 Fournisseur e-mail effectif : ${emailService.mode}`))
  .catch((error) => console.warn('📧 Initialisation e-mail impossible :', error.message));

app.listen(port, () => console.log(`Kids'Med API sur :${port}`));
