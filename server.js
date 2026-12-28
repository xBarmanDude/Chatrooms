const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const session = require("express-session");
const cloudinary = require("cloudinary").v2;
const multer = require("multer");
const MongoStore = require("connect-mongo");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const userSocketMap = new Map(); // username -> Set<socketId>
const onlineUsers = new Map();   // socketId -> username

function addUserSocket(username, socketId) {
    if (!userSocketMap.has(username)) userSocketMap.set(username, new Set());
    userSocketMap.get(username).add(socketId);
    onlineUsers.set(socketId, username);
}

function removeUserSocket(socketId) {
    const username = onlineUsers.get(socketId);
    if (!username) return { username: null, wentOffline: false };
    onlineUsers.delete(socketId);
    const sockets = userSocketMap.get(username);
    if (sockets) {
        sockets.delete(socketId);
        if (sockets.size === 0) {
            userSocketMap.delete(username);
            return { username, wentOffline: true };
        }
    }
    return { username, wentOffline: false };
}

function isUserOnline(username) {
    const sockets = userSocketMap.get(username);
    return Boolean(sockets && sockets.size > 0);
}

function emitToUser(username, event, payload) {
    const sockets = userSocketMap.get(username);
    if (!sockets) return;
    for (const sid of sockets) {
        io.to(sid).emit(event, payload);
    }
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
const crypto = require("crypto");
const { AccessToken } = require("livekit-server-sdk");
const webpush = require('web-push');

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";

const MONGODB_URI = process.env.MONGODB_URI || "mongodb+srv://xBarmanDude:renderer425@cluster0.3mlsxhc.mongodb.net/chatapp?appName=Cluster0";
const SESSION_SECRET = process.env.SESSION_SECRET || "chatapp_secret";
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || "BJcFZ9-DOXiATq4if51Pgw9eirLRgbE_fbkxOo4kb5LFY1kzi5vprKKIUU8mOpztltKGnvlD4LOEJnuD-HgXak8";
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || "OjV_FojsHyiWNHkdH32YKGZTcoak259DmPlItc9dEB4";
const VAPID_EMAIL = process.env.VAPID_EMAIL || "mailto:chatrooms@app.com";
const LIVEKIT_URL = process.env.LIVEKIT_URL || "wss://chatrooms-hqgn1eok.livekit.cloud";
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || "APIi5o7UJ55Rn6Y";
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || "XZCFplSsfLoPFf5seePPtTkOhfYO546mBVTf1u6QOMrO";

webpush.setVapidDetails(VAPID_EMAIL, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

mongoose.connect(MONGODB_URI)
    .then(() => console.log("MongoDB connected"))
    .catch((err) => console.error("MongoDB connection error:", err.message));

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "dfdpgmrtz",
    api_key: process.env.CLOUDINARY_API_KEY || "149859293988411",
    api_secret: process.env.CLOUDINARY_API_SECRET || "zTciMovkqHrtN6rVQNXjS3N_DL8"
});

const upload = multer({ storage: multer.memoryStorage() });

const Message = mongoose.model("Message", new mongoose.Schema({
    name: String,
    avatar: { type: String, default: "" },
    msg: String,
    room: String,
    to: String,
    isDM: { type: Boolean, default: false },
    isGroup: { type: Boolean, default: false },
    groupId: { type: String, default: "" },
    type: { type: String, default: "text" }, // "text" | "call"
    callMeta: {
        status: String,      // "completed" | "missed"
        durationSec: Number,
        caller: String
    },
    seenBy: { type: [String], default: [] },
    time: { type: Date, default: Date.now },
    edited: { type: Boolean, default: false },
    reactions: { type: Map, of: [String], default: new Map() },
    replyTo: { id: String, name: String, msg: String }
}));

const User = mongoose.model("User", new mongoose.Schema({
    username: { type: String, unique: true },
    email: { type: String, default: "" },
    googleId: { type: String, default: "" },
    authProvider: { type: String, default: "local" },
    password: String,
    avatar: { type: String, default: "" },
    bio: { type: String, default: "" },
    contacts: { type: [String], default: [] },
    incomingRequests: { type: [String], default: [] },
    outgoingRequests: { type: [String], default: [] },
    lastSeen: Date
}));

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getGoogleCallbackUrl(req) {
    if (process.env.GOOGLE_CALLBACK_URL) return process.env.GOOGLE_CALLBACK_URL;
    const proto = req.get("x-forwarded-proto") || req.protocol || "https";
    return `${proto}://${req.get("host")}/auth/google/callback`;
}

const Group = mongoose.model("Group", new mongoose.Schema({
    name: { type: String, required: true },
    avatar: { type: String, default: "" },
    creator: { type: String, required: true },
    admins: { type: [String], default: [] },
    members: { type: [String], default: [] },
    createdAt: { type: Date, default: Date.now }
}));

const activeCallSessions = new Map(); // dmRoom -> { caller, peer, room, invitedAt, connectedAt }

async function sendPushToUser(username, payloadObj) {
    try {
        const doc = await PushSub.findOne({ username });
        const subs = doc?.subscriptions?.length
            ? doc.subscriptions
            : (doc?.subscription ? [doc.subscription] : []);
        if (subs.length === 0) return;

        const payload = JSON.stringify(payloadObj);
        const aliveSubs = [];
        for (const sub of subs) {
            try {
                await webpush.sendNotification(sub, payload);
                aliveSubs.push(sub);
            } catch (err) {
                if (err.statusCode !== 410 && err.statusCode !== 404) {
                    aliveSubs.push(sub);
                }
            }
        }
        if (aliveSubs.length !== subs.length) {
            await PushSub.updateOne(
                { username },
                {
                    subscriptions: aliveSubs,
                    subscription: aliveSubs[aliveSubs.length - 1] || null
                }
            );
        }
    } catch (err) {
        console.error("Push error:", err.message);
    }
}

async function isGroupMember(groupId, username) {
    if (!groupId || !username || !mongoose.isValidObjectId(groupId)) return null;
    const group = await Group.findById(groupId).lean();
    if (!group || !(group.members || []).includes(username)) return null;
    return group;
}

