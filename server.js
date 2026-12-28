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
const webpush = require('web-push');
webpush.setVapidDetails(
    'mailto:chatrooms@app.com',
    'BJcFZ9-DOXiATq4if51Pgw9eirLRgbE_fbkxOo4kb5LFY1kzi5vprKKIUU8mOpztltKGnvlD4LOEJnuD-HgXak8',
    'OjV_FojsHyiWNHkdH32YKGZTcoak259DmPlItc9dEB4'
);

mongoose.connect("mongodb+srv://xBarmanDude:renderer425@cluster0.3mlsxhc.mongodb.net/chatapp?appName=Cluster0")
    .then(() => console.log("MongoDB connected"))
    .catch((err) => console.error("MongoDB connection error:", err.message));

cloudinary.config({
    cloud_name: "dfdpgmrtz",
    api_key: "149859293988411",
    api_secret: "zTciMovkqHrtN6rVQNXjS3N_DL8"
});

const upload = multer({ storage: multer.memoryStorage() });

const Message = mongoose.model("Message", new mongoose.Schema({
    name: String,
    avatar: { type: String, default: "" },
    msg: String,
    room: String,
    to: String,
    isDM: { type: Boolean, default: false },
    time: { type: Date, default: Date.now },
edited: { type: Boolean, default: false },
reactions: { type: Map, of: [String], default: new Map() },
replyTo: { id: String, name: String, msg: String }
}));

