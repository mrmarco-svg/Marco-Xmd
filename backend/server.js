const express = require("express");
const path = require("path");
const crypto = require("crypto");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const config = require("./config.json");

const app = express();
const PORT = Number(process.env.PORT) || 10000;
const PUBLIC_DIR = path.join(__dirname, "..", "frontend", "public");
const ADMIN_CODE = process.env.ADMIN_CODE || "";
const ADMIN_SESSION_TTL = 60 * 60;

// Render/Cloudflare transmettent l'adresse IP du client via un proxy.
// La valeur 1 évite que le rate limiter utilise l'IP du proxy pour tout le monde.
app.set("trust proxy", 1);
app.disable("x-powered-by");

// Protection HTTP de base. Les ressources externes utilisées par la page
// sont autorisées explicitement par la CSP ci-dessous.
app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                baseUri: ["'self'"],
                objectSrc: ["'none'"],
                frameAncestors: ["'self'"],
                scriptSrc: ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", "https://cdn.jsdelivr.net", "https://unpkg.com", "https://esm.sh"],
                frameSrc: ["'self'", "https://www.youtube.com", "https://www.youtube-nocookie.com"],
                mediaSrc: ["'self'", "https://*.googlevideo.com", "blob:", "data:"],
                scriptSrcAttr: ["'unsafe-inline'"],
                styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net"],
                fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "data:"],
                imgSrc: ["'self'", "https:", "data:", "blob:"],
                connectSrc: ["'self'", "https://api.github.com", "https://btavjbuzreapisdnmetv.supabase.co"],
                formAction: ["'self'"],
                upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null
            }
        },
        crossOriginEmbedderPolicy: false
    })
);

app.use((req, res, next) => {
    if (req.method === "POST" && req.path === "/api/voice/generer") {
        return express.json({ limit: "24kb" })(req, res, next);
    }
    return next();
});
app.use(express.json({ limit: "5kb" }));
app.use(express.urlencoded({ extended: false, limit: "5kb" }));

app.get("/api/config", (req, res) => {
    res.json({
        supabaseUrl: process.env.SUPABASE_URL || "https://btavjbuzreapisdnmetv.supabase.co",
        supabaseKey: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || ""
    });
});

// Endpoint minimal pour Render, Cron-job.org et les moniteurs externes.
app.get("/health", (_req, res) => res.status(200).json({ ok: true }));

// Façade publique versionnée : elle applique sa propre authentification,
// ses permissions, ses quotas et ses journaux sans réexporter les routeurs internes.
app.use(require("./public-api.js"));

const generalApiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Trop de requêtes. Réessayez dans quelques minutes." }
});

const voiceGenerationLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Limite de génération vocale atteinte. Réessayez plus tard." }
});

const connectionLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 8,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipSuccessfulRequests: false,
    message: { error: "Trop de tentatives de connexion. Réessayez dans 10 minutes." }
});

const adminLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Trop de requêtes administratives. Réessayez plus tard." }
});

// Notifications Web Push : les abonnements sont créés depuis la PWA.
app.use("/api/push", generalApiLimiter, require("./push-routes.js"));