async function recordCallLog(dmRoom, caller, peer, status, durationSec = 0) {
    try {
        const senderDoc = await User.findOne({ username: caller }, "avatar").lean();
        const label = status === "completed"
            ? `Video call · ${formatCallDurServer(durationSec)}`
            : "Missed video call";
        const newMsg = await Message.create({
            name: caller,
            avatar: senderDoc?.avatar || "",
            msg: label,
            room: dmRoom,
            to: peer,
            isDM: true,
            type: "call",
            callMeta: { status, durationSec, caller }
        });
        io.to(dmRoom).emit("message", newMsg);
    } catch (err) {
        console.error("recordCallLog error:", err);
    }
}

function formatCallDurServer(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m > 0) return `${m}m ${rem}s`;
    return `${rem}s`;
}

async function getContactUsernames(me) {
    if (!me) return [];
    const userDoc = await User.findOne({ username: me }, "contacts").lean();
    return (userDoc?.contacts || []).filter(u => u && u !== me);
}

async function areInClique(userA, userB) {
    if (!userA || !userB || userA === userB) return false;
    const doc = await User.findOne({ username: userA }, "contacts").lean();
    return Boolean(doc?.contacts?.includes(userB));
}

async function emitOnlineContactsTo(username) {
    const contacts = await getContactUsernames(username);
    const onlineContacts = contacts.filter(c => isUserOnline(c));
    emitToUser(username, "onlineUsers", onlineContacts);
}

async function broadcastPresenceFor(username) {
    try {
        const contacts = await getContactUsernames(username);
        // Tell this user which of their contacts are online
        const myOnline = contacts.filter(c => isUserOnline(c));
        emitToUser(username, "onlineUsers", myOnline);
        // Tell each online contact about their updated online contact list
        for (const c of contacts) {
            if (isUserOnline(c)) {
                await emitOnlineContactsTo(c);
            }
        }
    } catch (err) {
        console.error("broadcastPresenceFor error:", err);
    }
}

function joinUserSocketsToRoom(username, room) {
    const sockets = userSocketMap.get(username);
    if (!sockets) return;
    for (const sid of sockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.join(room);
    }
}

const PushSub = mongoose.model("PushSub", new mongoose.Schema({
    username: { type: String, unique: true },
    subscription: Object,
    subscriptions: { type: [Object], default: [] }
}));

app.set("trust proxy", 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
const sessionMiddleware = session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: new MongoStore({
        mongoUrl: MONGODB_URI
    }),
    cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 }
});
app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);

app.get("/", (req, res) => {
    if (req.session.username) res.sendFile(__dirname + "/public/index.html");
    else res.sendFile(__dirname + "/public/login.html");
});

app.get("/index.html", (req, res) => {
    if (req.session.username) res.sendFile(__dirname + "/public/index.html");
    else res.redirect("/");
});

app.post("/register", async (req, res) => {
    try {
        const username = (req.body.username || "").trim();
        const email = (req.body.email || "").trim().toLowerCase();
        const password = (req.body.password || "").trim();
        if (!username || !password) return res.status(400).json({ error: "Username and password are required" });
        if (username.length < 2 || username.length > 24) {
            return res.status(400).json({ error: "Username must be 2–24 characters" });
        }
        if (!/^[a-zA-Z0-9._\- ]+$/.test(username)) {
            return res.status(400).json({ error: "Username can only contain letters, numbers, spaces, . _ -" });
        }
        if (password.length < 4) {
            return res.status(400).json({ error: "Password must be at least 4 characters" });
        }
        if (!email || !isValidEmail(email)) {
            return res.status(400).json({ error: "Please enter a valid email address" });
        }
        const [existingUser, existingEmail] = await Promise.all([
            User.findOne({ username: { $regex: `^${escapeRegex(username)}$`, $options: "i" } }).lean(),
            User.findOne({ email }).lean()
        ]);
        if (existingUser) return res.json({ error: "Username already taken" });
        if (existingEmail) return res.json({ error: "An account with this email already exists" });

        const hashed = await bcrypt.hash(password, 10);
        await User.create({ username, email, password: hashed, authProvider: "local" });
        req.session.username = username;
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Registration failed" });
    }
});

app.post("/login", async (req, res) => {
    try {
        const identifier = (req.body.username || req.body.identifier || "").trim();
        const password = (req.body.password || "").trim();
        if (!identifier || !password) return res.status(400).json({ error: "Username/email and password are required" });

        let user = await User.findOne({ username: identifier });
        if (!user && identifier.includes("@")) {
            user = await User.findOne({ email: identifier.toLowerCase() });
        }
        if (!user) return res.json({ error: "Account not found" });
        if (!user.password) {
            return res.json({ error: "This account uses Google Sign-In. Click 'Continue with Google' above." });
        }
        const match = await bcrypt.compare(password, user.password);
        if (!match) return res.json({ error: "Wrong password" });
        req.session.username = user.username;
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Login failed" });
    }
});

// ── GOOGLE OAUTH 2.0 ──
app.get("/auth/google", (req, res) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
        return res.redirect("/?auth_error=" + encodeURIComponent("Google Sign-In is not configured on the server yet"));
    }
    const state = crypto.randomBytes(16).toString("hex");
    req.session.oauthState = state;
    const redirectUri = getGoogleCallbackUrl(req);
    const params = new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        access_type: "online",
        prompt: "select_account",
        state
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

