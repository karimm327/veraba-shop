import express from "express"; // express + node.js pour créer le serveur
import session from "express-session";
import MySQLStoreFactory from "express-mysql-session"; // sessions enregistrées dans MySQL
import mysql from "mysql2"; // base de données
import path from "path"; // chemins de fichiers
import crypto from "crypto"; // génération de jetons (mot de passe oublié)
import { fileURLToPath } from "url";
import Stripe from "stripe"; // moyen de paiement
import bcrypt from "bcryptjs"; // hachage des mots de passe (100 % JavaScript, rien à compiler)
import dotenv from "dotenv";
// import nodemailer from "nodemailer"; // envoi d'emails : désactivé (projet local, pas de domaine)
 
dotenv.config(); // lit le fichier .env (toutes les clés secrètes sont là-bas)
 
const app = express();
const port = process.env.PORT || 3000; // port sur lequel écoute le serveur
 
// ---------------------- Connexion MySQL ---------------------- //
// Un "pool" rouvre tout seul les connexions coupées (indispensable une fois hébergé)
const db = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME || "VigoBlue",
  port: Number(process.env.DB_PORT) || 3306,
  waitForConnections: true,
  connectionLimit: 5,
  enableKeepAlive: true,
  // Base en ligne (Aiven...) : connexion chiffrée. En local, laisse DB_SSL vide.
  ssl: process.env.DB_SSL === "true"
    ? (process.env.DB_CA_CERT ? { ca: process.env.DB_CA_CERT.replace(/\\n/g, "\n") } : { rejectUnauthorized: false })
    : undefined,
});
 
db.getConnection((err, conn) => {
  if (err) return console.error("❌ MySQL:", err.message);
  console.log("✅ Connecté à MySQL");
  conn.release();
 
  // Table des commandes : créée automatiquement si elle n'existe pas encore
  db.query(`CREATE TABLE IF NOT EXISTS commandes (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    numero VARCHAR(20),
    stripe_payment_intent_id VARCHAR(255),
    total INT NOT NULL,
    statut VARCHAR(30) DEFAULT 'payee',
    articles TEXT,
    livraison TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_commandes_user (user_id)
  )`, e => {
    if (e) return console.error("❌ Table commandes :", e.message);
    // Tables créées avant l'ajout de l'adresse : on ajoute la colonne (erreur 1060 = elle existe déjà)
    db.query("ALTER TABLE commandes ADD COLUMN livraison TEXT", e2 => {
      if (e2 && e2.errno !== 1060) console.error("❌ Colonne livraison :", e2.message);
    });
  });
 
  // Consentements RGPD : date d'acceptation des CGU + choix newsletter (erreur 1060 = colonne déjà là)
  db.query("ALTER TABLE users ADD COLUMN cgu_acceptees_le DATETIME NULL", e => {
    if (e && e.errno !== 1060) console.error("❌ Colonne cgu_acceptees_le :", e.message);
  });
  db.query("ALTER TABLE users ADD COLUMN newsletter TINYINT(1) NOT NULL DEFAULT 0", e => {
    if (e && e.errno !== 1060) console.error("❌ Colonne newsletter :", e.message);
  });
 
  // Cartes que le client a CHOISI d'enregistrer dans son portefeuille
  db.query(`CREATE TABLE IF NOT EXISTS cartes_enregistrees (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    pm_id VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_cartes_user (user_id)
  )`, e => { if (e) console.error("❌ Table cartes_enregistrees :", e.message); });
 
  // Table des messages envoyés depuis la page Aide
  db.query(`CREATE TABLE IF NOT EXISTS messages_support (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NULL,
    nom VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL,
    sujet VARCHAR(50),
    message TEXT NOT NULL,
    traite TINYINT(1) DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`, e => { if (e) console.error("❌ Table messages_support :", e.message); });

  // Expédition des commandes : transporteur, numéro de suivi, date d'envoi
  [
    "ALTER TABLE commandes ADD COLUMN transporteur VARCHAR(30) NULL",
    "ALTER TABLE commandes ADD COLUMN numero_suivi VARCHAR(80) NULL",
    "ALTER TABLE commandes ADD COLUMN expediee_le DATETIME NULL",
    // Cycle de vie : livraison, retour, remboursement, stock
    "ALTER TABLE commandes ADD COLUMN livree_le DATETIME NULL",
    "ALTER TABLE commandes ADD COLUMN retour_motif VARCHAR(255) NULL",
    "ALTER TABLE commandes ADD COLUMN montant_rembourse INT NOT NULL DEFAULT 0",
    "ALTER TABLE commandes ADD COLUMN stock_reserve TEXT NULL",
    // Paiement en attente de validation bancaire (3D Secure) : ce qu'il faut faire une fois payé
    "ALTER TABLE commandes ADD COLUMN paiement_contexte TEXT NULL"
  ].forEach(sql => db.query(sql, e => { if (e && e.errno !== 1060) console.error("❌ Colonne expédition :", e.message); }));

  // Couleurs de chaque produit : pastille (hex) + photo (voir migration-couleurs.sql)
  db.query(`CREATE TABLE IF NOT EXISTS product_couleurs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    product_id BIGINT UNSIGNED NOT NULL,
    couleur VARCHAR(100) NOT NULL,
    hex VARCHAR(7) NOT NULL DEFAULT '#cccccc',
    image VARCHAR(255) NOT NULL,
    ordre INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_produit_couleur (product_id, couleur)
  )`, e => { if (e) console.error("❌ Table product_couleurs :", e.message); });

  // Avis clients : un par client et par produit, réservé aux commandes livrées
  db.query(`CREATE TABLE IF NOT EXISTS avis (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    product_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT NOT NULL,
    note TINYINT NOT NULL,
    commentaire TEXT NULL,
    taille VARCHAR(20) NULL,
    coupe VARCHAR(10) NULL,
    visible TINYINT NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_avis_client_produit (user_id, product_id),
    INDEX idx_avis_produit (product_id)
  )`, e => { if (e) console.error("❌ Table avis :", e.message); });

  // Galerie : plusieurs photos par produit et par couleur (devant, dos, détail…)
  db.query(`CREATE TABLE IF NOT EXISTS product_photos (
    id INT AUTO_INCREMENT PRIMARY KEY,
    product_id BIGINT UNSIGNED NOT NULL,
    couleur VARCHAR(100) NOT NULL,
    image VARCHAR(255) NOT NULL,
    ordre INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_photo (product_id, couleur, image)
  )`, e => { if (e) console.error("❌ Table product_photos :", e.message); });

  // Historique daté de chaque étape d'une commande (frise côté client, suivi côté admin)
  db.query(`CREATE TABLE IF NOT EXISTS commande_historique (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    commande_id BIGINT NOT NULL,
    statut VARCHAR(30) NOT NULL,
    note VARCHAR(255) NULL,
    par VARCHAR(20) NOT NULL DEFAULT 'systeme',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_hist_commande (commande_id)
  )`, e => { if (e) console.error("❌ Table commande_historique :", e.message); });

  // Inscriptions à la newsletter (formulaire du bas de page)
  db.query(`CREATE TABLE IF NOT EXISTS newsletter (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    user_id BIGINT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`, e => { if (e) console.error("❌ Table newsletter :", e.message); });
});
 
// Vérifie et nettoie l'adresse de livraison envoyée par la page paiement
function nettoyerLivraison(l) {
  if (!l || typeof l !== "object") return null;
  const t = (v, max) => String(v ?? "").trim().slice(0, max);
  const a = {
    prenom: t(l.prenom, 100), nom: t(l.nom, 100), adresse: t(l.adresse, 255),
    code_postal: t(l.code_postal, 10), ville: t(l.ville, 100), pays: t(l.pays, 100) || "France", telephone: t(l.telephone, 30),
    // Mode de livraison choisi au paiement : point relais Mondial Relay ou domicile (Colissimo)
    mode: l.mode === "domicile" ? "domicile" : "relais",
    point_relais: l.mode === "domicile" ? "" : t(l.point_relais, 200)
  };
  if (!a.prenom || !a.nom || a.adresse.length < 5 || !a.code_postal || !a.ville || !a.telephone) return null;
  if (a.pays === "France" && !/^\d{5}$/.test(a.code_postal)) return null;
  return a;
}
 
// ---------------------- Calcul du total CÔTÉ SERVEUR ---------------------- //
// Le navigateur n'envoie que « quel produit, quelle taille, combien » : les prix viennent de la base.
// Mêmes règles que l'affichage (panier.html / paiement.html) : -5 %, code promo, frais de livraison.
const CODES_PROMO = { VB10: 1000 };             // remise en centimes
const TARIFS_LIVRAISON = {                       // centimes ; offerte à partir de « offerteDes »
  relais: { prix: 500, offerteDes: 5000 },
  domicile: { prix: 690, offerteDes: 5000 }
};