function safeEqual(left, right) {
    const a = Buffer.from(String(left));
    const b = Buffer.from(String(right));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function signAdminSession(expiresAt) {
    const payload = String(expiresAt);
    const signature = crypto.createHmac("sha256", ADMIN_CODE).update(payload).digest("hex");
    return `${payload}.${signature}`;
}

function readCookie(req, name) {
    const cookies = String(req.headers.cookie || "").split(";");
    const entry = cookies.find(item => item.trim().startsWith(`${name}=`));
    return entry ? decodeURIComponent(entry.trim().slice(name.length + 1)) : "";
}

function hasAdminSession(req) {
    if (!ADMIN_CODE) return false;
    const token = readCookie(req, "marco_admin");
    const separator = token.lastIndexOf(".");
    if (separator < 1) return false;
    const expiresAt = Number(token.slice(0, separator));
    const signature = token.slice(separator + 1);
    return Number.isFinite(expiresAt) && expiresAt > Math.floor(Date.now() / 1000)
        && safeEqual(signature, signAdminSession(expiresAt).split(".")[1]);
}

function adminAuth(req, res, next) {
    if (!ADMIN_CODE) {
        console.error("❌ ADMIN_CODE est absent : accès admin désactivé.");
        return res.status(503).json({ error: "Administration non configurée." });
    }
    if (!hasAdminSession(req)) return res.status(401).json({ error: "Code administrateur requis." });
    return next();
}

// Les fichiers statiques ne consomment pas le quota API. Les dotfiles restent
// masqués par défaut afin d'éviter l'exposition accidentelle de fichiers cachés.
// Le site public reste entièrement accessible. Seul le parcours Admin du footer
// crée ce cookie temporaire avant d'ouvrir le dashboard.
app.post("/admin/login", adminLimiter, (req, res) => {
    if (!ADMIN_CODE) return res.status(503).json({ error: "Administration non configurée." });
    const submittedCode = String(req.body?.code || "");
    if (!safeEqual(submittedCode, ADMIN_CODE)) {
        return res.status(401).json({ error: "Code administrateur incorrect." });
    }
    const expiresAt = Math.floor(Date.now() / 1000) + ADMIN_SESSION_TTL;
    const cookieParts = [
        `marco_admin=${encodeURIComponent(signAdminSession(expiresAt))}`,
        "HttpOnly",
        "Path=/",
        `Max-Age=${ADMIN_SESSION_TTL}`,
        "SameSite=Lax"
    ];
    if (process.env.NODE_ENV === "production") cookieParts.push("Secure");
    res.setHeader("Set-Cookie", cookieParts.join("; "));
    return res.json({ success: true });
});

app.get("/admin", adminLimiter, adminAuth, (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});
app.get("/admin.html", adminLimiter, adminAuth, (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

// Pages compte utilisateur
app.get("/profile.html", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "profile.html")));
app.get("/history.html", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "history.html")));

// Fichiers .well-known (assetlinks.json pour TWA Android)
app.use("/.well-known", express.static(path.join(PUBLIC_DIR, ".well-known"), {
    dotfiles: "allow",
    index: false,
    maxAge: "1h"
}));

// SDK MediaPipe versionné et servi depuis l’application (aucun CDN d’exécution).
app.use("/vendor/mediapipe/tasks-vision/1.2.3", express.static(path.join(__dirname, "..", "node_modules", "@mediapipe", "tasks-vision"), {
    dotfiles: "ignore",
    index: false,
    maxAge: process.env.NODE_ENV === "production" ? "1y" : 0,
    immutable: process.env.NODE_ENV === "production"
}));

app.use(express.static(PUBLIC_DIR, {
    dotfiles: "ignore",
    index: false,
    maxAge: process.env.NODE_ENV === "production" ? "1h" : 0
}));

// Dashboard admin : toutes les routes restent compatibles avec admin-routes.js.
app.use("/api/admin", adminLimiter, adminAuth, require("./admin-routes.js"));