app.get("/auth/google/callback", async (req, res) => {
    try {
        const { code, state, error } = req.query;
        if (error) {
            return res.redirect("/?auth_error=" + encodeURIComponent("Google sign-in was cancelled"));
        }
        if (!code || !state || state !== req.session.oauthState) {
            return res.redirect("/?auth_error=" + encodeURIComponent("Invalid Google sign-in session. Please try again."));
        }
        delete req.session.oauthState;

        const redirectUri = getGoogleCallbackUrl(req);
        const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                code: String(code),
                client_id: GOOGLE_CLIENT_ID,
                client_secret: GOOGLE_CLIENT_SECRET,
                redirect_uri: redirectUri,
                grant_type: "authorization_code"
            })
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.access_token) {
            console.error("Google token error:", tokenData);
            return res.redirect("/?auth_error=" + encodeURIComponent("Could not verify Google account"));
        }

        const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
            headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });
        const profile = await profileRes.json();
        if (!profileRes.ok || !profile.sub || !profile.email) {
            return res.redirect("/?auth_error=" + encodeURIComponent("Could not read Google profile"));
        }

        const email = profile.email.toLowerCase();
        let user = await User.findOne({
            $or: [{ googleId: profile.sub }, { email }]
        });

        if (user) {
            let changed = false;
            if (!user.googleId) { user.googleId = profile.sub; changed = true; }
            if (!user.email) { user.email = email; changed = true; }
            if (!user.avatar && profile.picture) { user.avatar = profile.picture; changed = true; }
            if (changed) await user.save();
            req.session.username = user.username;
            return res.redirect("/");
        }

        req.session.pendingGoogleUser = {
            googleId: profile.sub,
            email,
            name: profile.name || "",
            picture: profile.picture || ""
        };
        return res.redirect("/choose-username.html");
    } catch (err) {
        console.error("Google callback error:", err);
        return res.redirect("/?auth_error=" + encodeURIComponent("Google sign-in failed. Please try again."));
    }
});

app.get("/auth/pending-google", (req, res) => {
    const p = req.session.pendingGoogleUser;
    if (!p) return res.status(404).json({ error: "No pending Google sign-in" });
    res.json({ email: p.email, name: p.name, picture: p.picture });
});

app.get("/auth/check-username", async (req, res) => {
    const u = (req.query.u || "").trim();
    if (u.length < 2 || u.length > 24) {
        return res.json({ available: false, error: "2–24 characters required" });
    }
    if (!/^[a-zA-Z0-9._\-]+$/.test(u)) {
        return res.json({ available: false, error: "Use letters, numbers, . _ -" });
    }
    const existing = await User.findOne({ username: { $regex: `^${escapeRegex(u)}$`, $options: "i" } }).lean();
    res.json({ available: !existing, error: existing ? "Already taken" : "" });
});

app.post("/auth/complete-google", async (req, res) => {
    try {
        const pending = req.session.pendingGoogleUser;
        if (!pending || !pending.googleId || !pending.email) {
            return res.status(400).json({ error: "Google session expired. Please sign in again." });
        }
        const username = (req.body.username || "").trim();
        if (username.length < 2 || username.length > 24) {
            return res.status(400).json({ error: "Username must be 2–24 characters" });
        }
        if (!/^[a-zA-Z0-9._\-]+$/.test(username)) {
            return res.status(400).json({ error: "Use only letters, numbers, . _ -" });
        }
        const [existingUser, existingEmail] = await Promise.all([
            User.findOne({ username: { $regex: `^${escapeRegex(username)}$`, $options: "i" } }).lean(),
            User.findOne({ $or: [{ googleId: pending.googleId }, { email: pending.email }] }).lean()
        ]);
        if (existingEmail) {
            delete req.session.pendingGoogleUser;
            req.session.username = existingEmail.username;
            return res.json({ success: true, username: existingEmail.username });
        }
        if (existingUser) {
            return res.json({ error: "That username is already taken" });
        }

        await User.create({
            username,
            email: pending.email,
            googleId: pending.googleId,
            authProvider: "google",
            avatar: pending.picture || ""
        });
        delete req.session.pendingGoogleUser;
        req.session.username = username;
        res.json({ success: true, username });
    } catch (err) {
        console.error("complete-google error:", err);
        res.status(500).json({ error: "Could not complete account setup" });
    }
});

app.get("/logout", (req, res) => {
    req.session.destroy();
    res.redirect("/");
});

app.get("/session", async (req, res) => {
    if (!req.session.username) return res.json({ username: "Anonymous", avatar: "", bio: "", email: "", hasPassword: false });
    const user = await User.findOne({ username: req.session.username }, "avatar bio email password").lean();
    res.json({
        username: req.session.username,
        avatar: user?.avatar || "",
        bio: user?.bio || "",
        email: user?.email || "",
        hasPassword: Boolean(user?.password)
    });
});

app.get("/users", async (req, res) => {
    if (!req.session.username) return res.json({ error: "Not logged in" });
    try {
        const contactNames = await getContactUsernames(req.session.username);
        if (contactNames.length === 0) return res.json([]);
        const users = await User.find(
            { username: { $in: contactNames } },
            "username avatar bio"
        ).lean();
        res.json(users);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to load contacts" });
    }
});

app.post("/clique/remove", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const target = (req.body.username || "").trim();
        if (!target || target === me) return res.status(400).json({ error: "Invalid username" });
        await Promise.all([
            User.updateOne({ username: me }, { $pull: { contacts: target } }),
            User.updateOne({ username: target }, { $pull: { contacts: me } })
        ]);
        emitToUser(me, "cliqueUpdated");
        emitToUser(target, "cliqueUpdated");
        await emitOnlineContactsTo(me);
        await emitOnlineContactsTo(target);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to remove from Clique" });
    }
});

// ── GROUPS API ──
app.get("/groups", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const groups = await Group.find({ members: req.session.username }).sort({ createdAt: -1 }).lean();
        res.json(groups);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to load groups" });
    }
});

app.post("/groups", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const name = (req.body.name || "").trim();
        const requested = Array.isArray(req.body.members) ? req.body.members : [];
        if (!name) return res.status(400).json({ error: "Group name is required" });
        if (name.length > 40) return res.status(400).json({ error: "Group name must be 40 characters or fewer" });

        const myContacts = new Set(await getContactUsernames(me));
        const validMembers = requested.filter(m => typeof m === "string" && myContacts.has(m));
        const uniqueMembers = Array.from(new Set([me, ...validMembers]));

        const group = await Group.create({
            name,
            creator: me,
            admins: [me],
            members: uniqueMembers
        });

        const roomKey = `group_${group._id}`;
        uniqueMembers.forEach(m => {
            joinUserSocketsToRoom(m, roomKey);
            emitToUser(m, "groupsUpdated");
        });
        res.json({ success: true, group });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to create group" });
    }
});

app.get("/groups/:id", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const group = await isGroupMember(req.params.id, req.session.username);
        if (!group) return res.status(404).json({ error: "Group not found" });
        const memberDocs = await User.find({ username: { $in: group.members } }, "username avatar bio").lean();
        res.json({ ...group, memberDetails: memberDocs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to load group" });
    }
});