async function calculerCommande(items, mode, codePromo) {
  if (!Array.isArray(items) || !items.length) throw { statut: 400, message: "Ton panier est vide." };
  if (items.length > 50) throw { statut: 400, message: "Panier trop grand." };

  const lignes = items.map(i => ({
    productId: parseInt(i.productId ?? String(i.id ?? "").split("-")[0], 10),
    taille: String(i.size || i.taille || "").slice(0, 20),
    couleur: String(i.color || i.couleur || "").slice(0, 100),
    quantite: Math.max(1, Math.min(99, parseInt(i.quantity ?? i.quantite, 10) || 1)),
    ref: String(i.ref || i.name || "Article").slice(0, 150),
    image: String(i.image || "").slice(0, 500)
  }));
  const ids = [...new Set(lignes.map(l => l.productId).filter(Number.isInteger))];
  const [produits] = ids.length ? await db.promise().query("SELECT id, nom, prix, image FROM products WHERE id IN (?)", [ids]) : [[]];
  const [variantes] = ids.length ? await db.promise().query("SELECT id, product_id, taille, couleur, stock FROM product_variants WHERE product_id IN (?)", [ids]) : [[]];
  const [couleursProduits] = ids.length ? await db.promise().query("SELECT product_id, couleur, image FROM product_couleurs WHERE product_id IN (?)", [ids]).catch(() => [[]]) : [[]];

  let sousTotal = 0;
  const stock = []; // { varianteId, quantite } à retirer du stock au paiement
  const articles = lignes.map(l => {
    const p = produits.find(x => x.id === l.productId);
    if (!p) throw { statut: 409, message: `« ${l.ref} » n'est plus disponible. Retire-le de ton panier.` };
    const vars = variantes.filter(v => v.product_id === p.id);
    // Plusieurs couleurs : la couleur choisie doit exister ; une seule couleur : elle est prise d'office
    const nbCouleurs = new Set(vars.map(x => String(x.couleur).toLowerCase())).size;
    const memeCouleur = x => nbCouleurs <= 1 || String(x.couleur).toLowerCase() === l.couleur.toLowerCase();
    if (nbCouleurs > 1 && !vars.some(memeCouleur)) throw { statut: 409, message: `La couleur ${l.couleur || "?"} de « ${p.nom} » n'existe plus. Retire-le de ton panier.` };
    const v = vars.find(x => memeCouleur(x) && String(x.taille).toUpperCase() === l.taille.toUpperCase());
    if (vars.length && !v) throw { statut: 409, message: `La taille ${l.taille || "?"} de « ${p.nom} » n'existe pas. Retire-le de ton panier.` };
    if (v) {
      const dejaPris = stock.filter(x => x.varianteId === v.id).reduce((n, x) => n + x.quantite, 0);
      if (v.stock - dejaPris < l.quantite) {
        throw { statut: 409, message: v.stock - dejaPris > 0
          ? `Il ne reste que ${v.stock - dejaPris} « ${p.nom} »${nbCouleurs > 1 ? " " + v.couleur.toLowerCase() : ""} en taille ${v.taille}. Modifie la quantité dans ton panier.`
          : `« ${p.nom} »${nbCouleurs > 1 ? " " + v.couleur.toLowerCase() : ""} en taille ${v.taille} est épuisé. Retire-le de ton panier.` };
      }
      stock.push({ varianteId: v.id, quantite: l.quantite });
    }
    sousTotal += p.prix * l.quantite;
    let image = l.image;
    try { if (/^https?:\/\//.test(image)) image = new URL(image).pathname; } catch (e) { image = ""; }
    const photoCouleur = v && couleursProduits.find(c => c.product_id === p.id && c.couleur === v.couleur);
    return { productId: p.id, ref: p.nom, taille: l.taille, couleur: v ? v.couleur : "", prix: p.prix / 100, quantite: l.quantite,
             image: (photoCouleur && photoCouleur.image) || image || p.image || "" };
  });

  const promo = CODES_PROMO[String(codePromo || "").trim().toUpperCase()] || 0;
  const remise = Math.min(Math.round(sousTotal * 0.05) + promo, sousTotal);
  const apresRemise = sousTotal - remise;
  const tarif = TARIFS_LIVRAISON[mode === "domicile" ? "domicile" : "relais"];
  const fraisLivraison = apresRemise < tarif.offerteDes ? tarif.prix : 0;
  return { articles, stock, sousTotal, remise, fraisLivraison, total: apresRemise + fraisLivraison };
}

// Retire du stock (avant de débiter) ; si une taille vient d'être épuisée par quelqu'un d'autre, on annule tout
async function reserverStock(stock) {
  const faits = [];
  for (const s of stock) {
    const [r] = await db.promise().query("UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?", [s.quantite, s.varianteId, s.quantite]);
    if (!r.affectedRows) {
      await rendreStock(faits);
      throw { statut: 409, message: "Un article de ton panier vient d'être épuisé. Recharge la page." };
    }
    faits.push(s);
  }
}
async function rendreStock(stock) {
  for (const s of stock || []) {
    await db.promise().query("UPDATE product_variants SET stock = stock + ? WHERE id = ?", [s.quantite, s.varianteId]).catch(e => console.error("⚠️  Stock non rendu :", e.message));
  }
}
async function ajouterHistorique(commandeId, statut, note, par) {
  await db.promise().query("INSERT INTO commande_historique (commande_id, statut, note, par) VALUES (?, ?, ?, ?)",
    [commandeId, statut, note ? String(note).slice(0, 255) : null, par || "systeme"]).catch(e => console.error("⚠️  Historique :", e.message));
}

// ---------------------- Stripe (clé secrète dans .env) ---------------------- //
const stripe = process.env.STRIPE_SECRET ? new Stripe(process.env.STRIPE_SECRET) : null;
if (!stripe) console.warn("⚠️  STRIPE_SECRET absent du .env : le paiement est désactivé.");
 
// ---------------------- Middlewares ---------------------- //
// En-têtes de sécurité envoyés avec chaque page et chaque réponse (équivalent du module « helmet »)
//  - CSP : liste des sites d'où le navigateur a le droit de charger scripts, styles, polices, cadres…
//    ⚠️ Si tu ajoutes un service extérieur (Google Analytics, une police, une vidéo YouTube…), ajoute son domaine ici.
//  - frame-ancestors / X-Frame-Options : interdit d'afficher le site dans le cadre d'un autre site (clickjacking)
const CDN = "https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${CDN} https://ajax.googleapis.com https://js.stripe.com https://*.js.stripe.com`,
  `style-src 'self' 'unsafe-inline' ${CDN} https://fonts.googleapis.com`,
  `font-src 'self' data: ${CDN} https://fonts.gstatic.com`,
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https://api.stripe.com https://*.stripe.com https://*.stripe.network",
  "frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'"
].join("; ");
app.disable("x-powered-by"); // ne pas annoncer « Express » aux curieux
app.use((req, res, next) => {
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self), payment=(self \"https://js.stripe.com\")");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  // HTTPS obligatoire pendant 1 an (seulement en ligne : en local on est en http)
  if (process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

// Limiteur d'essais (connexion, inscription…) : bloque une clé (IP ou e-mail) après trop d'échecs
function limiteur({ max, fenetreMin, blocageMin }) {
  const essais = new Map(); // clé -> { n, debut, jusqua }
  setInterval(() => { const t = Date.now(); for (const [k, e] of essais) if (e.jusqua < t && t - e.debut > fenetreMin * 60000) essais.delete(k); }, 10 * 60000).unref();
  return {
    bloque(cle) { const e = essais.get(cle); return e && e.jusqua > Date.now() ? Math.ceil((e.jusqua - Date.now()) / 60000) : 0; },
    echec(cle) {
      const t = Date.now();
      let e = essais.get(cle);
      if (!e || t - e.debut > fenetreMin * 60000) e = { n: 0, debut: t, jusqua: 0 };
      e.n += 1;
      if (e.n >= max) { e.jusqua = t + blocageMin * 60000; e.n = 0; e.debut = t; }
      essais.set(cle, e);
    },
    reussite(cle) { essais.delete(cle); }
  };
}
const limiteConnexionEmail = limiteur({ max: 5, fenetreMin: 15, blocageMin: 15 });  // 5 erreurs sur un compte → 15 min
const limiteConnexionIp = limiteur({ max: 20, fenetreMin: 15, blocageMin: 30 });    // 20 erreurs depuis une IP → 30 min
const limiteInscriptionIp = limiteur({ max: 10, fenetreMin: 60, blocageMin: 60 });  // 10 comptes / heure / IP
const limiteResetIp = limiteur({ max: 5, fenetreMin: 60, blocageMin: 60 });        // 5 demandes / heure / IP
const limitePaiement = limiteur({ max: 10, fenetreMin: 15, blocageMin: 30 });
const tropDEssais = (res, min) => res.status(429).json({ success: false, message: `Trop d'essais. Réessaie dans ${min} minute${min > 1 ? "s" : ""}.` });

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// En ligne (Render), le site est derrière un proxy HTTPS
const EN_LIGNE = process.env.NODE_ENV === "production";
if (EN_LIGNE) app.set("trust proxy", 1);
 
// Les sessions sont gardées dans MySQL : les clients restent connectés même si le serveur redémarre
const MySQLStore = MySQLStoreFactory(session);
const sessionStore = new MySQLStore({ clearExpired: true }, db);
 
app.use(session({
  secret: process.env.SESSION_SECRET || (process.env.NODE_ENV === "production"
    ? (() => { throw new Error("SESSION_SECRET manquant : ajoute-le dans les variables d'environnement (Render).") })()
    : "change-moi-dans-le-fichier-env"),
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: EN_LIGNE,          // cookie envoyé seulement en HTTPS une fois en ligne
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 // session valable 24 h
  }
}));
 
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");
 
// ---------------------- Fonctions utilitaires ---------------------- //
function validatePassword(password) {
  const regex = /^(?=.*[A-Z])(?=(?:.*\d){3,})(?=.*[!@#$%^&*()_+=[\]{};':"\\|,.<>/?]).{8,}$/;
  return regex.test(password);
}
 
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
 
// Nom de la page demandée, sans "/" ni ".html"  ("/site.html" et "/site" -> "site")
function pageName(urlPath) {
  return urlPath.replace(/^\/+/, "").replace(/\.html$/, "").toLowerCase();
}
 
// ---------------------- Protection des pages ---------------------- //
// Pages réservées aux membres connectés
const PAGES_MEMBRES = ["site", "compte", "adresses", "commandes", "paiement", "paie", "portefeuille"];
// Pages inutiles quand on est déjà connecté (on renvoie vers l'espace membre)
const PAGES_VISITEURS = ["", "index", "login", "signup"];
 
app.use((req, res, next) => {
  if (req.method !== "GET") return next();
  const page = pageName(req.path);
  const connecte = Boolean(req.session.userId);
 
  if (PAGES_MEMBRES.includes(page) && !connecte) return res.redirect("/login.html");
  // Page admin : connexion admin à part (mot de passe du .env), sans rapport avec les comptes clients
  if (page === "admin" && !req.session.admin) return res.redirect("/admin-login.html");
  if (PAGES_VISITEURS.includes(page) && connecte) return res.redirect("/site.html");
  next();
});
 
// ---------------------- Pages ---------------------- //
app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html")));
// Ancienne page « Trouver un magasin » (pas de boutique physique) : on renvoie vers l'accueil
app.get(["/localisation", "/localisation.html"], (req, res) => res.redirect(301, "/"));
 
// Page de "réveil" : un service de ping l'appelle toutes les 10 min pour éviter la mise en veille
// (elle interroge aussi la base, ce qui garde Aiven actif)
app.get("/health", (req, res) => {
  db.query("SELECT 1", err => res.status(err ? 500 : 200).send(err ? "db error" : "ok"));
});
 
// Fichiers du site (HTML, CSS, images...). "/site" fonctionne comme "/site.html".
app.use(express.static(PUBLIC_DIR, { index: false, extensions: ["html"] }));
 
// ---------------------- Inscription (sans code de vérification) ---------------------- //
app.post("/register", async (req, res) => {
  const bloqueInscr = limiteInscriptionIp.bloque(req.ip);
  if (bloqueInscr) return tropDEssais(res, bloqueInscr);
  limiteInscriptionIp.echec(req.ip); // chaque essai compte : 10 par heure maximum depuis une même IP
  const { email, password, nom, prenom, jour, mois, annee, cgu, newsletter } = req.body;
 
  if (!email || !password || !nom || !prenom) {
    return res.status(400).json({ success: false, message: "Tous les champs sont requis" });
  }
  // Uniquement du texte, de taille raisonnable (pas d'objet ni de roman dans le prénom)
  if ([email, password, nom, prenom].some(v => typeof v !== "string") || email.length > 255 || password.length > 128
      || !String(prenom).trim() || prenom.length > 60 || !String(nom).trim() || nom.length > 60 || /[<>]/.test(prenom + nom)) {
    return res.status(400).json({ success: false, message: "Nom ou prénom invalide." });
  }
  if (cgu !== true) {
    return res.status(400).json({ success: false, message: "Tu dois accepter les Conditions générales et la Politique de confidentialité." });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Adresse email invalide" });
  }
  if (!validatePassword(password)) {
    return res.status(400).json({ success: false, message: "Mot de passe invalide : minimum 8 caractères, 1 majuscule, 3 chiffres, 1 symbole" });
  }
 
  try {
    const [existing] = await db.promise().query("SELECT id FROM users WHERE email = ?", [email]);
    if (existing.length > 0) return res.status(400).json({ success: false, message: "Email déjà utilisé" });
 
    // Client Stripe (facultatif : si Stripe ne répond pas, l'inscription fonctionne quand même)
    let stripeCustomerId = null;
    if (stripe) {
      try {
        const customer = await stripe.customers.create({ email });
        stripeCustomerId = customer.id;
      } catch (e) {
        console.warn("⚠️  Client Stripe non créé :", e.message);
      }
    }
 
    const hashedPassword = await bcrypt.hash(password, 10);
 
    const [resultat] = await db.promise().query(
      "INSERT INTO users (email, password, nom, prenom, jour_naissance, mois_naissance, annee_naissance, stripe_customer_id, cgu_acceptees_le, newsletter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)",
      [email, hashedPassword, nom, prenom, parseInt(jour) || null, parseInt(mois) || null, parseInt(annee) || null, stripeCustomerId, newsletter === true ? 1 : 0]
    );
 
    // --- Email de bienvenue : désactivé (projet local, pas de domaine) ---
    // Pour le réactiver : npm install nodemailer, décommenter l'import en haut du fichier
    // et ce bloc, puis ajouter EMAIL_USER et EMAIL_PASS dans le fichier .env
    //
    // const transporter = nodemailer.createTransport({
    //   service: "gmail",
    //   auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
    // });
    // await transporter.sendMail({
    //   from: process.env.EMAIL_USER,
    //   to: email,
    //   subject: "Bienvenue sur VigoBlue !",
    //   html: `<div style="text-align:center;">
    //     <h2>Bienvenue sur VigoBlue</h2>
    //     <p>Bonjour ${nom}, votre inscription est réussie !</p>
    //     <p>Vous pouvez maintenant continuer votre shopping.</p>
    //   </div>`
    // });
 
    // Connecté directement après l'inscription (plus besoin de retaper e-mail et mot de passe)
    req.session.userId = resultat.insertId;
    res.json({ success: true, message: "Inscription réussie !", prenom });
  } catch (err) {
    console.error("Erreur /register :", err);
    res.status(500).json({ success: false, message: "Erreur serveur : " + err.message });
  }
});
 
// ---------------------- Connexion / Déconnexion ---------------------- //
app.post("/login", (req, res) => {
  const { email, password, remember } = req.body;
  if (!email || !password) return res.status(400).json({ success: false, message: "Email et mot de passe requis" });
  if (typeof email !== "string" || typeof password !== "string" || email.length > 255 || password.length > 128) {
    return res.status(400).json({ success: false, message: "Email ou mot de passe incorrect" });
  }

  // Anti « force brute » : trop d'erreurs sur ce compte ou depuis cette IP → bloqué un moment
  const cleEmail = String(email).trim().toLowerCase();
  const bloque = limiteConnexionEmail.bloque(cleEmail) || limiteConnexionIp.bloque(req.ip);
  if (bloque) return tropDEssais(res, bloque);
 
  db.query("SELECT * FROM users WHERE email = ?", [email], async (err, results) => {
    if (err) return res.status(500).json({ success: false, message: "Erreur serveur" });
 
    const user = results[0];
    const match = user ? await bcrypt.compare(password, user.password) : false;
    if (!match) {
      limiteConnexionEmail.echec(cleEmail);
      limiteConnexionIp.echec(req.ip);
      return res.status(401).json({ success: false, message: "Email ou mot de passe incorrect" });
    }
    limiteConnexionEmail.reussite(cleEmail);

    // Nouvelle session à chaque connexion (empêche de réutiliser un identifiant de session « planté » avant)
    const admin = req.session.admin;
    req.session.regenerate(e => {
      if (e) return res.status(500).json({ success: false, message: "Erreur serveur" });
      req.session.userId = user.id;
      if (admin) req.session.admin = admin;
      // "Rester connecté" : session de 30 jours au lieu de 24 h
      if (remember === true) req.session.cookie.maxAge = 1000 * 60 * 60 * 24 * 30;
      res.json({ success: true, redirect: "/site.html" });
    });
  });
});
 
app.get("/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.redirect("/index.html");
  });
});
 
// ---------------------- Mot de passe oublié (mode local : pas d'email) ---------------------- //
// Le lien de réinitialisation est affiché dans le terminal du serveur au lieu d'être envoyé par mail.
app.post("/send-reset-mail", async (req, res) => {
  const bloqueReset = limiteResetIp.bloque(req.ip);
  if (bloqueReset) return res.status(429).send(`Trop de demandes. Réessaie dans ${bloqueReset} minutes.`);
  limiteResetIp.echec(req.ip);
  const { email } = req.body;
  if (!email) return res.status(400).send("Email requis");
 
  try {
    const [users] = await db.promise().query("SELECT id FROM users WHERE email = ?", [email]);
    if (users.length > 0) {
      const token = crypto.randomBytes(32).toString("hex");
      const expire = Date.now() + 15 * 60 * 1000; // 15 minutes
      await db.promise().query("UPDATE users SET reset_token = ?, reset_token_exp = ? WHERE id = ?", [token, expire, users[0].id]);
 
      const lien = `${process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`}/reset-password.html?token=${token}&email=${encodeURIComponent(email)}`;
      console.log(`🔑 Lien de réinitialisation pour ${email} :\n   ${lien}`);
    }
    // Même réponse que le compte existe ou non (on ne révèle pas quels emails sont inscrits)
    res.send("Si ce compte existe, un lien de réinitialisation a été généré (mode local : voir le terminal du serveur).");
  } catch (err) {
    console.error("Erreur /send-reset-mail :", err);
    res.status(500).send("Erreur serveur");
  }
});
 
app.post("/reset-password", async (req, res) => {
  const { email, token, newPassword } = req.body;
  if (!email || !token || !newPassword) return res.status(400).json({ success: false, message: "Lien invalide" });
  if (!validatePassword(newPassword)) {
    return res.status(400).json({ success: false, message: "Mot de passe invalide : minimum 8 caractères, 1 majuscule, 3 chiffres, 1 symbole" });
  }
 
  try {
    const [users] = await db.promise().query(
      "SELECT id FROM users WHERE email = ? AND reset_token = ? AND reset_token_exp > ?",
      [email, token, Date.now()]
    );
    if (users.length === 0) return res.status(400).json({ success: false, message: "Lien invalide ou expiré" });
 
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await db.promise().query(
      "UPDATE users SET password = ?, reset_token = NULL, reset_token_exp = NULL WHERE id = ?",
      [hashedPassword, users[0].id]
    );
    res.json({ success: true, message: "Mot de passe modifié ! Vous pouvez vous connecter." });
  } catch (err) {
    console.error("Erreur /reset-password :", err);
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});
 
// ---------------------- Utilisateur connecté ---------------------- //
app.get("/user/me", (req, res) => {
  if (!req.session.userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  db.query(
    "SELECT id, email, nom, prenom, jour_naissance, mois_naissance, annee_naissance, stripe_customer_id FROM users WHERE id = ?",
    [req.session.userId],
    (err, results) => {
      if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
      if (results.length === 0) return res.status(404).json({ success: false, message: "Utilisateur non trouvé" });
      res.json({ success: true, user: results[0] });
    }
  );
});
 
// ---------------------- Adresses ---------------------- //
function saveAddress(req, res) {
  if (!req.session.userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  const t = (v, max) => String(v ?? "").trim().slice(0, max);
  const adresse = t(req.body.adresse, 255), code_postal = t(req.body.code_postal, 10), ville = t(req.body.ville, 100),
        pays = t(req.body.pays, 100), telephone = t(req.body.telephone, 30);
  const userId = req.session.userId;
 
  // Tous les champs vides = suppression de l'adresse (bouton "Supprimer")
  const vide = [adresse, code_postal, ville, pays, telephone].every(v => !v || !String(v).trim());
  if (vide) {
    db.query("DELETE FROM adresses WHERE user_id = ?", [userId], err => {
      if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
      res.json({ success: true, message: "Adresse supprimée" });
    });
    return;
  }
 
  db.query("SELECT id FROM adresses WHERE user_id = ?", [userId], (err, results) => {
    if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
 
    if (results.length > 0) {
      db.query(
        "UPDATE adresses SET adresse = ?, code_postal = ?, ville = ?, pays = ?, telephone = ? WHERE user_id = ?",
        [adresse, code_postal, ville, pays, telephone, userId],
        err2 => {
          if (err2) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err2.message), "Erreur serveur") });
          res.json({ success: true, message: "Adresse mise à jour avec succès !" });
        }
      );
    } else {
      db.query(
        "INSERT INTO adresses (user_id, adresse, code_postal, ville, pays, telephone) VALUES (?, ?, ?, ?, ?, ?)",
        [userId, adresse, code_postal, ville, pays, telephone],
        err2 => {
          if (err2) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err2.message), "Erreur serveur") });
          res.json({ success: true, message: "Adresse enregistrée avec succès !" });
        }
      );
    }
  });
}
app.post("/user/address/save", saveAddress);
app.post("/user/address/update", saveAddress);
 
app.get("/user/address", (req, res) => {
  if (!req.session.userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  db.query("SELECT * FROM adresses WHERE user_id = ? LIMIT 1", [req.session.userId], (err, results) => {
    if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
    res.json({ success: true, address: results[0] || null });
  });
});
 
// ---------------------- Produits ---------------------- //
app.get("/products", (req, res) => {
  db.query("SELECT * FROM products", (err, results) => {
    if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
    res.json({ success: true, products: results });
  });
});
 
app.get("/products/:id", (req, res) => {
  const productId = req.params.id;
 
  db.query("SELECT * FROM products WHERE id = ?", [productId], (err, products) => {
    if (err) return res.status(500).json({ success: false, message: "Erreur MySQL" });
    if (products.length === 0) return res.status(404).json({ success: false, message: "Produit introuvable" });
 
    db.query("SELECT * FROM product_variants WHERE product_id = ?", [productId], (err2, variants) => {
      if (err2) return res.status(500).json({ success: false, message: "Erreur variantes" });
      db.query("SELECT couleur, hex, image FROM product_couleurs WHERE product_id = ? ORDER BY ordre, id", [productId], (err3, couleurs) => {
        db.query("SELECT couleur, image FROM product_photos WHERE product_id = ? ORDER BY ordre, id", [productId], (err4, photos) => {
          res.json({ success: true, product: products[0], variants, couleurs: err3 ? [] : couleurs, photos: err4 ? [] : photos });
        });
      });
    });
  });
});

// Tous les produits avec leurs variantes (couleur, taille, stock) en une seule requête : page shop.html
app.get("/products-full", (req, res) => {
  db.query("SELECT * FROM products ORDER BY created_at DESC", (err, products) => {
    if (err) return res.status(500).json({ success: false, message: "Erreur MySQL" });

    db.query("SELECT product_id, couleur, taille, stock FROM product_variants", (err2, variants) => {
      if (err2) return res.status(500).json({ success: false, message: "Erreur variantes" });
      db.query("SELECT product_id, couleur, hex, image FROM product_couleurs ORDER BY ordre, id", (err3, couleurs) => {
        products.forEach(p => {
          p.variants = variants.filter(v => v.product_id === p.id);
          p.couleurs = err3 ? [] : couleurs.filter(c => c.product_id === p.id);
        });
        res.json({ success: true, products });
      });
    });
  });
});
 
// ---------------------- Panier (côté serveur) ---------------------- //
app.get("/cart", (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  db.query("SELECT * FROM cart_items WHERE user_id = ?", [userId], (err, results) => {
    if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
    res.json({ success: true, cart: results });
  });
});
 
app.post("/cart/add", (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  const { ref, color, size, taille, price, quantity, image } = req.body;
  const productSize = size || taille || "Non spécifiée";
  const productColor = color || "Non spécifiée";
 
  if (!ref || !price || !quantity) return res.status(400).json({ success: false, message: "Données manquantes" });
 
  db.query(
    "SELECT id, quantity FROM cart_items WHERE user_id = ? AND ref = ? AND color = ? AND taille = ?",
    [userId, ref, productColor, productSize],
    (err, results) => {
      if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
 
      if (results.length > 0) {
        const newQty = results[0].quantity + Number(quantity);
        db.query("UPDATE cart_items SET quantity = ? WHERE id = ?", [newQty, results[0].id], err2 => {
          if (err2) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err2.message), "Erreur serveur") });
          res.json({ success: true, message: "Quantité mise à jour" });
        });
      } else {
        db.query(
          "INSERT INTO cart_items (user_id, ref, color, taille, price, quantity, image) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [userId, ref, productColor, productSize, price, Number(quantity), image],
          err2 => {
            if (err2) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err2.message), "Erreur serveur") });
            res.json({ success: true, message: "Produit ajouté au panier" });
          }
        );
      }
    }
  );
});
 
app.post("/cart/update", (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  const { id, quantity } = req.body;
  db.query("UPDATE cart_items SET quantity = ? WHERE id = ? AND user_id = ?", [quantity, id, userId], err => {
    if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
    res.json({ success: true, message: "Quantité mise à jour" });
  });
});
 
app.post("/cart/remove", (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  const { id } = req.body;
  db.query("DELETE FROM cart_items WHERE id = ? AND user_id = ?", [id, userId], err => {
    if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
    res.json({ success: true, message: "Produit supprimé" });
  });
});
 
// ---------------------- Paiement Stripe & historique ---------------------- //
// ---------------------- Portefeuille (cartes enregistrées) ---------------------- //
// Renvoie l'identifiant client Stripe de l'utilisateur (le crée s'il n'existe pas encore)
async function clientStripe(userId) {
  const [users] = await db.promise().query("SELECT email, stripe_customer_id FROM users WHERE id = ?", [userId]);
  if (!users.length) throw new Error("Utilisateur non trouvé");
  if (users[0].stripe_customer_id) return users[0].stripe_customer_id;
  const customer = await stripe.customers.create({ email: users[0].email });
  await db.promise().query("UPDATE users SET stripe_customer_id = ? WHERE id = ?", [customer.id, userId]);
  return customer.id;
}
 
// Vérifie qu'une carte appartient bien au client connecté
async function carteDuClient(pmId, customerId) {
  const pm = await stripe.paymentMethods.retrieve(String(pmId));
  if (pm.customer !== customerId) throw Object.assign(new Error("Carte introuvable"), { statut: 404 });
  return pm;
}
 
// Supprime les cartes en double (même carte enregistrée plusieurs fois).
// On garde la carte par défaut, sinon la plus récente. Renvoie les cartes restantes.
async function dedoublonnerCartes(customerId, cartesStripe, defautId) {
  const groupes = new Map();
  for (const pm of cartesStripe) {
    const c = pm.card;
    const cle = c.fingerprint || `${c.brand}-${c.last4}-${c.exp_month}-${c.exp_year}`;
    if (!groupes.has(cle)) groupes.set(cle, []);
    groupes.get(cle).push(pm);
  }
  const gardees = [];
  const aRetirer = [];
  for (const groupe of groupes.values()) {
    groupe.sort((a, b) => (b.id === defautId) - (a.id === defautId) || (b.created || 0) - (a.created || 0));
    gardees.push(groupe[0]);
    aRetirer.push(...groupe.slice(1));
  }
  await Promise.all(aRetirer.map(pm => Promise.all([stripe.paymentMethods.detach(pm.id).catch(() => {}), oublierCarte(pm.id).catch(() => {})])));
  return gardees;
}
 
async function idsEnregistres(userId) {
  const [rows] = await db.promise().query("SELECT pm_id FROM cartes_enregistrees WHERE user_id = ?", [userId]);
  return new Set(rows.map(r => r.pm_id));
}
async function enregistrerCarte(userId, pmId) {
  await db.promise().query("INSERT IGNORE INTO cartes_enregistrees (user_id, pm_id) VALUES (?, ?)", [userId, pmId]);
}
async function oublierCarte(pmId) {
  await db.promise().query("DELETE FROM cartes_enregistrees WHERE pm_id = ?", [pmId]);
}
 
function exigerStripe(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ success: false, message: "Non connecté" });
  if (!stripe) return res.status(503).json({ success: false, message: "Paiement indisponible (STRIPE_SECRET manquant dans .env)" });
  next();
}
 
// Liste des cartes
app.get("/api/cartes", exigerStripe, async (req, res) => {
  try {
    const customerId = await clientStripe(req.session.userId);
    const [liste, client] = await Promise.all([
      stripe.paymentMethods.list({ customer: customerId, type: "card" }),
      stripe.customers.retrieve(customerId)
    ]);
    const defaut = client.invoice_settings && client.invoice_settings.default_payment_method;
    const enregistres = await idsEnregistres(req.session.userId);
    // Cartes rattachées sans que le client ait demandé à les enregistrer : on les retire
    const nonVoulues = liste.data.filter(pm => !enregistres.has(pm.id));
    await Promise.all(nonVoulues.map(pm => stripe.paymentMethods.detach(pm.id).catch(() => {})));
    const uniques = await dedoublonnerCartes(customerId, liste.data.filter(pm => enregistres.has(pm.id)), defaut);
    const cartes = uniques.map(pm => ({
      id: pm.id, marque: pm.card.brand, last4: pm.card.last4,
      exp_mois: pm.card.exp_month, exp_annee: pm.card.exp_year,
      titulaire: (pm.billing_details && pm.billing_details.name) || "",
      defaut: pm.id === defaut
    }));
    // Si aucune carte n'est "par défaut", la plus récente le devient ; la carte par défaut est affichée en premier
    if (cartes.length && !cartes.some(c => c.defaut)) cartes[0].defaut = true;
    cartes.sort((a, b) => b.defaut - a.defaut);
    res.json({ success: true, cartes });
  } catch (e) {
    console.error("Erreur /api/cartes :", e.message);
    res.status(500).json({ success: false, message: "Impossible de charger tes cartes." });
  }
});
 
// Préparer l'ajout d'une carte (SetupIntent Stripe : la carte est vérifiée sans être débitée)
app.post("/api/cartes/preparer", exigerStripe, async (req, res) => {
  try {
    const customerId = await clientStripe(req.session.userId);
    const setup = await stripe.setupIntents.create({ customer: customerId, payment_method_types: ["card"], usage: "off_session" });
    res.json({ success: true, clientSecret: setup.client_secret });
  } catch (e) {
    console.error("Erreur /api/cartes/preparer :", e.message);
    res.status(500).json({ success: false, message: "Impossible d'ajouter une carte pour le moment." });
  }
});
 
// Enregistrer dans le portefeuille une carte qui vient d'être ajoutée
app.post("/api/cartes/:id/enregistrer", exigerStripe, async (req, res) => {
  try {
    const customerId = await clientStripe(req.session.userId);
    await carteDuClient(req.params.id, customerId);
    await enregistrerCarte(req.session.userId, req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(e.statut || 400).json({ success: false, message: e.statut ? e.message : "Impossible d'enregistrer cette carte." });
  }
});
 
// Définir la carte par défaut
app.post("/api/cartes/:id/defaut", exigerStripe, async (req, res) => {
  try {
    const customerId = await clientStripe(req.session.userId);
    await carteDuClient(req.params.id, customerId);
    await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: req.params.id } });
    res.json({ success: true, message: "Carte par défaut mise à jour." });
  } catch (e) {
    res.status(e.statut || 400).json({ success: false, message: e.statut ? e.message : "Impossible de modifier la carte par défaut." });
  }
});
 
// Modifier une carte (titulaire et date d'expiration)
app.put("/api/cartes/:id", exigerStripe, async (req, res) => {
  const mois = parseInt(req.body.exp_mois);
  const annee = parseInt(req.body.exp_annee);
  const titulaire = String(req.body.titulaire || "").trim().slice(0, 100);
  const maintenant = new Date();
  if (!(mois >= 1 && mois <= 12) || !(annee >= maintenant.getFullYear() && annee <= maintenant.getFullYear() + 20)
      || (annee === maintenant.getFullYear() && mois < maintenant.getMonth() + 1)) {
    return res.status(400).json({ success: false, message: "Date d'expiration invalide." });
  }
  if (!titulaire) return res.status(400).json({ success: false, message: "Indique le nom du titulaire." });
  try {
    const customerId = await clientStripe(req.session.userId);
    await carteDuClient(req.params.id, customerId);
    await stripe.paymentMethods.update(req.params.id, { card: { exp_month: mois, exp_year: annee }, billing_details: { name: titulaire } });
    res.json({ success: true, message: "Carte modifiée." });
  } catch (e) {
    res.status(e.statut || 400).json({ success: false, message: e.statut ? e.message : "Impossible de modifier cette carte." });
  }
});
 
// Supprimer une carte
app.delete("/api/cartes/:id", exigerStripe, async (req, res) => {
  try {
    const customerId = await clientStripe(req.session.userId);
    await carteDuClient(req.params.id, customerId);
    await stripe.paymentMethods.detach(req.params.id);
    await oublierCarte(req.params.id);
    res.json({ success: true, message: "Carte supprimée." });
  } catch (e) {
    res.status(e.statut || 400).json({ success: false, message: e.statut ? e.message : "Impossible de supprimer cette carte." });
  }
});
 
// Paiement en 2 temps possible :
//  1. /pay crée la commande « en_attente », réserve le stock et lance le paiement Stripe.
//     - payé directement → la commande passe « payee »
//     - la banque demande une validation (3D Secure) → on renvoie clientSecret ; la page ouvre la fenêtre de la banque
//  2. /pay/confirmer : la page revient après la validation ; le serveur vérifie lui-même chez Stripe que c'est payé.
// Une commande « en_attente » abandonnée (onglet fermé…) est vérifiée puis libérée au bout de 30 min.
const MESSAGES_STRIPE = {
  insufficient_funds: "Fonds insuffisants sur cette carte.",
  expired_card: "Cette carte est expirée.",
  incorrect_cvc: "Le code CVC est incorrect.",
  incorrect_number: "Le numéro de carte est incorrect.",
  processing_error: "Erreur de traitement, réessaie dans un instant.",
  authentication_required: "La validation de ta banque a échoué. Réessaie.",
  payment_intent_authentication_failure: "La validation de ta banque a échoué ou a été annulée. Réessaie.",
  card_declined: "Ta carte a été refusée par la banque."
};

app.post("/pay", async (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
  // Un fraudeur qui teste des cartes volées enchaîne les essais : 10 paiements max / 15 min par compte et par IP
  const bloquePaiement = limitePaiement.bloque("u" + userId) || limitePaiement.bloque(req.ip);
  if (bloquePaiement) return tropDEssais(res, bloquePaiement);
  limitePaiement.echec("u" + userId);
  limitePaiement.echec(req.ip);
  if (!stripe) return res.status(503).json({ success: false, message: "Paiement indisponible (STRIPE_SECRET manquant dans .env)" });
 
  const { paymentMethodId, amount, items } = req.body;
  const livraison = nettoyerLivraison(req.body.livraison);
  if (!paymentMethodId) {
    return res.status(400).json({ success: false, message: "Données de paiement manquantes." });
  }
  if (!livraison) {
    return res.status(400).json({ success: false, message: "Adresse de livraison incomplète." });
  }

  // Le montant payé est celui calculé ICI avec les prix de la base, jamais celui envoyé par le navigateur
  let calcul;
  try {
    calcul = await calculerCommande(items, livraison.mode, req.body.codePromo);
  } catch (e) {
    if (e.statut) return res.status(e.statut).json({ success: false, message: e.message });
    console.error("Erreur calcul commande :", e.message);
    return res.status(500).json({ success: false, message: "Erreur serveur, réessaie." });
  }
  const montant = calcul.total;
  if (montant < 50) return res.status(400).json({ success: false, message: "Montant invalide." });
  // Si le total affiché au client ne correspond pas (prix changé, panier modifié…), on ne débite rien
  if (Math.abs((parseInt(amount, 10) || 0) - montant) > 1) {
    return res.status(409).json({ success: false, message: `Le total a été mis à jour : ${(montant / 100).toFixed(2).replace(".", ",")} €. Recharge la page pour vérifier ta commande.` });
  }

  let commandeId = null, nouvelleCarte = false;
  try {
    const [users] = await db.promise().query("SELECT email, stripe_customer_id FROM users WHERE id = ?", [userId]);
    if (users.length === 0) return res.status(404).json({ success: false, message: "Utilisateur non trouvé" });
 
    // Si le compte n'a pas encore de client Stripe, on le crée maintenant
    let customerId = users[0].stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({ email: users[0].email });
      customerId = customer.id;
      await db.promise().query("UPDATE users SET stripe_customer_id = ? WHERE id = ?", [customerId, userId]);
    }
 
    // Carte déjà dans le portefeuille ? Sinon on la rattache au client
    const pmAvant = await stripe.paymentMethods.retrieve(paymentMethodId);
    nouvelleCarte = pmAvant.customer !== customerId;
    if (pmAvant.customer && nouvelleCarte) {
      return res.status(403).json({ success: false, message: "Cette carte n'est pas utilisable." });
    }
    if (!nouvelleCarte && !(await idsEnregistres(userId)).has(paymentMethodId)) {
      return res.status(403).json({ success: false, message: "Cette carte n'est plus dans ton portefeuille." });
    }
    if (nouvelleCarte) await stripe.paymentMethods.attach(paymentMethodId, { customer: customerId });

    // Le stock est retiré AVANT de débiter (rendu si le paiement échoue), puis la commande est créée « en attente »
    await reserverStock(calcul.stock);
    const contexte = { nouvelleCarte, enregistrerCarte: !!req.body.enregistrerCarte, enregistrerAdresse: !!(req.body.livraison && req.body.livraison.enregistrer), paymentMethodId };
    try {
      const [r] = await db.promise().query(
        "INSERT INTO commandes (user_id, total, statut, articles, livraison, stock_reserve, paiement_contexte) VALUES (?, ?, 'en_attente', ?, ?, ?, ?)",
        [userId, montant, JSON.stringify(calcul.articles), JSON.stringify(livraison), JSON.stringify(calcul.stock), JSON.stringify(contexte)]);
      commandeId = r.insertId;
    } catch (e) {
      await rendreStock(calcul.stock);
      throw e;
    }
    const numero = "VB-" + (10000 + commandeId);
    await db.promise().query("UPDATE commandes SET numero = ? WHERE id = ?", [numero, commandeId]);

    // Pas de « off_session » : le client est là, sa banque peut lui demander une validation (3D Secure)
    const paymentIntent = await stripe.paymentIntents.create({
      amount: montant,
      currency: "eur",
      customer: customerId,
      payment_method: paymentMethodId,
      confirm: true,
      metadata: { commande: numero },
      automatic_payment_methods: { enabled: true, allow_redirects: "never" }
    }, { idempotencyKey: "commande-" + commandeId });
    await db.promise().query("UPDATE commandes SET stripe_payment_intent_id = ? WHERE id = ?", [paymentIntent.id, commandeId]);

    if (paymentIntent.status === "succeeded") {
      await finaliserCommande(commandeId, paymentIntent);
      return res.json({ success: true, numero });
    }
    if (paymentIntent.status === "requires_action") {
      // La page va ouvrir la fenêtre de la banque, puis appeler /pay/confirmer
      return res.json({ success: true, requiresAction: true, clientSecret: paymentIntent.client_secret, numero });
    }
    await libererCommande(commandeId, paymentIntent.id);
    return res.status(400).json({ success: false, message: "Paiement refusé. Essaie une autre carte." });
  } catch (error) {
    console.error("Erreur Stripe /pay :", error.message);
    if (commandeId) await libererCommande(commandeId);
    else if (nouvelleCarte && !req.body.enregistrerCarte) stripe.paymentMethods.detach(paymentMethodId).catch(() => {});
    const message = MESSAGES_STRIPE[error.decline_code] || MESSAGES_STRIPE[error.code] || error.message || "Paiement impossible.";
    res.status(error.statut || 400).json({ success: false, message });
  }
});

// Retour de la page après la fenêtre de validation de la banque
app.post("/pay/confirmer", async (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
  if (!stripe) return res.status(503).json({ success: false, message: "Paiement indisponible" });
  try {
    const [rows] = await db.promise().query("SELECT id, statut, stripe_payment_intent_id FROM commandes WHERE numero = ? AND user_id = ?", [String(req.body.numero || ""), userId]);
    const c = rows[0];
    if (!c || !c.stripe_payment_intent_id) return res.status(404).json({ success: false, message: "Commande introuvable" });
    if (c.statut !== "en_attente") {
      return c.statut === "echouee"
        ? res.status(400).json({ success: false, message: "Ce paiement a expiré. Recommence ta commande." })
        : res.json({ success: true, numero: req.body.numero }); // déjà validée
    }
    // On ne croit pas la page : on demande à Stripe si c'est vraiment payé
    const pi = await stripe.paymentIntents.retrieve(c.stripe_payment_intent_id);
    if (pi.status === "succeeded") {
      await finaliserCommande(c.id, pi);
      return res.json({ success: true, numero: req.body.numero });
    }
    if (pi.status === "processing") return res.json({ success: true, numero: req.body.numero, enCours: true });
    // Validation refusée, annulée ou fenêtre fermée : on libère tout tout de suite
    const err = pi.last_payment_error || {};
    await libererCommande(c.id, pi.id);
    res.status(400).json({ success: false, message: MESSAGES_STRIPE[err.decline_code] || MESSAGES_STRIPE[err.code] || "La validation de ta banque n'a pas abouti. Aucun montant n'a été débité." });
  } catch (e) {
    console.error("Erreur /pay/confirmer :", e.message);
    res.status(500).json({ success: false, message: "Erreur serveur, réessaie." });
  }
});

// Paiement réussi : la commande passe « payee » (une seule fois, même si appelé deux fois)
async function finaliserCommande(commandeId, paymentIntent) {
  const [r] = await db.promise().query("UPDATE commandes SET statut = 'payee' WHERE id = ? AND statut = 'en_attente'", [commandeId]);
  if (!r.affectedRows) return;
  const [rows] = await db.promise().query("SELECT * FROM commandes WHERE id = ?", [commandeId]);
  const c = rows[0];
  let ctx = {}, livraison = {};
  try { ctx = JSON.parse(c.paiement_contexte || "{}"); } catch (e) {}
  try { livraison = JSON.parse(c.livraison || "{}"); } catch (e) {}
  await ajouterHistorique(commandeId, "payee", null, "client");

  try {
    const pm = await stripe.paymentMethods.retrieve(paymentIntent.payment_method);
    await db.promise().query(
      `INSERT INTO paiements (user_id, stripe_payment_intent_id, amount, currency, status, brand, last4, montant) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [c.user_id, paymentIntent.id, paymentIntent.amount, paymentIntent.currency, paymentIntent.status, pm.card && pm.card.brand, pm.card && pm.card.last4, c.total]);
  } catch (e) { console.error("⚠️  Paiement non enregistré :", e.message); }

  // Nouvelle carte : gardée dans le portefeuille seulement si le client l'a demandé (sans doublon)
  if (ctx.nouvelleCarte && !ctx.enregistrerCarte) {
    stripe.paymentMethods.detach(paymentIntent.payment_method).catch(() => {});
  } else if (ctx.nouvelleCarte) {
    try {
      await enregistrerCarte(c.user_id, paymentIntent.payment_method);
      const enregistres = await idsEnregistres(c.user_id);
      const [l, cu] = await Promise.all([stripe.paymentMethods.list({ customer: paymentIntent.customer, type: "card" }), stripe.customers.retrieve(paymentIntent.customer)]);
      await dedoublonnerCartes(paymentIntent.customer, l.data.filter(pm => enregistres.has(pm.id)), cu.invoice_settings && cu.invoice_settings.default_payment_method);
    } catch (e) { console.error("⚠️  Carte non enregistrée :", e.message); }
  }

  // « Enregistrer comme adresse principale » coché : on met à jour l'adresse du compte
  if (ctx.enregistrerAdresse) {
    try {
      const [ex] = await db.promise().query("SELECT id FROM adresses WHERE user_id = ?", [c.user_id]);
      const v = [livraison.adresse, livraison.code_postal, livraison.ville, livraison.pays, livraison.telephone];
      if (ex.length) await db.promise().query("UPDATE adresses SET adresse = ?, code_postal = ?, ville = ?, pays = ?, telephone = ? WHERE user_id = ?", [...v, c.user_id]);
      else await db.promise().query("INSERT INTO adresses (adresse, code_postal, ville, pays, telephone, user_id) VALUES (?, ?, ?, ?, ?, ?)", [...v, c.user_id]);
    } catch (e) { console.error("⚠️  Adresse non enregistrée :", e.message); }
  }
}

// Paiement échoué ou abandonné : stock rendu, paiement Stripe annulé, carte non voulue retirée
async function libererCommande(commandeId, paymentIntentId) {
  try {
    const [rows] = await db.promise().query("SELECT stock_reserve, paiement_contexte FROM commandes WHERE id = ? AND statut = 'en_attente'", [commandeId]);
    if (!rows.length) return;
    const [r] = await db.promise().query("UPDATE commandes SET statut = 'echouee', stock_reserve = NULL WHERE id = ? AND statut = 'en_attente'", [commandeId]);
    if (!r.affectedRows) return;
    let stock = [], ctx = {};
    try { stock = JSON.parse(rows[0].stock_reserve || "[]"); } catch (e) {}
    try { ctx = JSON.parse(rows[0].paiement_contexte || "{}"); } catch (e) {}
    await rendreStock(stock);
    if (paymentIntentId) stripe.paymentIntents.cancel(paymentIntentId).catch(() => {});
    if (ctx.nouvelleCarte && !ctx.enregistrerCarte && ctx.paymentMethodId) stripe.paymentMethods.detach(ctx.paymentMethodId).catch(() => {});
  } catch (e) { console.error("⚠️  Libération commande :", e.message); }
}

// Commandes restées « en attente » plus de 30 min : payées → validées ; sinon → libérées
async function nettoyerPaiementsEnAttente() {
  if (!stripe) return;
  try {
    const [rows] = await db.promise().query("SELECT id, stripe_payment_intent_id FROM commandes WHERE statut = 'en_attente' AND created_at < NOW() - INTERVAL 30 MINUTE");
    for (const c of rows) {
      const pi = c.stripe_payment_intent_id ? await stripe.paymentIntents.retrieve(c.stripe_payment_intent_id).catch(() => null) : null;
      if (pi && pi.status === "succeeded") await finaliserCommande(c.id, pi);
      else if (!pi || pi.status !== "processing") await libererCommande(c.id, pi && pi.id);
    }
  } catch (e) { console.error("⚠️  Nettoyage paiements :", e.message); }
}
setTimeout(nettoyerPaiementsEnAttente, 60 * 1000);
setInterval(nettoyerPaiementsEnAttente, 10 * 60 * 1000);
 
// ---------------------- Formulaire de contact (page Aide) ---------------------- //
const envoisContact = new Map(); // limite anti-spam : 5 messages / 10 min par adresse IP
// ---------------------- Admin : préparation et expédition des commandes ---------------------- //
// Connexion admin séparée des comptes clients : mot de passe ADMIN_PASSWORD du fichier .env
// Cycle de vie d'une commande : depuis chaque statut, les seuls statuts suivants possibles (côté admin)
//   payee → preparee → expediee → livree → (client : retour_demande) → remboursee
//   annulee possible avant l'expédition (remboursement + stock rendu)
//   retour_demande → livree = retour refusé
const TRANSITIONS_ADMIN = {
  payee: ["preparee", "expediee", "annulee"],
  preparee: ["expediee", "annulee"],
  expediee: ["livree"],
  retour_demande: ["remboursee", "livree"]
};
const JOURS_AUTO_LIVREE = 10;   // sans info du transporteur, « livrée » automatiquement 10 jours après l'envoi
const JOURS_RETRACTATION = 14;  // délai légal de rétractation après la livraison
const TRANSPORTEURS = ["mondialrelay", "colissimo", "chronopost", "autre"];
const essaisAdmin = new Map(); // ip -> { n, jusqua } : blocage 15 min après 5 essais ratés

function exigerAdmin(req, res, next) {
  if (!req.session.admin) return res.status(401).json({ success: false, message: "Connexion admin requise" });
  next();
}

app.post("/api/admin/login", (req, res) => {
  const attendu = String(process.env.ADMIN_PASSWORD || "");
  if (attendu.length < 8) return res.status(500).json({ success: false, message: "Définis ADMIN_PASSWORD (8 caractères minimum) dans le fichier .env." });
  const ip = req.ip;
  const e = essaisAdmin.get(ip) || { n: 0, jusqua: 0 };
  if (e.jusqua > Date.now()) return res.status(429).json({ success: false, message: "Trop d'essais. Réessaie dans quelques minutes." });

  // Comparaison à temps constant (on compare les empreintes pour avoir la même longueur)
  const h = v => crypto.createHash("sha256").update(String(v)).digest();
  if (!crypto.timingSafeEqual(h(req.body.password || ""), h(attendu))) {
    e.n += 1;
    if (e.n >= 5) { e.n = 0; e.jusqua = Date.now() + 15 * 60 * 1000; }
    essaisAdmin.set(ip, e);
    return res.status(401).json({ success: false, message: "Mot de passe incorrect" });
  }
  essaisAdmin.delete(ip);
  const userId = req.session.userId;
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ success: false, message: "Erreur serveur" });
    if (userId) req.session.userId = userId;
    req.session.admin = true;
    res.json({ success: true });
  });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.admin = false;
  res.json({ success: true });
});