const User = mongoose.model("User", new mongoose.Schema({
    username: { type: String, unique: true },
    password: String,
    avatar: { type: String, default: "" },
    contacts: { type: [String], default: [] },
    incomingRequests: { type: [String], default: [] },
    outgoingRequests: { type: [String], default: [] },
    lastSeen: Date
}));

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

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
const sessionMiddleware = session({
    secret: "chatapp_secret",
    resave: false,
    saveUninitialized: false,
    store: new MongoStore({
        mongoUrl: "mongodb+srv://xBarmanDude:renderer425@cluster0.3mlsxhc.mongodb.net/chatapp?appName=Cluster0"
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
        const password = (req.body.password || "").trim();
        if (!username || !password) return res.status(400).json({ error: "Username and password are required" });
        if (username.length > 32) return res.status(400).json({ error: "Username must be 32 characters or fewer" });
        const existing = await User.findOne({ username: { $regex: `^${escapeRegex(username)}$`, $options: "i" } });
        if (existing) return res.json({ error: "Username already taken" });
        const hashed = await bcrypt.hash(password, 10);
        await User.create({ username, password: hashed });
        req.session.username = username;
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Registration failed" });
    }
});

app.post("/login", async (req, res) => {
    try {
        const username = (req.body.username || "").trim();
        const password = (req.body.password || "").trim();
        if (!username || !password) return res.status(400).json({ error: "Username and password are required" });
        const user = await User.findOne({ username });
        if (!user) return res.json({ error: "User not found" });
        const match = await bcrypt.compare(password, user.password);
        if (!match) return res.json({ error: "Wrong password" });
        req.session.username = user.username;
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Login failed" });
    }
});

app.get("/logout", (req, res) => {
    req.session.destroy();
    res.redirect("/");
});

app.get("/session", async (req, res) => {
    if (!req.session.username) return res.json({ username: "Anonymous", avatar: "" });
    const user = await User.findOne({ username: req.session.username }, "avatar");
    res.json({ username: req.session.username, avatar: user?.avatar || "" });
});

app.get("/users", async (req, res) => {
    if (!req.session.username) return res.json({ error: "Not logged in" });
    try {
        const contactNames = await getContactUsernames(req.session.username);
        if (contactNames.length === 0) return res.json([]);
        const users = await User.find(
            { username: { $in: contactNames } },
            "username avatar"
        ).lean();
        res.json(users);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to load contacts" });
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

app.get("/api/ice-servers", async (req, res) => {
    if (!req.session.username) return res.status(401).json({ error: "Unauthorized" });

    const defaultStun = [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
        { urls: "stun:stun2.l.google.com:19302" },
        { urls: "stun:stun.cloudflare.com:3478" }
    ];

    try {
        // Option 1: Metered.ca free TURN API (set METERED_DOMAIN & METERED_API_KEY in Render)
        if (process.env.METERED_DOMAIN && process.env.METERED_API_KEY) {
            const url = `https://${process.env.METERED_DOMAIN}/api/v1/turn/credentials?apiKey=${encodeURIComponent(process.env.METERED_API_KEY)}`;
            const resp = await fetch(url);
            if (resp.ok) {
                const turnServers = await resp.json();
                if (Array.isArray(turnServers) && turnServers.length > 0) {
                    return res.json({ iceServers: [...defaultStun, ...turnServers], hasTurn: true });
                }
            }
        }

        // Option 2: Generic static TURN credentials (set TURN_URL, TURN_USERNAME, TURN_CREDENTIAL in Render)
        if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
            const urls = process.env.TURN_URL.split(",").map(s => s.trim()).filter(Boolean);
            return res.json({
                iceServers: [
                    ...defaultStun,
                    {
                        urls,
                        username: process.env.TURN_USERNAME,
                        credential: process.env.TURN_CREDENTIAL
                    }
                ],
                hasTurn: true
            });
        }
    } catch (err) {
        console.error("Failed to fetch TURN credentials:", err.message);
    }

    // Fallback: Metered.ca TURN credentials (override via Render env vars above anytime)
    const meteredTurnUser = process.env.TURN_USERNAME || "6716e69faeccc4bc3d1dc8f9";
    const meteredTurnPass = process.env.TURN_CREDENTIAL || "eqz8mh95WA93+ASc";
    return res.json({
        iceServers: [
            ...defaultStun,
            { urls: "stun:stun.relay.metered.ca:80" },
            {
                urls: "turn:global.relay.metered.ca:80",
                username: meteredTurnUser,
                credential: meteredTurnPass
            },
            {
                urls: "turn:global.relay.metered.ca:80?transport=tcp",
                username: meteredTurnUser,
                credential: meteredTurnPass
            },
            {
                urls: "turn:global.relay.metered.ca:443",
                username: meteredTurnUser,
                credential: meteredTurnPass
            },
            {
                urls: "turns:global.relay.metered.ca:443?transport=tcp",
                username: meteredTurnUser,
                credential: meteredTurnPass
            }
        ],
        hasTurn: true
    });
});

app.post("/update-profile", upload.single("avatar"), async (req, res) => {
    if (!req.session.username) return res.status(401).json({ success: false, error: "Unauthorized" });
    try {
        if (!req.file) return res.status(400).json({ success: false, error: "No image file provided" });

        const result = await new Promise((resolve, reject) => {
            cloudinary.uploader.upload_stream(
                { folder: "avatars", resource_type: "image" },
                (error, result) => { if (error) reject(error); else resolve(result); }
            ).end(req.file.buffer);
        });

        await User.updateOne({ username: req.session.username }, { avatar: result.secure_url });
        io.emit("usersUpdated");
        res.json({ success: true, avatar: result.secure_url });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false });
    }
});

app.get('/vapid-public-key', (req, res) => {
    res.json({ publicKey: 'BJcFZ9-DOXiATq4if51Pgw9eirLRgbE_fbkxOo4kb5LFY1kzi5vprKKIUU8mOpztltKGnvlD4LOEJnuD-HgXak8' });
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
        if (!data?.to) return;
        const from = getSocketUsername();
        if (!from) return;
        if (!(await areInClique(from, data.to))) return;
        emitToUser(data.to, "userTyping", { from });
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
        if (!isUserOnline(to)) {
            socket.emit("call-unavailable", { to, reason: "User is offline" });
            return;
        }
        emitToUser(to, "call-invite", { from: caller, room });
    });

    socket.on("call-accept", async ({ to, from, room }) => {
        if (!to || !room) return;
        const accepter = getSocketUsername() || from;
        if (!(await areInClique(accepter, to))) return;
        emitToUser(to, "call-accepted", { from: accepter, room });
    });

    socket.on("call-reject", async ({ to, from, room }) => {
        if (!to) return;
        const rejecter = getSocketUsername() || from;
        if (!(await areInClique(rejecter, to))) return;
        emitToUser(to, "call-rejected", { from: rejecter, room });
    });

    socket.on("call-end", async ({ to, from, room }) => {
        if (!to) return;
        const ender = getSocketUsername() || from;
        if (!(await areInClique(ender, to))) return;
        emitToUser(to, "call-ended", { from: ender, room });
    });

    socket.on("webrtc-offer", async ({ to, offer, room }) => {
        if (!to || !offer) return;
        const from = getSocketUsername();
        if (!from || !(await areInClique(from, to))) return;
        emitToUser(to, "webrtc-offer", { from, offer, room });
    });

    socket.on("webrtc-answer", async ({ to, answer, room }) => {
        if (!to || !answer) return;
        const from = getSocketUsername();
        if (!from || !(await areInClique(from, to))) return;
        emitToUser(to, "webrtc-answer", { from, answer, room });
    });

    socket.on("webrtc-ice-candidate", async ({ to, candidate, room }) => {
        if (!to || !candidate) return;
        const from = getSocketUsername();
        if (!from || !(await areInClique(from, to))) return;
        emitToUser(to, "webrtc-ice-candidate", { from, candidate, room });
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
            const messages = await Message.find({ room: targetRoom, isDM: false })
                .sort({ time: -1 })
                .limit(50);
            socket.emit("loadMessages", messages.reverse());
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
            const messages = await Message.find({ room: dmRoom, isDM: true })
                .sort({ time: -1 })
                .limit(50);
            socket.emit("loadMessages", messages.reverse());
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
                const recipientSub = await PushSub.findOne({ username: to });
                const subs = recipientSub?.subscriptions?.length
                    ? recipientSub.subscriptions
                    : (recipientSub?.subscription ? [recipientSub.subscription] : []);
                if (subs.length > 0) {
                    const payload = JSON.stringify({
                        title: `💬 ${from}`,
                        body: msg.startsWith("https://")
                            ? "📎 Sent an attachment"
                            : (msg.length > 60 ? msg.substring(0, 60) + "..." : msg)
                    });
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
                            { username: to },
                            {
                                subscriptions: aliveSubs,
                                subscription: aliveSubs[aliveSubs.length - 1] || null
                            }
                        );
                    }
                }
            }
        } catch (err) {
            console.error("dm error:", err);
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
            await broadcastPresenceFor(username);
        }
    });
});

server.listen(process.env.PORT || 3000, () => {
    console.log("Server running on port " + (process.env.PORT || 3000));
});