app.post("/groups/:id/members", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const group = await isGroupMember(req.params.id, me);
        if (!group) return res.status(404).json({ error: "Group not found" });

        const target = (req.body.username || "").trim();
        if (!target) return res.status(400).json({ error: "Username required" });
        if ((group.members || []).includes(target)) {
            return res.status(400).json({ error: `${target} is already in this group` });
        }
        if (!(await areInClique(me, target))) {
            return res.status(403).json({ error: "You can only add people from your Clique" });
        }

        await Group.updateOne({ _id: group._id }, { $addToSet: { members: target } });
        const roomKey = `group_${group._id}`;
        joinUserSocketsToRoom(target, roomKey);
        const updated = await Group.findById(group._id).lean();
        updated.members.forEach(m => emitToUser(m, "groupsUpdated"));
        res.json({ success: true, group: updated });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to add member" });
    }
});

app.delete("/groups/:id/members/:username", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const target = (req.params.username || "").trim();
        const group = await isGroupMember(req.params.id, me);
        if (!group) return res.status(404).json({ error: "Group not found" });
        if (target !== me && !(group.admins || []).includes(me)) {
            return res.status(403).json({ error: "Only admins can remove members" });
        }

        await Group.updateOne(
            { _id: group._id },
            { $pull: { members: target, admins: target } }
        );
        const updated = await Group.findById(group._id);
        if (!updated || updated.members.length === 0) {
            await Group.deleteOne({ _id: group._id });
        } else if (updated.admins.length === 0) {
            updated.admins = [updated.members[0]];
            await updated.save();
        }
        const notifySet = new Set([...(group.members || []), target]);
        notifySet.forEach(m => emitToUser(m, "groupsUpdated"));
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to remove member" });
    }
});

app.post("/groups/:id/avatar", upload.single("avatar"), async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const group = await isGroupMember(req.params.id, me);
        if (!group) return res.status(404).json({ error: "Group not found" });
        if (!(group.admins || []).includes(me)) return res.status(403).json({ error: "Only admins can update group photo" });
        if (!req.file) return res.status(400).json({ error: "No image provided" });

        const result = await new Promise((resolve, reject) => {
            cloudinary.uploader.upload_stream(
                { folder: "group_avatars", resource_type: "image" },
                (error, result) => { if (error) reject(error); else resolve(result); }
            ).end(req.file.buffer);
        });
        await Group.updateOne({ _id: group._id }, { avatar: result.secure_url });
        group.members.forEach(m => emitToUser(m, "groupsUpdated"));
        res.json({ success: true, avatar: result.secure_url });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to upload group photo" });
    }
});

// ── MESSAGE HISTORY (PAGINATION & IN-CHAT SEARCH) ──
app.get("/messages/history", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const mode = (req.query.mode || "general").trim();
        const target = (req.query.target || "").trim();
        const before = (req.query.before || "").trim();
        const q = (req.query.q || "").trim();

        let filter = {};
        if (mode === "general") {
            filter = { room: "general", isDM: false, isGroup: { $ne: true } };
        } else if (mode === "dm") {
            if (!target || !(await areInClique(me, target))) {
                return res.status(403).json({ error: "Not in Clique" });
            }
            const dmRoom = [me, target].sort().join("_");
            filter = { room: dmRoom, isDM: true };
        } else if (mode === "group") {
            const group = await isGroupMember(target, me);
            if (!group) return res.status(403).json({ error: "Not a member of this group" });
            filter = { room: `group_${group._id}`, isGroup: true };
        } else {
            return res.status(400).json({ error: "Invalid chat mode" });
        }

        if (q) {
            filter.msg = { $regex: escapeRegex(q), $options: "i" };
            filter.type = { $ne: "call" };
            const results = await Message.find(filter).sort({ time: -1 }).limit(30).lean();
            return res.json({ messages: results, hasMore: false });
        }

        if (before) {
            const beforeDate = new Date(before);
            if (!isNaN(beforeDate.getTime())) {
                filter.time = { $lt: beforeDate };
            }
        }
        const limit = 30;
        const docs = await Message.find(filter).sort({ time: -1 }).limit(limit + 1).lean();
        const hasMore = docs.length > limit;
        const page = docs.slice(0, limit).reverse();
        res.json({ messages: page, hasMore });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to fetch history" });
    }
});

app.get("/search-users", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const q = (req.query.q || "").trim();
        if (!q) return res.json([]);
        const pattern = q.length === 1
            ? `^${escapeRegex(q)}$`
            : escapeRegex(q);
        const [myDoc, users] = await Promise.all([
            User.findOne({ username: me }, "contacts incomingRequests outgoingRequests").lean(),
            User.find(
                { username: { $regex: pattern, $options: "i", $ne: me } },
                "username avatar"
            ).limit(8).lean()
        ]);
        const contacts = new Set(myDoc?.contacts || []);
        const incoming = new Set(myDoc?.incomingRequests || []);
        const outgoing = new Set(myDoc?.outgoingRequests || []);
        const results = users.map(u => {
            let status = "none";
            if (contacts.has(u.username)) status = "connected";
            else if (incoming.has(u.username)) status = "incoming";
            else if (outgoing.has(u.username)) status = "outgoing";
            return { username: u.username, avatar: u.avatar || "", status };
        });
        res.json(results);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Search failed" });
    }
});

app.get("/clique/requests", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const myDoc = await User.findOne(
            { username: req.session.username },
            "incomingRequests outgoingRequests"
        ).lean();
        const inNames = myDoc?.incomingRequests || [];
        const outNames = myDoc?.outgoingRequests || [];
        const [incoming, outgoing] = await Promise.all([
            inNames.length ? User.find({ username: { $in: inNames } }, "username avatar").lean() : [],
            outNames.length ? User.find({ username: { $in: outNames } }, "username avatar").lean() : []
        ]);
        res.json({ incoming, outgoing });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to load requests" });
    }
});