// Adresse de l'expéditeur imprimée sur les étiquettes (à remplir dans .env)
app.get("/api/admin/expediteur", exigerAdmin, (req, res) => {
  res.json({ success: true, expediteur: {
    nom: process.env.SHOP_NOM || "Varenba",
    adresse: process.env.SHOP_ADRESSE || "",
    code_postal: process.env.SHOP_CODE_POSTAL || "",
    ville: process.env.SHOP_VILLE || "",
    pays: process.env.SHOP_PAYS || "France",
    telephone: process.env.SHOP_TELEPHONE || ""
  } });
});

app.get("/api/admin/commandes", exigerAdmin, (req, res) => {
  db.query(
    `SELECT c.id, c.numero, c.total, c.statut, c.articles, c.livraison, c.created_at, c.transporteur, c.numero_suivi, c.expediee_le,
            c.livree_le, c.retour_motif, c.montant_rembourse, u.email
     FROM commandes c LEFT JOIN users u ON u.id = c.user_id WHERE c.statut NOT IN ('en_attente', 'echouee') ORDER BY c.created_at DESC, c.id DESC`,
    async (err, rows) => {
      if (err) return res.status(500).json({ success: false, message: "Erreur MySQL" });
      const hist = await historiques(rows.map(c => c.id)).catch(() => ({}));
      res.json({ success: true, transitions: TRANSITIONS_ADMIN, commandes: rows.map(c => {
        let articles = [], livraison = null;
        try { articles = JSON.parse(c.articles || "[]"); } catch (e) {}
        try { livraison = c.livraison ? JSON.parse(c.livraison) : null; } catch (e) {}
        return { numero: c.numero, total: c.total, statut: c.statut, date: c.created_at, articles, livraison, email: c.email,
                 transporteur: c.transporteur, numeroSuivi: c.numero_suivi, expedieeLe: c.expediee_le,
                 livreeLe: c.livree_le, retourMotif: c.retour_motif, montantRembourse: c.montant_rembourse, historique: hist[c.id] || [] };
      }) });
    }
  );
});