const startServer = (startBotFunc, sessionsMap) => {
    // ---------- Pairing code ----------
    app.get("/pair", connectionLimiter, async (req, res) => {
        let num = req.query.number;
        if (!num) return res.status(400).json({ error: "Numéro requis (?number=509...)" });

        num = String(num).replace(/[^0-9]/g, "");
        if (num.length < 10 || num.length > 15) {
            return res.status(400).json({ error: "Numéro invalide." });
        }

        let sock;
        try {
            if (sessionsMap.has(num) && sessionsMap.get(num).isReady) {
                return res.status(400).json({ error: "Cette session est déjà active." });
            }

            sock = await startBotFunc(num, { forcePairing: true });
            const code = await new Promise((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error("Timeout génération code")), 60_000);
                const onPairingCode = (codeValue) => {
                    clearTimeout(timeout);
                    resolve(codeValue);
                };
                sock.ev.once("pairing-code", onPairingCode);
            });

            res.json({ code });
        } catch (err) {
            console.error(`❌ Erreur Pairing pour ${num}:`, err);
            if (sock) {
                try { sock.end(); sock.ev.removeAllListeners(); } catch {}
                sessionsMap.delete(num);
            }
            res.status(500).json({ error: err.message || "Erreur pairing" });
        }
    });

    // ---------- QR Code ----------
    app.get("/qr", connectionLimiter, async (req, res) => {
        let num = req.query.number;
        if (!num) return res.status(400).json({ error: "Numéro requis" });

        num = String(num).replace(/[^0-9]/g, "");
        if (num.length < 10 || num.length > 15) {
            return res.status(400).json({ error: "Numéro invalide." });
        }

        const QRCode = require("qrcode");
        const oldSock = sessionsMap.get(num);
        if (oldSock) {
            try { oldSock.end(); oldSock.ev.removeAllListeners(); } catch {}
            sessionsMap.delete(num);
        }

        let sock;
        try {
            sock = await startBotFunc(num, { needQR: true });
            const rawQR = await sock._qrPromise;
            const qrImage = await QRCode.toDataURL(rawQR, { width: 300 });
            res.json({ qr: qrImage });
        } catch (err) {
            console.error(`❌ Erreur QR pour ${num}:`, err);
            if (sock) {
                try { sock.end(); sock.ev.removeAllListeners(); } catch {}
                sessionsMap.delete(num);
            }
            res.status(500).json({ error: err.message || "Erreur QR" });
        }
    });

    // ---------- Statut public ----------
    app.get("/status", generalApiLimiter, (req, res) => {
        if (req.query.json === "1" || req.headers.accept?.includes("application/json")) {
            const active = Array.from(sessionsMap.keys());
            return res.json({
                botName: config.botName,
                activeSessionsCount: active.length,
                sessions: active
            });
        }
        res.sendFile(path.join(PUBLIC_DIR, "status.html"));
    });

    // ---------- Outils ----------
    app.use(generalApiLimiter, require("./video_downloader/routes.js"));
    app.use("/tools/video", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "video")));
    app.use("/video_downloader", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "video")));
    app.get("/video_downloader.html", (req, res) => res.redirect("/tools/video/"));
    app.use("/tools/porn", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "porn")));

    app.use(["/api/voice/generer", "/api/voice/clone"], voiceGenerationLimiter);
    app.use(generalApiLimiter, require("./voice_studio/routes.js"));
    app.use("/tools/voice", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "voice")));
    app.use("/voice_studio", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "voice")));
    app.get("/voice_studio.html", (req, res) => res.redirect("/tools/voice/"));

    app.use("/tools/remove-bg", express.static(path.join(PUBLIC_DIR, "tools", "remove-bg")));

    app.use(generalApiLimiter, require("./marco_lyrics/routes.js"));
    app.use(generalApiLimiter, require("./watch/routes.js"));
    app.use("/api/watch", generalApiLimiter, require("./watch/proxy.js"));
    app.use("/tools/watch", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "watch")));
    app.get("/watch.html", (req, res) => res.redirect("/tools/watch/"));
    app.use("/tools/lyrics", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "lyrics")));
    app.use("/marco_lyrics", express.static(path.join(__dirname, "..", "frontend", "public", "tools", "lyrics")));
    app.get("/marco_lyrics.html", (req, res) => res.redirect("/tools/lyrics/"));

    // ---------- Accueil public, connexion et 404 ----------
    app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "home.html")));
    app.get("/connexion", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "auth.html")));
    app.get("/login", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "auth.html")));
    app.get("/dashboard", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html")));
    app.use((req, res) => {
        res.status(404).sendFile(path.join(PUBLIC_DIR, "404.html"));
    });

    const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(`🌍 Serveur Web de ${config.botName} sur le port ${PORT}`);
    });
    server.on("error", (err) => console.error("❌ Erreur serveur:", err.message));

    return server;
};

module.exports = { app, startServer };