app.post("/clique/request", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const target = (req.body.username || "").trim();
        if (!target || target === me) return res.status(400).json({ error: "Invalid username" });

        const [myDoc, targetDoc] = await Promise.all([
            User.findOne({ username: me }, "contacts incomingRequests outgoingRequests").lean(),
            User.findOne({ username: target }, "username contacts incomingRequests outgoingRequests").lean()
        ]);
        if (!targetDoc) return res.status(404).json({ error: "User not found" });
        if ((myDoc?.contacts || []).includes(target)) {
            return res.json({ success: true, status: "connected" });
        }

        // If target already sent us a request, accept mutually right away!
        if ((myDoc?.incomingRequests || []).includes(target)) {
            await Promise.all([
                User.updateOne(
                    { username: me },
                    {
                        $pull: { incomingRequests: target, outgoingRequests: target },
                        $addToSet: { contacts: target }
                    }
                ),
                User.updateOne(
                    { username: target },
                    {
                        $pull: { incomingRequests: me, outgoingRequests: me },
                        $addToSet: { contacts: me }
                    }
                )
            ]);
            const dmRoom = [me, target].sort().join("_");
            joinUserSocketsToRoom(me, dmRoom);
            joinUserSocketsToRoom(target, dmRoom);
            emitToUser(me, "cliqueUpdated");
            emitToUser(target, "cliqueUpdated");
            emitToUser(target, "cliqueAccepted", { from: me });
            await broadcastPresenceFor(me);
            await broadcastPresenceFor(target);
            return res.json({ success: true, status: "connected" });
        }

        if ((myDoc?.outgoingRequests || []).includes(target)) {
            return res.json({ success: true, status: "outgoing" });
        }

        await Promise.all([
            User.updateOne({ username: me }, { $addToSet: { outgoingRequests: target } }),
            User.updateOne({ username: target }, { $addToSet: { incomingRequests: me } })
        ]);
        emitToUser(me, "cliqueUpdated");
        emitToUser(target, "cliqueUpdated");
        emitToUser(target, "cliqueRequest", { from: me });
        res.json({ success: true, status: "outgoing" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to send invite" });
    }
});

app.post("/clique/accept", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const fromUser = (req.body.username || "").trim();
        if (!fromUser || fromUser === me) return res.status(400).json({ error: "Invalid username" });

        const myDoc = await User.findOne({ username: me }, "incomingRequests").lean();
        if (!(myDoc?.incomingRequests || []).includes(fromUser)) {
            return res.status(400).json({ error: "No pending request from this user" });
        }

        await Promise.all([
            User.updateOne(
                { username: me },
                {
                    $pull: { incomingRequests: fromUser, outgoingRequests: fromUser },
                    $addToSet: { contacts: fromUser }
                }
            ),
            User.updateOne(
                { username: fromUser },
                {
                    $pull: { incomingRequests: me, outgoingRequests: me },
                    $addToSet: { contacts: me }
                }
            )
        ]);
        const dmRoom = [me, fromUser].sort().join("_");
        joinUserSocketsToRoom(me, dmRoom);
        joinUserSocketsToRoom(fromUser, dmRoom);
        emitToUser(me, "cliqueUpdated");
        emitToUser(fromUser, "cliqueUpdated");
        emitToUser(fromUser, "cliqueAccepted", { from: me });
        await broadcastPresenceFor(me);
        await broadcastPresenceFor(fromUser);
        res.json({ success: true, status: "connected" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to accept invite" });
    }
});

app.post("/clique/decline", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const fromUser = (req.body.username || "").trim();
        if (!fromUser) return res.status(400).json({ error: "Invalid username" });
        await Promise.all([
            User.updateOne({ username: me }, { $pull: { incomingRequests: fromUser } }),
            User.updateOne({ username: fromUser }, { $pull: { outgoingRequests: me } })
        ]);
        emitToUser(me, "cliqueUpdated");
        emitToUser(fromUser, "cliqueUpdated");
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to decline invite" });
    }
});

app.post("/clique/cancel", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Not logged in" });
    try {
        const me = req.session.username;
        const target = (req.body.username || "").trim();
        if (!target) return res.status(400).json({ error: "Invalid username" });
        await Promise.all([
            User.updateOne({ username: me }, { $pull: { outgoingRequests: target } }),
            User.updateOne({ username: target }, { $pull: { incomingRequests: me } })
        ]);
        emitToUser(me, "cliqueUpdated");
        emitToUser(target, "cliqueUpdated");
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to cancel invite" });
    }
});

app.post("/upload", upload.single("image"), async (req, res) => {
    if (!req.session.username) return res.status(401).json({ success: false, error: "Unauthorized" });
    try {
        if (!req.file) return res.status(400).json({ success: false, error: "No file uploaded" });

        const originalName = req.file.originalname;
        const lastDotIndex = originalName.lastIndexOf(".");
        const nameWithoutExtension = lastDotIndex !== -1 ? originalName.substring(0, lastDotIndex) : originalName;
        const ext = lastDotIndex !== -1 ? originalName.substring(lastDotIndex) : "";
        const safeName = nameWithoutExtension.replace(/[?&#\\%<>+ ]/g, "-");
        
        let customPublicId = Date.now() + "_" + safeName;
        const mimeType = req.file.mimetype;
        let resourceType = "auto";

        // Force documents/PDFs to use the 'raw' asset pathway
        if (!mimeType.startsWith("image/") && !mimeType.startsWith("video/") && !mimeType.startsWith("audio/")) {
            resourceType = "raw";
            customPublicId += ext; // Raw assets MUST keep their extension explicitly inside the public_id
        }

        const result = await new Promise((resolve, reject) => {
            cloudinary.uploader.upload_stream(
                { 
                    folder: "chat_uploads", 
                    resource_type: resourceType,
                    public_id: customPublicId 
                },
                (error, result) => { if (error) reject(error); else resolve(result); }
            ).end(req.file.buffer);
        });
        
        res.json({ success: true, url: result.secure_url });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false });
    }
});