// Changer le statut d'une commande (seulement vers une étape autorisée)
//  - expediee : transporteur + numéro de suivi obligatoires
//  - annulee : remboursement Stripe complet + stock rendu
//  - remboursee : montant à rembourser (centimes, partiel possible si article abîmé) + stock rendu
app.post("/api/admin/commandes/:numero/statut", exigerAdmin, async (req, res) => {
  const statut = String(req.body.statut || "");
  const note = String(req.body.note || "").trim().slice(0, 255) || null;
  try {
    const [rows] = await db.promise().query("SELECT * FROM commandes WHERE numero = ?", [req.params.numero]);
    const c = rows[0];
    if (!c) return res.status(404).json({ success: false, message: "Commande introuvable" });
    if (!(TRANSITIONS_ADMIN[c.statut] || []).includes(statut)) {
      return res.status(409).json({ success: false, message: `Impossible de passer de « ${c.statut} » à « ${statut} ».` });
    }

    if (statut === "expediee") {
      const transporteur = TRANSPORTEURS.includes(req.body.transporteur) ? req.body.transporteur : null;
      const suivi = String(req.body.numeroSuivi || "").trim().slice(0, 80) || null;
      if (!transporteur || !suivi) return res.status(400).json({ success: false, message: "Indique le transporteur et le numéro de suivi." });
      await db.promise().query("UPDATE commandes SET statut = 'expediee', transporteur = ?, numero_suivi = ?, expediee_le = NOW() WHERE id = ?", [transporteur, suivi, c.id]);
      await ajouterHistorique(c.id, "expediee", note, "admin");

    } else if (statut === "annulee" || statut === "remboursee") {
      const reste = c.total - (c.montant_rembourse || 0);
      const montant = statut === "annulee" ? reste : parseInt(req.body.montant, 10);
      if (!Number.isInteger(montant) || montant < 0 || montant > reste) {
        return res.status(400).json({ success: false, message: `Montant à rembourser invalide (maximum ${(reste / 100).toFixed(2)} €).` });
      }
      if (montant > 0) {
        if (!stripe) return res.status(503).json({ success: false, message: "Stripe indisponible : remboursement impossible." });
        if (!c.stripe_payment_intent_id) return res.status(400).json({ success: false, message: "Paiement Stripe introuvable pour cette commande." });
        await stripe.refunds.create({ payment_intent: c.stripe_payment_intent_id, amount: montant });
      }
      // Le remboursement est fait : on enregistre, puis on remet les articles en stock
      await db.promise().query("UPDATE commandes SET statut = ?, montant_rembourse = montant_rembourse + ?, stock_reserve = NULL WHERE id = ?", [statut, montant, c.id]);
      let stock = [];
      try { stock = JSON.parse(c.stock_reserve || "[]"); } catch (e) {}
      if (req.body.remettreEnStock !== false) await rendreStock(stock);
      await ajouterHistorique(c.id, statut, (montant ? `${(montant / 100).toFixed(2)} € remboursés` : "Rien remboursé") + (note ? " · " + note : ""), "admin");

    } else if (statut === "livree") {
      // livree depuis retour_demande = retour refusé : on garde la date de livraison d'origine
      await db.promise().query("UPDATE commandes SET statut = 'livree', livree_le = COALESCE(livree_le, NOW()) WHERE id = ?", [c.id]);
      await ajouterHistorique(c.id, "livree", c.statut === "retour_demande" ? "Retour refusé" + (note ? " · " + note : "") : note, "admin");

    } else {
      await db.promise().query("UPDATE commandes SET statut = ? WHERE id = ?", [statut, c.id]);
      await ajouterHistorique(c.id, statut, note, "admin");
    }
    res.json({ success: true });
  } catch (e) {
    console.error("Erreur changement de statut :", e.message);
    res.status(500).json({ success: false, message: e.type && e.type.startsWith("Stripe") ? "Stripe : " + e.message : "Erreur serveur" });
  }
});