app.get("/api/livekit-token", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Unauthorized" });
    try {
        const me = req.session.username;
        const type = (req.query.type || "dm").trim();
        const target = (req.query.target || "").trim();
        const requestedRoom = (req.query.room || "").trim();

        let roomName = "";
        if (type === "general" || requestedRoom === "general") {
            roomName = "general";
        } else if (type === "dm" && target) {
            if (!(await areInClique(me, target))) {
                return res.status(403).json({ error: "Accept each other's Clique invite first" });
            }
            const clean = (s) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
            roomName = "dm_" + [clean(me), clean(target)].sort().join("__");
        } else if (type === "group" && target) {
            const group = await isGroupMember(target, me);
            if (!group) return res.status(403).json({ error: "Not a member of this group" });
            roomName = `group_${group._id}`;
        } else if (requestedRoom) {
            if (requestedRoom.startsWith("group_")) {
                const gid = requestedRoom.slice("group_".length);
                const group = await isGroupMember(gid, me);
                if (!group) return res.status(403).json({ error: "Not a member of this group" });
                roomName = `group_${group._id}`;
            } else {
                roomName = requestedRoom.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
            }
        } else {
            return res.status(400).json({ error: "Room or target is required" });
        }

        const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
            identity: me,
            name: me,
            ttl: "2h"
        });
        at.addGrant({
            roomJoin: true,
            room: roomName,
            canPublish: true,
            canSubscribe: true,
            canPublishData: true
        });
        const token = await at.toJwt();
        return res.json({ token, url: LIVEKIT_URL, room: roomName });
    } catch (err) {
        console.error("LiveKit token error:", err);
        return res.status(500).json({ error: "Failed to generate call token" });
    }
});

app.post("/update-profile", upload.single("avatar"), async (req, res) => {
    if (!req.session.username) return res.status(401).json({ success: false, error: "Unauthorized" });
    try {
        const update = {};
        if (typeof req.body.bio === "string") {
            update.bio = req.body.bio.trim().slice(0, 120);
        }
        if (typeof req.body.email === "string") {
            const cleanedEmail = req.body.email.trim().toLowerCase();
            if (cleanedEmail) {
                if (!isValidEmail(cleanedEmail)) {
                    return res.status(400).json({ success: false, error: "Invalid email address" });
                }
                const conflict = await User.findOne({ email: cleanedEmail, username: { $ne: req.session.username } }).lean();
                if (conflict) {
                    return res.status(400).json({ success: false, error: "Email already linked to another account" });
                }
                update.email = cleanedEmail;
            }
        }
        if (req.file) {
            const result = await new Promise((resolve, reject) => {
                cloudinary.uploader.upload_stream(
                    { folder: "avatars", resource_type: "image" },
                    (error, result) => { if (error) reject(error); else resolve(result); }
                ).end(req.file.buffer);
            });
            update.avatar = result.secure_url;
        }
        if (Object.keys(update).length === 0) {
            return res.json({ success: true });
        }
        await User.updateOne({ username: req.session.username }, { $set: update });
        const userDoc = await User.findOne({ username: req.session.username }, "avatar bio email").lean();
        io.emit("usersUpdated");
        res.json({ success: true, avatar: userDoc?.avatar || "", bio: userDoc?.bio || "", email: userDoc?.email || "" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, error: "Failed to update profile" });
    }
});

app.post("/change-password", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ success: false, error: "Unauthorized" });
    try {
        const currentPassword = (req.body.currentPassword || "").trim();
        const newPassword = (req.body.newPassword || "").trim();
        if (!newPassword) {
            return res.status(400).json({ success: false, error: "New password is required" });
        }
        if (newPassword.length < 4) {
            return res.status(400).json({ success: false, error: "New password must be at least 4 characters" });
        }
        const user = await User.findOne({ username: req.session.username });
        if (!user) return res.status(404).json({ success: false, error: "User not found" });
        if (user.password) {
            if (!currentPassword) {
                return res.status(400).json({ success: false, error: "Current password is required" });
            }
            const ok = await bcrypt.compare(currentPassword, user.password);
            if (!ok) return res.json({ success: false, error: "Current password is incorrect" });
        }
        user.password = await bcrypt.hash(newPassword, 10);
        await user.save();
        res.json({ success: true, hasPassword: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, error: "Failed to change password" });
    }
});

app.get('/vapid-public-key', (req, res) => {
    res.json({ publicKey: VAPID_PUBLIC_KEY });
});

app.post('/subscribe', async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: 'Unauthorized' });
    const { subscription } = req.body;
    if (!subscription || !subscription.endpoint) return res.status(400).json({ error: 'Invalid subscription' });
    try {
        const existing = await PushSub.findOne({ username: req.session.username });
        const subs = existing?.subscriptions?.length
            ? [...existing.subscriptions]
            : (existing?.subscription ? [existing.subscription] : []);
        const filtered = subs.filter(s => s && s.endpoint && s.endpoint !== subscription.endpoint);
        filtered.push(subscription);

        await PushSub.findOneAndUpdate(
            { username: req.session.username },
            { username: req.session.username, subscription, subscriptions: filtered },
            { upsert: true, returnDocument: 'after' }
        );
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to save subscription' });
    }
});

app.use(express.static("public"));