// « Livrée » automatiquement JOURS_AUTO_LIVREE jours après l'expédition (vérifié toutes les heures)
async function livrerAutomatiquement() {
  try {
    const [rows] = await db.promise().query(
      "SELECT id FROM commandes WHERE statut = 'expediee' AND expediee_le < NOW() - INTERVAL ? DAY", [JOURS_AUTO_LIVREE]);
    for (const r of rows) {
      await db.promise().query("UPDATE commandes SET statut = 'livree', livree_le = NOW() WHERE id = ? AND statut = 'expediee'", [r.id]);
      await ajouterHistorique(r.id, "livree", `Automatique (${JOURS_AUTO_LIVREE} jours après l'envoi)`, "systeme");
    }
  } catch (e) { console.error("⚠️  Livraison automatique :", e.message); }
}
setTimeout(livrerAutomatiquement, 30 * 1000);
setInterval(livrerAutomatiquement, 60 * 60 * 1000);

// Historique de plusieurs commandes d'un coup : { commande_id: [ {statut, note, date} ] }
async function historiques(ids) {
  if (!ids.length) return {};
  const [h] = await db.promise().query("SELECT commande_id, statut, note, par, created_at FROM commande_historique WHERE commande_id IN (?) ORDER BY created_at, id", [ids]);
  const parCommande = {};
  h.forEach(x => (parCommande[x.commande_id] = parCommande[x.commande_id] || []).push({ statut: x.statut, note: x.note, par: x.par, date: x.created_at }));
  return parCommande;
}

// ---------------------- Avis clients ---------------------- //
// Règles : seul un client dont la commande contenant le produit est LIVRÉE peut donner son avis (« achat vérifié »),
// un avis par produit. Les avis négatifs ne sont jamais masqués pour cette raison : l'admin ne masque que
// les insultes, le spam ou le hors-sujet (obligation légale : pas de tri des avis selon la note).
const COUPES = ["petit", "normal", "grand"];
const STATUTS_RECUS = ["livree", "retour_demande", "remboursee"];

// Produits que le client a reçus (id → taille achetée)
async function produitsRecus(userId) {
  const [rows] = await db.promise().query("SELECT articles FROM commandes WHERE user_id = ? AND statut IN (?)", [userId, STATUTS_RECUS]);
  const recus = new Map();
  rows.forEach(r => {
    let articles = [];
    try { articles = JSON.parse(r.articles || "[]"); } catch (e) {}
    articles.forEach(a => { if (a.productId) recus.set(Number(a.productId), a.taille || ""); });
  });
  return recus;
}

// Avis visibles d'un produit + moyenne, répartition des notes et ressenti sur la taille
app.get("/api/avis/:productId", async (req, res) => {
  const productId = parseInt(req.params.productId, 10);
  if (!Number.isInteger(productId)) return res.status(400).json({ success: false, message: "Produit invalide" });
  try {
    const [rows] = await db.promise().query(
      `SELECT a.note, a.commentaire, a.taille, a.coupe, a.created_at, u.prenom, u.nom
       FROM avis a JOIN users u ON u.id = a.user_id
       WHERE a.product_id = ? AND a.visible = 1 ORDER BY a.created_at DESC, a.id DESC`, [productId]);
    const total = rows.length;
    const repartition = [5, 4, 3, 2, 1].map(n => ({ note: n, nb: rows.filter(r => r.note === n).length }));
    const coupe = Object.fromEntries(COUPES.map(c => [c, rows.filter(r => r.coupe === c).length]));
    res.json({
      success: true, total,
      moyenne: total ? Math.round(rows.reduce((t, r) => t + r.note, 0) / total * 10) / 10 : null,
      repartition, coupe,
      avis: rows.map(r => ({
        auteur: (String(r.prenom || "Client").trim() + " " + String(r.nom || "").trim().charAt(0).toUpperCase() + (r.nom ? "." : "")).trim(),
        note: r.note, commentaire: r.commentaire || "", taille: r.taille || "", coupe: r.coupe || "", date: r.created_at
      }))
    });
  } catch (e) {
    console.error("Erreur avis :", e.message);
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});

// Pour « Mes commandes » : produits reçus et déjà notés par le client connecté
app.get("/api/mes-avis", async (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
  try {
    const [rows] = await db.promise().query("SELECT product_id FROM avis WHERE user_id = ?", [userId]);
    const recus = await produitsRecus(userId);
    res.json({ success: true, dejaNotes: rows.map(r => Number(r.product_id)), aNoter: [...recus.keys()] });
  } catch (e) {
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});

app.post("/api/avis", async (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Connecte-toi pour donner ton avis." });
  const productId = parseInt(req.body.productId, 10);
  const note = parseInt(req.body.note, 10);
  const commentaire = String(req.body.commentaire ?? "").trim().slice(0, 1000);
  const coupe = COUPES.includes(req.body.coupe) ? req.body.coupe : null;
  if (!Number.isInteger(productId)) return res.status(400).json({ success: false, message: "Produit invalide." });
  if (!(note >= 1 && note <= 5)) return res.status(400).json({ success: false, message: "Choisis une note de 1 à 5 étoiles." });
  if (commentaire && commentaire.length < 5) return res.status(400).json({ success: false, message: "Ton commentaire est un peu court." });
  try {
    const recus = await produitsRecus(userId);
    if (!recus.has(productId)) {
      return res.status(403).json({ success: false, message: "Tu pourras donner ton avis une fois ta commande livrée." });
    }
    await db.promise().query(
      "INSERT INTO avis (product_id, user_id, note, commentaire, taille, coupe) VALUES (?, ?, ?, ?, ?, ?)",
      [productId, userId, note, commentaire || null, String(recus.get(productId) || "").slice(0, 20) || null, coupe]);
    res.json({ success: true });
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Tu as déjà donné ton avis sur ce produit." });
    console.error("Erreur ajout avis :", e.message);
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});

// Admin : tous les avis (même masqués) et modération
app.get("/api/admin/avis", exigerAdmin, async (req, res) => {
  try {
    const [rows] = await db.promise().query(
      `SELECT a.id, a.product_id, a.note, a.commentaire, a.taille, a.coupe, a.visible, a.created_at, u.email, p.nom AS produit
       FROM avis a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN products p ON p.id = a.product_id
       ORDER BY a.created_at DESC, a.id DESC`);
    res.json({ success: true, avis: rows });
  } catch (e) {
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});
app.post("/api/admin/avis/:id/visible", exigerAdmin, async (req, res) => {
  try {
    const [r] = await db.promise().query("UPDATE avis SET visible = ? WHERE id = ?", [req.body.visible ? 1 : 0, parseInt(req.params.id, 10)]);
    if (!r.affectedRows) return res.status(404).json({ success: false, message: "Avis introuvable" });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});

// ---------------------- Newsletter ---------------------- //
app.post("/newsletter", (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 255);
  if (!isValidEmail(email)) return res.status(400).json({ success: false, message: "Adresse e-mail invalide" });

  const userId = req.session.userId || null;
  // Déjà inscrit : on répond pareil (on ne révèle pas quels e-mails sont inscrits)
  db.query("INSERT IGNORE INTO newsletter (email, user_id) VALUES (?, ?)", [email, userId], err => {
    if (err) return res.status(500).json({ success: false, message: "Erreur serveur" });
    if (userId) db.query("UPDATE users SET newsletter = 1 WHERE id = ?", [userId], () => {});
    res.json({ success: true });
  });
});

app.post("/api/contact", (req, res) => {
  const { nom, email, sujet, message, site } = req.body;
  if (site) return res.json({ success: true }); // champ piège rempli = robot, on ignore
 
  const ip = req.ip;
  const maintenant = Date.now();
  const recents = (envoisContact.get(ip) || []).filter(t => maintenant - t < 10 * 60 * 1000);
  if (recents.length >= 5) return res.status(429).json({ success: false, message: "Trop de messages envoyés, réessaie dans quelques minutes." });
 
  if (!nom || !email || !message || !String(message).trim()) {
    return res.status(400).json({ success: false, message: "Nom, email et message sont obligatoires." });
  }
  if (!isValidEmail(String(email))) return res.status(400).json({ success: false, message: "Adresse email invalide." });
 
  db.query(
    "INSERT INTO messages_support (user_id, nom, email, sujet, message) VALUES (?, ?, ?, ?, ?)",
    [req.session.userId || null, String(nom).slice(0, 100), String(email).slice(0, 255), String(sujet || "Autre").slice(0, 50), String(message).slice(0, 2000)],
    err => {
      if (err) return res.status(500).json({ success: false, message: "Erreur serveur, réessaie plus tard." });
      recents.push(maintenant);
      envoisContact.set(ip, recents);
      console.log(`📩 Nouveau message support de ${email} (${sujet})`);
      res.json({ success: true });
    }
  );
});
 
app.get("/api/commandes", async (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
  try {
    const [rows] = await db.promise().query(
      `SELECT id, numero, total, statut, articles, livraison, created_at, transporteur, numero_suivi, expediee_le,
              livree_le, retour_motif, montant_rembourse
       FROM commandes WHERE user_id = ? AND statut NOT IN ('en_attente', 'echouee') ORDER BY created_at DESC, id DESC`, [userId]);
    const hist = await historiques(rows.map(c => c.id));
    const commandes = rows.map(c => {
      let articles = [], livraison = null;
      try { articles = JSON.parse(c.articles || "[]"); } catch (e) {}
      try { livraison = c.livraison ? JSON.parse(c.livraison) : null; } catch (e) {}
      // Fin du délai de rétractation (14 jours après la livraison)
      const finRetour = c.livree_le ? new Date(new Date(c.livree_le).getTime() + JOURS_RETRACTATION * 86400000) : null;
      return {
        numero: c.numero, total: c.total, statut: c.statut, date: c.created_at, articles, livraison,
        transporteur: c.transporteur, numeroSuivi: c.numero_suivi, expedieeLe: c.expediee_le, livreeLe: c.livree_le,
        retourMotif: c.retour_motif, montantRembourse: c.montant_rembourse,
        retourPossibleJusquau: c.statut === "livree" && finRetour > new Date() ? finRetour : null,
        adresseRetour: c.statut === "retour_demande" ? adresseRetour() : null,
        historique: (hist[c.id] || []).map(h => ({ statut: h.statut, date: h.date }))
      };
    });
    res.json({ success: true, commandes });
  } catch (e) {
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});

function adresseRetour() {
  return { nom: process.env.SHOP_NOM || "Varenba", adresse: process.env.SHOP_ADRESSE || "",
           code_postal: process.env.SHOP_CODE_POSTAL || "", ville: process.env.SHOP_VILLE || "", pays: process.env.SHOP_PAYS || "France" };
}

// Le client demande un retour (droit de rétractation) : 14 jours max après la livraison
const MOTIFS_RETOUR = ["Taille trop petite", "Taille trop grande", "Ne me plaît pas", "Article abîmé ou défectueux", "Erreur d'article", "Autre"];
app.post("/api/commandes/:numero/retour", async (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
  const motif = MOTIFS_RETOUR.includes(req.body.motif) ? req.body.motif : null;
  if (!motif) return res.status(400).json({ success: false, message: "Choisis un motif de retour." });
  const precision = String(req.body.precision || "").trim().slice(0, 150);
  try {
    const [rows] = await db.promise().query("SELECT id, statut, livree_le FROM commandes WHERE numero = ? AND user_id = ?", [req.params.numero, userId]);
    const c = rows[0];
    if (!c) return res.status(404).json({ success: false, message: "Commande introuvable" });
    if (c.statut !== "livree") return res.status(409).json({ success: false, message: "Un retour n'est possible qu'une fois la commande livrée." });
    if (!c.livree_le || Date.now() - new Date(c.livree_le).getTime() > JOURS_RETRACTATION * 86400000) {
      return res.status(409).json({ success: false, message: `Le délai de retour de ${JOURS_RETRACTATION} jours est dépassé.` });
    }
    const texte = motif + (precision ? " : " + precision : "");
    await db.promise().query("UPDATE commandes SET statut = 'retour_demande', retour_motif = ? WHERE id = ? AND statut = 'livree'", [texte, c.id]);
    await ajouterHistorique(c.id, "retour_demande", texte, "client");
    res.json({ success: true, adresseRetour: adresseRetour() });
  } catch (e) {
    res.status(500).json({ success: false, message: "Erreur serveur" });
  }
});

app.get("/paiements", (req, res) => {
  const userId = req.session.userId;
  if (!userId) return res.status(401).json({ success: false, message: "Non connecté" });
 
  db.query(
    "SELECT brand, last4, montant, status, created_at FROM paiements WHERE user_id = ? ORDER BY created_at DESC",
    [userId],
    (err, results) => {
      if (err) return res.status(500).json({ success: false, message: (console.error("Erreur MySQL :", err.message), "Erreur serveur") });
      res.json({ success: true, paiements: results });
    }
  );
});
 
// ---------------------- Lancement du serveur ---------------------- //
app.listen(port, () => console.log(`🚀 Serveur lancé : http://localhost:${port}`));
 