io.on("connection", (socket) => {
    const getSocketUsername = () => socket.request?.session?.username || onlineUsers.get(socket.id) || "";

    socket.on("typing", async (data) => {
        const from = getSocketUsername();
        if (!from) return;
        if (data?.groupId) {
            const group = await isGroupMember(data.groupId, from);
            if (!group) return;
            socket.to(`group_${group._id}`).emit("userTyping", { from, groupId: String(group._id) });
            return;
        }
        if (!data?.to) return;
        if (!(await areInClique(from, data.to))) return;
        emitToUser(data.to, "userTyping", { from });
    });

    socket.on("subscribeAllGroups", async () => {
        try {
            const me = getSocketUsername();
            if (!me) return;
            const groups = await Group.find({ members: me }, "_id").lean();
            groups.forEach(g => socket.join(`group_${g._id}`));
        } catch (err) {
            console.error("subscribeAllGroups error:", err);
        }
    });

    socket.on("joinGroup", async (groupId) => {
        try {
            const me = getSocketUsername();
            const group = await isGroupMember(groupId, me);
            if (!group) {
                socket.emit("loadMessages", []);
                socket.emit("historyMeta", { hasMore: false });
                return;
            }
            const roomKey = `group_${group._id}`;
            socket.join(roomKey);
            const docs = await Message.find({ room: roomKey, isGroup: true })
                .sort({ time: -1 })
                .limit(51);
            const hasMore = docs.length > 50;
            socket.emit("loadMessages", docs.slice(0, 50).reverse());
            socket.emit("historyMeta", { hasMore });
        } catch (err) {
            console.error("joinGroup error:", err);
        }
    });

    socket.on("markSeen", async ({ peer }) => {
        try {
            const me = getSocketUsername();
            if (!me || !peer || !(await areInClique(me, peer))) return;
            const dmRoom = [me.trim(), peer.trim()].sort().join("_");
            const unseen = await Message.find(
                { room: dmRoom, isDM: true, name: peer, seenBy: { $ne: me } },
                "_id"
            ).lean();
            if (unseen.length === 0) return;
            const ids = unseen.map(m => m._id);
            await Message.updateMany(
                { _id: { $in: ids } },
                { $addToSet: { seenBy: me } }
            );
            emitToUser(peer, "messagesSeen", {
                peer: me,
                messageIds: ids.map(String)
            });
        } catch (err) {
            console.error("markSeen error:", err);
        }
    });

    socket.on("subscribeAllDMs", async (myUsername) => {
        try {
            const effectiveUser = getSocketUsername() || myUsername;
            if (!effectiveUser) return;
            const contacts = await getContactUsernames(effectiveUser);
            contacts.forEach(contact => {
                const dmRoom = [effectiveUser, contact].sort().join("_");
                socket.join(dmRoom);
            });
        } catch (err) {
            console.error("subscribeAllDMs error:", err);
        }
    });

    socket.on("subscribeDM", (data) => {
        const from = getSocketUsername() || data?.from;
        const to = data?.to;
        if (!from || !to) return;
        const dmRoom = [from.trim(), to.trim()].sort().join("_");
        socket.join(dmRoom);
    });

    socket.on("reactMessage", async (data) => {
        try {
            const reactor = getSocketUsername() || data?.username;
            if (!data?.id || !data?.emoji || !reactor) return;
            const message = await Message.findById(data.id);
            if (!message) return;

            if (!message.reactions) message.reactions = new Map();
            const users = message.reactions.get(data.emoji) || [];
            const idx = users.indexOf(reactor);

            if (idx === -1) users.push(reactor);
            else users.splice(idx, 1);

            if (users.length === 0) message.reactions.delete(data.emoji);
            else message.reactions.set(data.emoji, users);

            await message.save();
            io.to(message.room).emit("messageReacted", {
                id: data.id,
                reactions: Object.fromEntries(message.reactions)
            });
        } catch (err) {
            console.error("reactMessage error:", err);
        }
    });

    socket.on("editMessage", async (data) => {
        try {
            const sender = getSocketUsername();
            const newText = (data?.msg || "").trim();
            if (!data?.id || !newText || !sender) return;
            const message = await Message.findById(data.id);
            if (!message || message.name !== sender) return;

            message.msg = newText;
            message.edited = true;
            await message.save();
            io.to(message.room).emit("messageEdited", { id: data.id, msg: newText });
        } catch (err) {
            console.error("editMessage error:", err);
        }
    });

    socket.on("call-invite", async ({ to, from, room }) => {
        if (!to || !room) return;
        const caller = getSocketUsername() || from;
        if (!(await areInClique(caller, to))) return;
        const dmRoom = [caller.trim(), to.trim()].sort().join("_");
        if (!isUserOnline(to)) {
            socket.emit("call-unavailable", { to, reason: "User is offline" });
            await recordCallLog(dmRoom, caller, to, "missed", 0);
            await sendPushToUser(to, {
                title: `📞 Missed video call`,
                body: `${caller} tried to call you`
            });
            return;
        }
        activeCallSessions.set(dmRoom, { caller, peer: to, room: dmRoom, invitedAt: Date.now(), connectedAt: null });
        emitToUser(to, "call-invite", { from: caller, room });
        sendPushToUser(to, {
            title: `📞 ${caller} is calling...`,
            body: "Tap to answer the video call"
        });
    });

    socket.on("call-accept", async ({ to, from, room }) => {
        if (!to || !room) return;
        const accepter = getSocketUsername() || from;
        if (!(await areInClique(accepter, to))) return;
        const dmRoom = [accepter.trim(), to.trim()].sort().join("_");
        const sessionInfo = activeCallSessions.get(dmRoom);
        if (sessionInfo) sessionInfo.connectedAt = Date.now();
        emitToUser(to, "call-accepted", { from: accepter, room });
    });

    socket.on("call-reject", async ({ to, from, room }) => {
        if (!to) return;
        const rejecter = getSocketUsername() || from;
        if (!(await areInClique(rejecter, to))) return;
        const dmRoom = [rejecter.trim(), to.trim()].sort().join("_");
        const info = activeCallSessions.get(dmRoom);
        activeCallSessions.delete(dmRoom);
        if (info && !info.connectedAt) {
            await recordCallLog(dmRoom, info.caller, info.peer, "missed", 0);
        }
        emitToUser(to, "call-rejected", { from: rejecter, room });
    });

    socket.on("call-end", async ({ to, from, room }) => {
        if (!to) return;
        const ender = getSocketUsername() || from;
        if (!(await areInClique(ender, to))) return;
        const dmRoom = [ender.trim(), to.trim()].sort().join("_");
        const info = activeCallSessions.get(dmRoom);
        activeCallSessions.delete(dmRoom);
        if (info) {
            if (info.connectedAt) {
                const dur = Math.max(1, Math.round((Date.now() - info.connectedAt) / 1000));
                await recordCallLog(dmRoom, info.caller, info.peer, "completed", dur);
            } else {
                await recordCallLog(dmRoom, info.caller, info.peer, "missed", 0);
            }
        }
        emitToUser(to, "call-ended", { from: ender, room });
    });

    socket.on("userOnline", async (username) => {
        const realUser = socket.request?.session?.username || username;
        if (!realUser || realUser === "Anonymous") return;
        addUserSocket(realUser, socket.id);
        await broadcastPresenceFor(realUser);
    });

    socket.on("joinRoom", async (room) => {
        try {
            const targetRoom = room || "general";
            socket.join(targetRoom);
            const docs = await Message.find({ room: targetRoom, isDM: false, isGroup: { $ne: true } })
                .sort({ time: -1 })
                .limit(51);
            const hasMore = docs.length > 50;
            socket.emit("loadMessages", docs.slice(0, 50).reverse());
            socket.emit("historyMeta", { hasMore });
        } catch (err) {
            console.error("joinRoom error:", err);
        }
    });

    socket.on("getLastSeen", async () => {
        try {
            const me = getSocketUsername();
            if (!me) return;
            const contacts = await getContactUsernames(me);
            if (contacts.length === 0) {
                socket.emit("lastSeenData", {});
                return;
            }
            const users = await User.find({ username: { $in: contacts } }, "username lastSeen").lean();
            const map = {};
            users.forEach(u => { if (u.lastSeen) map[u.username] = u.lastSeen; });
            socket.emit("lastSeenData", map);
        } catch (err) {
            console.error("getLastSeen error:", err);
        }
    });

    socket.on("joinDM", async (data) => {
        try {
            const from = getSocketUsername() || data?.from;
            const to = data?.to;
            if (!from || !to) return;
            if (!(await areInClique(from, to))) {
                socket.emit("loadMessages", []);
                return;
            }
            const dmRoom = [from.trim(), to.trim()].sort().join("_");
            socket.join(dmRoom);
            const docs = await Message.find({ room: dmRoom, isDM: true })
                .sort({ time: -1 })
                .limit(51);
            const hasMore = docs.length > 50;
            socket.emit("loadMessages", docs.slice(0, 50).reverse());
            socket.emit("historyMeta", { hasMore });
        } catch (err) {
            console.error("joinDM error:", err);
        }
    });

    socket.on("dm", async (data) => {
        try {
            const from = (getSocketUsername() || data?.from || "").trim();
            const to = (data?.to || "").trim();
            const msg = (data?.msg || "").trim();
            if (!from || !to || !msg) return;

            if (!(await areInClique(from, to))) {
                socket.emit("dmError", { error: "Accept each other's Clique invite first" });
                return;
            }

            const dmRoom = [from, to].sort().join("_");
            const senderDoc = await User.findOne({ username: from }, "avatar").lean();

            joinUserSocketsToRoom(from, dmRoom);
            joinUserSocketsToRoom(to, dmRoom);

            const newMsg = await Message.create({
                name: from,
                avatar: senderDoc?.avatar || "",
                msg,
                room: dmRoom,
                to,
                isDM: true,
                replyTo: data.replyTo || null
            });

            io.to(dmRoom).emit("message", newMsg);

            if (!isUserOnline(to)) {
                const isVoice = /voicenote_/i.test(msg);
                const body = isVoice
                    ? "🎤 Sent a voice message"
                    : msg.startsWith("https://")
                        ? "📎 Sent an attachment"
                        : (msg.length > 60 ? msg.substring(0, 60) + "..." : msg);
                await sendPushToUser(to, { title: `💬 ${from}`, body });
            }
        } catch (err) {
            console.error("dm error:", err);
        }
    });

    socket.on("groupMessage", async (data) => {
        try {
            const me = getSocketUsername();
            const groupId = (data?.groupId || "").trim();
            const msg = (data?.msg || "").trim();
            if (!me || !groupId || !msg) return;

            const group = await isGroupMember(groupId, me);
            if (!group) return;

            const roomKey = `group_${group._id}`;
            const userDoc = await User.findOne({ username: me }, "avatar").lean();
            const newMsg = await Message.create({
                name: me,
                avatar: userDoc?.avatar || "",
                msg,
                room: roomKey,
                isDM: false,
                isGroup: true,
                groupId: String(group._id),
                replyTo: data.replyTo || null
            });

            io.to(roomKey).emit("message", newMsg);

            const isVoice = /voicenote_/i.test(msg);
            const preview = isVoice
                ? "🎤 Voice message"
                : msg.startsWith("https://")
                    ? "📎 Attachment"
                    : (msg.length > 60 ? msg.substring(0, 60) + "..." : msg);
            for (const member of group.members) {
                if (member !== me && !isUserOnline(member)) {
                    sendPushToUser(member, {
                        title: `👥 ${group.name}`,
                        body: `${me}: ${preview}`
                    });
                }
            }
        } catch (err) {
            console.error("groupMessage error:", err);
        }
    });

    socket.on("message", async (data) => {
        try {
            const room = (data?.room || "general").trim() || "general";
            const name = getSocketUsername() || data?.name;
            const msg = (data?.msg || "").trim();
            if (!msg || !name) return;

            const user = await User.findOne({ username: name }, "avatar");

            const newMsg = await Message.create({
                name,
                avatar: user?.avatar || "",
                msg,
                room,
                isDM: false,
                replyTo: data.replyTo || null
            });

            io.to(room).emit("message", newMsg);
        } catch (err) {
            console.error("message error:", err);
        }
    });

    socket.on("deleteMessage", async (data) => {
        try {
            const sender = getSocketUsername();
            if (!data?.id || !sender) return;
            const message = await Message.findById(data.id);
            if (!message || message.name !== sender) return;
            await Message.findByIdAndDelete(data.id);
            io.to(message.room).emit("messageDeleted", { id: data.id });
        } catch (err) {
            console.error("deleteMessage error:", err);
        }
    });

    socket.on("disconnect", async () => {
        const { username, wentOffline } = removeUserSocket(socket.id);
        if (username && wentOffline) {
            try {
                await User.updateOne({ username }, { lastSeen: new Date() });
            } catch (err) {
                console.error("lastSeen update error:", err);
            }
            for (const [dmRoom, info] of activeCallSessions.entries()) {
                if (info.caller === username || info.peer === username) {
                    activeCallSessions.delete(dmRoom);
                    const other = info.caller === username ? info.peer : info.caller;
                    emitToUser(other, "call-ended", { from: username, room: dmRoom });
                    if (info.connectedAt) {
                        const dur = Math.max(1, Math.round((Date.now() - info.connectedAt) / 1000));
                        await recordCallLog(dmRoom, info.caller, info.peer, "completed", dur);
                    } else {
                        await recordCallLog(dmRoom, info.caller, info.peer, "missed", 0);
                    }
                }
            }
            await broadcastPresenceFor(username);
        }
    });
});

server.listen(process.env.PORT || 3000, () => {
    console.log("Server running on port " + (process.env.PORT || 3000));
});