const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const bcrypt = require('bcrypt');
const cors = require('cors');
const bodyParser = require('body-parser');
const db = require('./database');

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
});

const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(__dirname));

// ===== AUTH ROUTES =====

app.post('/api/register', async (req, res) => {
    const { username, password, securityQuestion, securityAnswer } = req.body;
    if (!username || !password)
        return res.status(400).json({ error: 'Username and password required' });
    if (password.length < 6)
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
    if (!securityQuestion || !securityAnswer)
        return res.status(400).json({ error: 'Security question and answer required' });

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        // Normalize answer (trim + lowercase) before hashing so recovery isn't case/whitespace sensitive.
        const hashedAnswer = await bcrypt.hash(securityAnswer.trim().toLowerCase(), 10);
        db.run(
            'INSERT INTO users (username, password_hash, security_question, security_answer_hash) VALUES (?, ?, ?, ?)',
            [username, hashedPassword, securityQuestion, hashedAnswer],
            function (err) {
                if (err) {
                    if (err.message.includes('UNIQUE'))
                        return res.status(409).json({ error: 'Username already exists' });
                    return res.status(500).json({ error: 'Database error' });
                }
                res.status(201).json({ message: 'Account created successfully', userId: this.lastID });
            }
        );
    } catch {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password)
        return res.status(400).json({ error: 'Username and password required' });

    db.get('SELECT * FROM users WHERE username = ?', [username], async (err, user) => {
        if (err) return res.status(500).json({ error: 'Database error' });
        if (!user) return res.status(401).json({ error: 'Invalid username or password' });

        try {
            const match = await bcrypt.compare(password, user.password_hash);
            if (match) {
                res.json({ message: 'Login successful', username: user.username });
            } else {
                res.status(401).json({ error: 'Invalid username or password' });
            }
        } catch {
            res.status(500).json({ error: 'Server error' });
        }
    });
});

// ===== PLAYER DATA (character, stats, inventory) =====

// Load whatever's saved for this user. Returns nulls for fields never saved yet
// so the frontend can fall back to its own defaults.
app.get('/api/playerdata/:username', (req, res) => {
    const { username } = req.params;
    db.get('SELECT character_json, stats_json, inventory_json, equipped_json FROM player_data WHERE username = ?', [username], (err, row) => {
        if (err) return res.status(500).json({ error: 'Database error' });
        if (!row) return res.json({ character: null, stats: null, inventory: null, equipped: null });
        res.json({
            character: row.character_json ? JSON.parse(row.character_json) : null,
            stats:     row.stats_json     ? JSON.parse(row.stats_json)     : null,
            inventory: row.inventory_json ? JSON.parse(row.inventory_json) : null,
            equipped:  row.equipped_json  ? JSON.parse(row.equipped_json)  : null,
        });
    });
});

// Partial save: only overwrites the fields that were actually sent, so a stats-only
// save doesn't wipe out a previously saved character/inventory and vice versa.
app.post('/api/playerdata/:username', (req, res) => {
    const { username } = req.params;
    const { character, stats, inventory, equipped } = req.body;

    db.get('SELECT * FROM player_data WHERE username = ?', [username], (err, row) => {
        if (err) return res.status(500).json({ error: 'Database error' });

        const characterJson = character !== undefined ? JSON.stringify(character) : (row ? row.character_json : null);
        const statsJson     = stats     !== undefined ? JSON.stringify(stats)     : (row ? row.stats_json     : null);
        const inventoryJson = inventory !== undefined ? JSON.stringify(inventory) : (row ? row.inventory_json : null);
        const equippedJson  = equipped  !== undefined ? JSON.stringify(equipped)  : (row ? row.equipped_json  : null);

        if (row) {
            db.run(
                'UPDATE player_data SET character_json = ?, stats_json = ?, inventory_json = ?, equipped_json = ?, updated_at = CURRENT_TIMESTAMP WHERE username = ?',
                [characterJson, statsJson, inventoryJson, equippedJson, username],
                (err) => {
                    if (err) return res.status(500).json({ error: 'Database error' });
                    res.json({ message: 'Saved' });
                }
            );
        } else {
            db.run(
                'INSERT INTO player_data (username, character_json, stats_json, inventory_json, equipped_json) VALUES (?, ?, ?, ?, ?)',
                [username, characterJson, statsJson, inventoryJson, equippedJson],
                (err) => {
                    if (err) return res.status(500).json({ error: 'Database error' });
                    res.json({ message: 'Saved' });
                }
            );
        }
    });
});

// ===== ACCOUNT RECOVERY =====

// Step 1: look up a user's security question by username
app.post('/api/recover/question', (req, res) => {
    const { username } = req.body;
    if (!username)
        return res.status(400).json({ error: 'Username required' });

    db.get('SELECT security_question FROM users WHERE username = ?', [username], (err, user) => {
        if (err) return res.status(500).json({ error: 'Database error' });
        // Same generic error whether the user doesn't exist or has no question set,
        // so we don't reveal which usernames exist.
        if (!user || !user.security_question)
            return res.status(404).json({ error: 'No recovery info found for that name' });
        res.json({ securityQuestion: user.security_question });
    });
});

// Step 2: verify the answer and set a new password
app.post('/api/recover/reset', async (req, res) => {
    const { username, securityAnswer, newPassword } = req.body;
    if (!username || !securityAnswer || !newPassword)
        return res.status(400).json({ error: 'Username, answer, and new password required' });
    if (newPassword.length < 6)
        return res.status(400).json({ error: 'Password must be at least 6 characters' });

    db.get('SELECT security_answer_hash FROM users WHERE username = ?', [username], async (err, user) => {
        if (err) return res.status(500).json({ error: 'Database error' });
        if (!user || !user.security_answer_hash)
            return res.status(404).json({ error: 'No recovery info found for that name' });

        try {
            const match = await bcrypt.compare(securityAnswer.trim().toLowerCase(), user.security_answer_hash);
            if (!match)
                return res.status(401).json({ error: 'That answer is not correct' });

            const newHash = await bcrypt.hash(newPassword, 10);
            db.run('UPDATE users SET password_hash = ? WHERE username = ?', [newHash, username], (err) => {
                if (err) return res.status(500).json({ error: 'Database error' });
                res.json({ message: 'Password reset successfully' });
            });
        } catch {
            res.status(500).json({ error: 'Server error' });
        }
    });
});

// ===== ROOMS (in-memory) =====
// rooms[code] = { host, players: [{username, socketId}], started, maxPlayers, readyPlayers: Set, mapSeed: number,
//                 pendingRequests: { username -> socketId },
//                 denyCounts: { username -> number },
//                 banned: Set<username> }

const rooms = {};

// ===== SESSIONS (in-memory) =====
// sessions[username] = { code, host }
const sessions = {};

// ===== COMBAT (server-side, in-memory per room) =====
const ENEMIES = {
    goblin_club:  { id:'goblin_club',  name:'Goblin (Club)',  image:'/enemy_pictures/Goblin(club).png',  maxHp:7,   ac:12, atkBonus:4,  damage:'1d6+2',  dexMod:2,  xpReward:25,   goldReward:10  },
    goblin_sword: { id:'goblin_sword', name:'Goblin (Sword)', image:'/enemy_pictures/Goblin(sword).png', maxHp:7,   ac:13, atkBonus:4,  damage:'1d6+2',  dexMod:2,  xpReward:25,   goldReward:10  },
    skeleton:     { id:'skeleton',     name:'Skeleton',       image:'/enemy_pictures/Skeleton.png',      maxHp:13,  ac:13, atkBonus:4,  damage:'1d6+2',  dexMod:2,  xpReward:50,   goldReward:15  },
    zombie:       { id:'zombie',       name:'Zombie',         image:'/enemy_pictures/Zombie.png',        maxHp:22,  ac:8,  atkBonus:3,  damage:'1d6+1',  dexMod:-2, xpReward:50,   goldReward:10  },
    orc:          { id:'orc',          name:'Orc',            image:'/enemy_pictures/Orc.png',           maxHp:15,  ac:13, atkBonus:5,  damage:'1d12+3', dexMod:1,  xpReward:100,  goldReward:25  },
    dark_elf:     { id:'dark_elf',     name:'Dark Elf',       image:'/enemy_pictures/dark_elf.png',      maxHp:18,  ac:15, atkBonus:5,  damage:'1d8+3',  dexMod:3,  xpReward:150,  goldReward:40  },
    troll:        { id:'troll',        name:'Troll',          image:'/enemy_pictures/Troll.png',         maxHp:84,  ac:15, atkBonus:7,  damage:'2d6+4',  dexMod:1,  xpReward:450,  goldReward:80  },
    demon:        { id:'demon',        name:'Demon',          image:'/enemy_pictures/Demon.png',         maxHp:58,  ac:15, atkBonus:7,  damage:'2d8+4',  dexMod:2,  xpReward:700,  goldReward:120 },
    lich_king:    { id:'lich_king',    name:'Lich King',      image:'/enemy_pictures/Lich_King.png',     maxHp:135, ac:17, atkBonus:7,  damage:'3d6+4',  dexMod:2,  xpReward:2000, goldReward:300 },
    dragon_lord:  { id:'dragon_lord',  name:'Dragon Lord',    image:'/enemy_pictures/Dragon_Lord.png',   maxHp:200, ac:19, atkBonus:11, damage:'2d10+6', dexMod:2,  xpReward:5000, goldReward:1000},
    titan_golem:  { id:'titan_golem',  name:'Titan Golem',    image:'/enemy_pictures/Titan_Golem.png',   maxHp:178, ac:17, atkBonus:10, damage:'3d8+6',  dexMod:-1, xpReward:5000, goldReward:800 },
};

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => db.get(sql, params, (err, row) => err ? reject(err) : resolve(row)));
}
function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => db.run(sql, params, function (err) { err ? reject(err) : resolve(this); }));
}
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function rollD20() { return randInt(1, 20); }
function abilityMod(score) { return Math.floor(((Number(score) || 10) - 10) / 2); }
function proficiencyForLevel(level) { return 2 + Math.floor((Math.max(1, Number(level) || 1) - 1) / 4); }
function parseDice(formula) {
    const m = String(formula || '1d6').trim().match(/^(\d+)d(\d+)([+-]\d+)?$/i);
    if (!m) return { count: 1, sides: 6, flat: 0 };
    return { count: Math.max(1, Number(m[1])), sides: Math.max(2, Number(m[2])), flat: Number(m[3] || 0) };
}
function rollDamage(formula, crit = false) {
    const d = parseDice(formula);
    const times = crit ? d.count * 2 : d.count;
    let total = d.flat;
    const rolls = [];
    for (let i = 0; i < times; i++) { const r = randInt(1, d.sides); rolls.push(r); total += r; }
    return { total: Math.max(1, total), rolls, flat: d.flat, formula, crit };
}

async function loadPlayerCombatStats(username) {
    const row = await dbGet('SELECT character_json, stats_json, inventory_json, equipped_json FROM player_data WHERE username = ?', [username]);
    let stats = {};
    try { stats = row && row.stats_json ? JSON.parse(row.stats_json) : {}; } catch { stats = {}; }
    const level = Math.max(1, Number(stats.level) || 1);
    const con = Number(stats.con) || 10;
    const dex = Number(stats.dex) || 10;
    const str = Number(stats.str) || 10;
    const maxHp = Math.max(1, con * 5);
    let hp = Number.isFinite(Number(stats.hp)) ? Number(stats.hp) : maxHp;
    hp = Math.max(0, Math.min(maxHp, hp));
    const changed = stats.hp !== hp || stats.hpMax !== maxHp;
    stats.level = level; stats.con = con; stats.dex = dex; stats.str = str;
    stats.hp = hp; stats.hpMax = maxHp;
    stats.xp = Number(stats.xp) || 0; stats.xpMax = Number(stats.xpMax) || 100;
    stats.gold = Number(stats.gold) || 0;
    if (changed) await savePlayerStats(username, stats, row);
    return { stats, row };
}
async function savePlayerStats(username, stats, row) {
    const statsJson = JSON.stringify(stats);
    if (row) {
        await dbRun('UPDATE player_data SET stats_json = ?, updated_at = CURRENT_TIMESTAMP WHERE username = ?', [statsJson, username]);
        row.stats_json = statsJson;
    } else {
        await dbRun('INSERT INTO player_data (username, character_json, stats_json, inventory_json, equipped_json) VALUES (?, NULL, ?, NULL, NULL)', [username, statsJson]);
    }
}

function getSocketById(id) { return id ? io.sockets.sockets.get(id) : null; }
function isSocketConnected(id) { const s = getSocketById(id); return !!(s && s.connected); }

function combatPublicState(room) {
    const c = room.combat;
    if (!c) return null;
    return {
        active: c.active,
        round: c.round,
        turnIndex: c.turnIndex,
        currentTurnId: c.turnOrder[c.turnIndex] || null,
        turnOrder: c.turnOrder.slice(),
        combatants: c.turnOrder.map(id => {
            const x = c.combatants[id];
            return x ? { id: x.id, type: x.type, name: x.name, username: x.username || null, image: x.image || null, hp: x.hp, maxHp: x.maxHp, ac: x.ac, alive: x.alive, fled: !!x.fled, initiative: x.initiative, dexMod: x.dexMod } : null;
        }).filter(Boolean),
        log: c.log.slice(-30),
    };
}
function emitCombatUpdate(code, extra = {}) {
    const room = rooms[code];
    if (!room || !room.combat) return;
    io.to(code).emit('combat-update', { combat: combatPublicState(room), ...extra });
}
function clearCombatTimer(room) {
    if (room && room.combat && room.combat.turnTimer) { clearTimeout(room.combat.turnTimer); room.combat.turnTimer = null; }
    if (room && room.combat && room.combat.pauseTimer) { clearTimeout(room.combat.pauseTimer); room.combat.pauseTimer = null; }
}
function livingEnemies(combat) { return combat.turnOrder.map(id => combat.combatants[id]).filter(c => c && c.type === 'enemy' && c.alive); }
function activePlayers(combat) { return combat.turnOrder.map(id => combat.combatants[id]).filter(c => c && c.type === 'player' && c.alive && !c.fled); }
function nextLivingTurnIndex(combat, fromIndex) {
    if (!combat.turnOrder.length) return -1;
    let i = fromIndex;
    for (let step = 0; step < combat.turnOrder.length; step++) {
        i = (i + 1) % combat.turnOrder.length;
        const c = combat.combatants[combat.turnOrder[i]];
        if (c && c.alive && !c.fled) return i;
    }
    return -1;
}
function currentCombatant(combat) { return combat ? combat.combatants[combat.turnOrder[combat.turnIndex]] : null; }
function syncCombatantSockets(room) {
    if (!room || !room.combat) return;
    for (const p of room.players) {
        const c = room.combat.combatants[`p:${p.username}`];
        if (c) c.socketId = p.socketId || null;
    }
}

async function endCombat(code, result) {
    const room = rooms[code];
    if (!room || !room.combat) return;
    const combat = room.combat;
    clearCombatTimer(room);
    combat.active = false;
    combat.paused = null;
    combat.pausedAt = null;

    const rewards = {};
    const playerCombatants = Object.values(combat.combatants).filter(c => c.type === 'player');
    if (result === 'victory') {
        const totalXp = livingEnemies(combat).length === 0 ? Object.values(combat.combatants).filter(c => c.type === 'enemy').reduce((s, e) => s + (e.xpReward || 0), 0) : 0;
        const totalGold = livingEnemies(combat).length === 0 ? Object.values(combat.combatants).filter(c => c.type === 'enemy').reduce((s, e) => s + (e.goldReward || 0), 0) : 0;
        for (const p of playerCombatants) {
            try {
                const { stats, row } = await loadPlayerCombatStats(p.username);
                stats.xp = (Number(stats.xp) || 0) + totalXp;
                stats.gold = (Number(stats.gold) || 0) + totalGold;
                while (stats.xp >= (Number(stats.xpMax) || 100)) { stats.xp -= (Number(stats.xpMax) || 100); stats.level = (Number(stats.level) || 1) + 1; stats.xpMax = Math.floor((Number(stats.xpMax) || 100) * 1.25); stats.hpMax = Math.max(1, (Number(stats.con) || 10) * 5); if (stats.hp > 0) stats.hp = Math.min(stats.hpMax, stats.hp + 2); }
                await savePlayerStats(p.username, stats, row);
                p.hp = stats.hp; p.maxHp = stats.hpMax;
                rewards[p.username] = { xp: totalXp, gold: totalGold, level: stats.level, hp: stats.hp, hpMax: stats.hpMax };
            } catch (e) { console.error('Combat reward save failed for', p.username, e); }
        }
    } else if (result === 'defeat') {
        for (const p of playerCombatants) {
            try {
                const { stats, row } = await loadPlayerCombatStats(p.username);
                stats.hp = Math.max(1, Math.floor((Number(stats.hpMax) || Math.max(1, (Number(stats.con)||10)*5)) * 0.5));
                stats.hpMax = Number(stats.hpMax) || Math.max(1, (Number(stats.con)||10)*5);
                await savePlayerStats(p.username, stats, row);
                p.hp = stats.hp; p.maxHp = stats.hpMax;
                rewards[p.username] = { hp: stats.hp, hpMax: stats.hpMax };
            } catch (e) { console.error('Combat defeat save failed for', p.username, e); }
        }
    }
    // 'aborted' (all players offline too long): no rewards, no HP penalty.

    const summary = { result, rounds: combat.round, log: combat.log.slice(-50) };
    room.combat = null;
    io.to(code).emit('combat-end', { result, rewards, combat: combatPublicState({ combat }) || null, summary });
    console.log(`Room ${code} combat ended: ${result}`);
}

function connectedActivePlayers(combat) {
    return activePlayers(combat).filter(c => isSocketConnected(c.socketId));
}

function scheduleTurn(code) {
    const room = rooms[code];
    if (!room || !room.combat || !room.combat.active) return;
    const combat = room.combat;
    clearCombatTimer(room);
    syncCombatantSockets(room);

    // advance past dead/fled
    let guard = 0;
    while (guard++ < combat.turnOrder.length) {
        const cur = currentCombatant(combat);
        if (cur && cur.alive && !cur.fled) break;
        const ni = nextLivingTurnIndex(combat, combat.turnIndex);
        if (ni === -1) break;
        if (ni <= combat.turnIndex) combat.round += 1;
        combat.turnIndex = ni;
    }

    if (livingEnemies(combat).length === 0) { endCombat(code, 'victory'); return; }
    if (activePlayers(combat).length === 0) { endCombat(code, 'defeat'); return; }

    const cur = currentCombatant(combat);
    if (!cur) { endCombat(code, 'defeat'); return; }

    console.log('[combat turn]', {
        code,
        username: cur.username || cur.name,
        socketId: cur.socketId || null,
        connected: cur.type === 'player' ? isSocketConnected(cur.socketId) : 'enemy',
        turn: cur.id,
        round: combat.round,
    });

    // Pause when all active players are offline (do not let enemies act in empty room).
    const connectedPlayers = connectedActivePlayers(combat);
    if (connectedPlayers.length === 0) {
        if (!combat.pausedAt) {
            combat.pausedAt = Date.now();
            combat.log.push({ type:'system', text:'All players are offline. Combat paused.', at:Date.now() });
        }
        combat.paused = 'all-offline';
        const pausedMs = Date.now() - combat.pausedAt;
        if (pausedMs >= 2 * 60 * 1000) {
            combat.log.push({ type:'system', text:'Combat aborted after 2 minutes with no connected players.', at:Date.now() });
            endCombat(code, 'aborted');
            return;
        }
        emitCombatUpdate(code, { event:'combat-paused', reason:'all-offline', pausedMs, abortInMs: (2 * 60 * 1000) - pausedMs });
        combat.pauseTimer = setTimeout(() => {
            const r = rooms[code];
            if (!r || !r.combat || !r.combat.active) return;
            scheduleTurn(code);
        }, 2000);
        return;
    }

    // Resume from pause when a player is connected again.
    if (combat.paused === 'all-offline') {
        combat.paused = null;
        combat.pausedAt = null;
        combat.log.push({ type:'system', text:'A player reconnected. Combat resumes.', at:Date.now() });
    }

    // offline player skipped immediately
    if (cur.type === 'player' && !isSocketConnected(cur.socketId)) {
        combat.log.push({ type:'skip', text:`${cur.name} is offline and skips the turn.`, at:Date.now() });
        emitCombatUpdate(code, { event:'turn-skipped', skipped: cur.id });
        const ni = nextLivingTurnIndex(combat, combat.turnIndex);
        if (ni === -1) { endCombat(code, activePlayers(combat).length ? 'victory' : 'defeat'); return; }
        if (ni <= combat.turnIndex) combat.round += 1;
        combat.turnIndex = ni;
        setImmediate(() => scheduleTurn(code));
        return;
    }

    // enemy auto-acts
    if (cur.type === 'enemy') {
        combat.turnTimer = setTimeout(() => { enemyTakeTurn(code).catch(err => console.error('enemyTakeTurn error', err)); }, 900);
        emitCombatUpdate(code, { event:'turn', currentTurnId: cur.id });
        return;
    }

    // connected player: 30s auto-skip
    emitCombatUpdate(code, { event:'turn', currentTurnId: cur.id, timeoutMs: 30000 });
    combat.turnTimer = setTimeout(() => {
        const room2 = rooms[code];
        if (!room2 || !room2.combat || !room2.combat.active) return;
        const cur2 = currentCombatant(room2.combat);
        if (!cur2 || cur2.id !== cur.id) return;
        room2.combat.log.push({ type:'skip', text:`${cur2.name} hesitated and lost the turn.`, at:Date.now() });
        const ni = nextLivingTurnIndex(room2.combat, room2.combat.turnIndex);
        if (ni === -1) { endCombat(code, activePlayers(room2.combat).length ? 'victory' : 'defeat'); return; }
        if (ni <= room2.combat.turnIndex) room2.combat.round += 1;
        room2.combat.turnIndex = ni;
        emitCombatUpdate(code, { event:'turn-timeout', skipped: cur2.id });
        scheduleTurn(code);
    }, 30000);
}

async function enemyTakeTurn(code) {
    const room = rooms[code];
    if (!room || !room.combat || !room.combat.active) return;
    const combat = room.combat;
    const enemy = currentCombatant(combat);
    if (!enemy || enemy.type !== 'enemy' || !enemy.alive) { scheduleTurn(code); return; }
    const targets = activePlayers(combat);
    if (!targets.length) { endCombat(code, 'defeat'); return; }
    const target = targets[randInt(0, targets.length - 1)];
    const attackRoll = rollD20();
    const totalToHit = attackRoll + (Number(enemy.atkBonus) || 0);
    const crit = attackRoll === 20;
    let entry;
    if (attackRoll !== 1 && (crit || totalToHit >= target.ac)) {
        const dmg = rollDamage(enemy.damage, crit);
        target.hp = Math.max(0, target.hp - dmg.total);
        if (target.hp === 0) target.alive = false;
        entry = { type:'attack', actorId:enemy.id, actorName:enemy.name, targetId:target.id, targetName:target.name, roll:attackRoll, toHit:totalToHit, hit:true, crit, damage:dmg.total, damageRolls:dmg.rolls, targetHp:target.hp, at:Date.now(), text:`${enemy.name} hits ${target.name} for ${dmg.total} damage${crit?' (CRIT)':''}. (${attackRoll}+${enemy.atkBonus}=${totalToHit} vs AC ${target.ac})` };
        try {
            const { stats, row } = await loadPlayerCombatStats(target.username);
            stats.hp = target.hp;
            stats.hpMax = target.maxHp;
            await savePlayerStats(target.username, stats, row);
        } catch (e) { console.error('Failed saving player HP after enemy attack', e); }
    } else {
        entry = { type:'attack', actorId:enemy.id, actorName:enemy.name, targetId:target.id, targetName:target.name, roll:attackRoll, toHit:totalToHit, hit:false, crit:false, damage:0, targetHp:target.hp, at:Date.now(), text:`${enemy.name} misses ${target.name}. (${attackRoll}+${enemy.atkBonus}=${totalToHit} vs AC ${target.ac})` };
    }
    combat.log.push(entry);
    if (livingEnemies(combat).length === 0) { emitCombatUpdate(code, { event:'attack', entry }); endCombat(code, 'victory'); return; }
    if (activePlayers(combat).length === 0) { emitCombatUpdate(code, { event:'attack', entry }); endCombat(code, 'defeat'); return; }
    const ni = nextLivingTurnIndex(combat, combat.turnIndex);
    if (ni === -1) { emitCombatUpdate(code, { event:'attack', entry }); endCombat(code, activePlayers(combat).length ? 'victory' : 'defeat'); return; }
    if (ni <= combat.turnIndex) combat.round += 1;
    combat.turnIndex = ni;
    emitCombatUpdate(code, { event:'attack', entry });
    scheduleTurn(code);
}

async function handlePlayerCombatAction(code, socket, payload = {}) {
    const room = rooms[code];
    if (!room || !room.combat || !room.combat.active) return socket.emit('combat-error', { error: 'No active combat in this room.' });
    const combat = room.combat;
    syncCombatantSockets(room);
    const cur = currentCombatant(combat);
    if (!cur || cur.type !== 'player') return socket.emit('combat-error', { error: 'Not a player turn.' });
    // Identify player by socket, not by name from payload.
    if (cur.socketId !== socket.id) return socket.emit('combat-error', { error: 'Not your turn.' });

    clearCombatTimer(room);
    const action = payload.action === 'flee' ? 'flee' : 'attack';

    if (action === 'flee') {
        const roll = rollD20();
        const total = roll + (Number(cur.dexMod) || 0);
        const success = total >= 10;
        const entry = { type:'flee', actorId:cur.id, actorName:cur.name, roll, total, dc:10, success, at:Date.now(), text: success ? `${cur.name} flees successfully. (${roll}+${cur.dexMod}=${total} vs DC 10)` : `${cur.name} fails to flee. (${roll}+${cur.dexMod}=${total} vs DC 10)` };
        if (success) { cur.fled = true; cur.alive = false; } // remove from active combatants; HP unchanged
        combat.log.push(entry);
        if (livingEnemies(combat).length === 0) { emitCombatUpdate(code, { event:'flee', entry }); endCombat(code, 'victory'); return; }
        if (activePlayers(combat).length === 0) { emitCombatUpdate(code, { event:'flee', entry }); endCombat(code, success ? 'defeat' : 'defeat'); return; }
        const ni = nextLivingTurnIndex(combat, combat.turnIndex);
        if (ni === -1) { emitCombatUpdate(code, { event:'flee', entry }); endCombat(code, activePlayers(combat).length ? 'victory' : 'defeat'); return; }
        if (ni <= combat.turnIndex) combat.round += 1;
        combat.turnIndex = ni;
        emitCombatUpdate(code, { event:'flee', entry });
        scheduleTurn(code);
        return;
    }

    // attack
    const enemies = livingEnemies(combat);
    if (!enemies.length) { endCombat(code, 'victory'); return; }
    let target = payload.targetId ? combat.combatants[payload.targetId] : null;
    if (!target || target.type !== 'enemy' || !target.alive) target = enemies[0];
    const attackRoll = rollD20();
    const totalToHit = attackRoll + (Number(cur.atkBonus) || 0);
    const crit = attackRoll === 20;
    let entry;
    if (attackRoll !== 1 && (crit || totalToHit >= target.ac)) {
        const dmg = rollDamage(cur.damage, crit);
        target.hp = Math.max(0, target.hp - dmg.total);
        if (target.hp === 0) target.alive = false;
        entry = { type:'attack', actorId:cur.id, actorName:cur.name, targetId:target.id, targetName:target.name, roll:attackRoll, toHit:totalToHit, hit:true, crit, damage:dmg.total, damageRolls:dmg.rolls, targetHp:target.hp, at:Date.now(), text:`${cur.name} hits ${target.name} for ${dmg.total} damage${crit?' (CRIT)':''}. (${attackRoll}+${cur.atkBonus}=${totalToHit} vs AC ${target.ac})` };
    } else {
        entry = { type:'attack', actorId:cur.id, actorName:cur.name, targetId:target.id, targetName:target.name, roll:attackRoll, toHit:totalToHit, hit:false, crit:false, damage:0, targetHp:target.hp, at:Date.now(), text:`${cur.name} misses ${target.name}. (${attackRoll}+${cur.atkBonus}=${totalToHit} vs AC ${target.ac})` };
    }
    combat.log.push(entry);

    if (livingEnemies(combat).length === 0) { emitCombatUpdate(code, { event:'attack', entry }); endCombat(code, 'victory'); return; }
    const ni = nextLivingTurnIndex(combat, combat.turnIndex);
    if (ni === -1) { emitCombatUpdate(code, { event:'attack', entry }); endCombat(code, 'victory'); return; }
    if (ni <= combat.turnIndex) combat.round += 1;
    combat.turnIndex = ni;
    emitCombatUpdate(code, { event:'attack', entry });
    scheduleTurn(code);
}

function generateCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
}

// Includes onlinePlayers (those with active socketId)
function safeRoomInfo(code) {
    const r = rooms[code];
    if (!r) return null;
    return {
        code,
        host: r.host,
        players: r.players.map(p => p.username),
        onlinePlayers: r.players.filter(p => p.socketId !== null).map(p => p.username),
        started: r.started,
        maxPlayers: r.maxPlayers
    };
}

// ===== SOCKET.IO =====

io.on('connection', (socket) => {
    console.log('Socket connected:', socket.id);

    // --- HOST: create a new room ---
    socket.on('host-room', ({ username, maxPlayers = 4 }) => {
        let code;
        do { code = generateCode(); } while (rooms[code]);

        rooms[code] = {
            host: username,
            players: [{ username, socketId: socket.id }],
            started: false,
            maxPlayers,
            readyPlayers: new Set(),
            mapSeed: null,
            pendingRequests: {},
            denyCounts: {},
            banned: new Set()
        };

        socket.join(code);
        socket.data.roomCode = code;
        socket.data.username = username;

        sessions[username] = { code, host: username };

        socket.emit('room-created', safeRoomInfo(code));
        console.log(`Room ${code} created by ${username}`);
    });

    // --- JOIN REQUEST ---
    socket.on('join-room', ({ username, code }) => {
        const room = rooms[code];

        if (!room)
            return socket.emit('join-error', 'Room not found. Check the code and try again.');

        if (room.started) {
            // Check room.players AND sessions so rejoining after
            // a grace-period purge (or server session loss) still works
            const session = sessions[username];
            const wasInRoom = room.players.find(p => p.username === username) ||
                              (session && session.code === code);

            if (wasInRoom) {
                let existing = room.players.find(p => p.username === username);
                if (existing) {
                    existing.socketId = socket.id;
                } else {
                    // Re-add player if they were purged after grace period
                    room.players.push({ username, socketId: socket.id });
                }
                socket.join(code);
                socket.data.roomCode = code;
                socket.data.username = username;
                sessions[username] = { code, host: room.host };
                syncCombatantSockets(room);

                const readyList = Array.from(room.readyPlayers || []);
                socket.emit('rejoined', {
                    ...safeRoomInfo(code),
                    readyPlayers: readyList,
                    mapSeed: room.mapSeed || null
                });
                io.to(code).emit('player-list-updated', safeRoomInfo(code));
                if (room.combat && room.combat.active) {
                    emitCombatUpdate(code, { event: 'player-rejoined', username });
                    // Resume schedule loop if combat was paused waiting for players.
                    setImmediate(() => scheduleTurn(code));
                }
                console.log(`${username} auto-rejoined started room ${code} via join-room`);
                return;
            }

            return socket.emit('join-error', 'This realm has already begun its quest.');
        }

        if (room.players.length >= room.maxPlayers)
            return socket.emit('join-error', 'The realm is full. No more adventurers may enter.');
        if (room.players.find(p => p.username === username))
            return socket.emit('join-error', 'An adventurer with that name is already in this realm.');
        if (room.banned && room.banned.has(username))
            return socket.emit('join-error', 'You are Banished from this Realm.');

        room.pendingRequests[username] = socket.id;
        socket.data.pendingCode = code;
        socket.data.username = username;

        socket.emit('join-pending', { code });

        const hostPlayer = room.players.find(p => p.username === room.host);
        if (hostPlayer && hostPlayer.socketId) {
            io.to(hostPlayer.socketId).emit('join-request', { username, code });
        }

        console.log(`${username} requested to join room ${code}`);
    });

    // --- HOST: accept a pending join request ---
    socket.on('accept-request', ({ username }) => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!room || room.host !== socket.data.username) return;

        const joinerSocketId = room.pendingRequests[username];
        if (!joinerSocketId) return;

        delete room.pendingRequests[username];
        if (room.denyCounts) room.denyCounts[username] = 0;

        if (room.players.length >= room.maxPlayers) {
            io.to(joinerSocketId).emit('join-error', 'The realm filled while you were waiting.');
            return;
        }

        room.players.push({ username, socketId: joinerSocketId });

        const joinerSocket = io.sockets.sockets.get(joinerSocketId);
        if (joinerSocket) {
            joinerSocket.join(code);
            joinerSocket.data.roomCode = code;
            joinerSocket.data.username = username;
        }

        sessions[username] = { code, host: room.host };

        io.to(joinerSocketId).emit('room-joined', safeRoomInfo(code));
        io.to(code).emit('player-list-updated', safeRoomInfo(code));
        console.log(`${username} accepted into room ${code}`);
    });

    // --- HOST: deny a pending join request ---
    socket.on('deny-request', ({ username }) => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!room || room.host !== socket.data.username) return;

        const joinerSocketId = room.pendingRequests[username];
        if (!joinerSocketId) return;

        delete room.pendingRequests[username];

        if (!room.denyCounts) room.denyCounts = {};
        room.denyCounts[username] = (room.denyCounts[username] || 0) + 1;

        const count = room.denyCounts[username];

        if (count >= 3) {
            if (!room.banned) room.banned = new Set();
            room.banned.add(username);
            io.to(joinerSocketId).emit('join-denied', {
                message: 'You are Banished from this Realm.',
                banished: true,
                count
            });
            console.log(`${username} banished from room ${code} after ${count} denials`);
        } else {
            io.to(joinerSocketId).emit('join-denied', {
                message: `The host has denied your entry. (${count}/3 — banished at 3)`,
                banished: false,
                count
            });
            console.log(`${username} denied from room ${code} (${count}/3)`);
        }
    });

    // --- REJOIN: reconnect after page navigation ---
    socket.on('rejoin-room', ({ username, code }) => {
        const room = rooms[code];
        if (!room) return;

        const existing = room.players.find(p => p.username === username);
        if (existing) {
            existing.socketId = socket.id;
        } else {
            room.players.push({ username, socketId: socket.id });
        }

        socket.join(code);
        socket.data.roomCode = code;
        socket.data.username = username;

        sessions[username] = { code, host: room.host };
        syncCombatantSockets(room);

        const readyList = Array.from(room.readyPlayers || []);
        socket.emit('rejoined', {
            ...safeRoomInfo(code),
            readyPlayers: readyList,
            mapSeed: room.mapSeed || null
        });

        io.to(code).emit('player-list-updated', safeRoomInfo(code));
        if (room.combat && room.combat.active) {
            emitCombatUpdate(code, { event: 'player-rejoined', username });
            setImmediate(() => scheduleTurn(code));
        }

        socket.emit('ready-update', {
            readyCount: room.readyPlayers.size,
            totalCount: room.players.length,
            readyPlayers: readyList
        });

        console.log(`${username} rejoined room ${code}`);
    });

    // --- READY UP ---
    socket.on('player-ready', ({ username: payloadUser, code: payloadCode } = {}) => {
        const code = socket.data.roomCode || payloadCode;
        const username = socket.data.username || payloadUser;
        const room = rooms[code];
        if (!room || !username) return;

        if (!socket.data.roomCode) {
            socket.data.roomCode = code;
            socket.data.username = username;
            socket.join(code);
        }

        if (!room.readyPlayers) room.readyPlayers = new Set();
        room.readyPlayers.add(username);

        const readyList = Array.from(room.readyPlayers);
        const readyCount = room.readyPlayers.size;
        const totalCount = room.players.length;

        io.to(code).emit('ready-update', { readyCount, totalCount, readyPlayers: readyList });
        console.log(`${username} is ready in room ${code} (${readyCount}/${totalCount})`);

        if (readyCount >= totalCount && totalCount >= 1) {
            room.started = true;
            io.to(code).emit('all-ready');
            console.log(`Room ${code} — all players ready, entering game`);
        }
    });

    // --- HOST: kick a player ---
    socket.on('kick-player', ({ targetUsername }) => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!room || room.host !== socket.data.username) return;

        const target = room.players.find(p => p.username === targetUsername);
        if (!target) return;

        room.players = room.players.filter(p => p.username !== targetUsername);
        if (room.readyPlayers) room.readyPlayers.delete(targetUsername);

        delete sessions[targetUsername];

        io.to(target.socketId).emit('kicked', { reason: 'The Host has removed you from the realm.' });
        io.to(code).emit('player-list-updated', safeRoomInfo(code));
    });

    // --- HOST: start the game ---
    socket.on('start-game', () => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!room || room.host !== socket.data.username) return;
        if (room.players.length < 1) return;

        room.started = true;
        room.readyPlayers = new Set();

        io.to(code).emit('game-started', safeRoomInfo(code));
        console.log(`Room ${code} game started`);
    });

    // --- HOST: broadcast map seed ---
    socket.on('map-seed', ({ seed }) => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!room || room.host !== socket.data.username) return;
        room.mapSeed = seed;
        socket.to(code).emit('map-seed', { seed });
        console.log(`Room ${code} map seed set: ${seed}`);
    });

    // --- Lobby chat ---
    socket.on('lobby-chat', ({ message }) => {
        const code = socket.data.roomCode;
        if (!code || !rooms[code]) return;
        const username = socket.data.username;
        const safe = String(message).slice(0, 200).replace(/</g, '&lt;');
        io.to(code).emit('lobby-chat', { username, message: safe, ts: Date.now() });
    });

    // --- In-game party chat ---
    socket.on('party-chat', ({ message }) => {
        const code = socket.data.roomCode;
        if (!code || !rooms[code]) return;
        const username = socket.data.username;
        const safe = String(message).slice(0, 200).replace(/</g, '&lt;');
        socket.to(code).emit('party-chat', { username, message: safe, ts: Date.now() });
    });

    // --- Combat: start (host only) ---
    socket.on('start-combat', async (payload = {}) => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!room) return socket.emit('combat-error', { error: 'Room not found.' });
        if (room.host !== socket.data.username) return socket.emit('combat-error', { error: 'Only host can start combat.' });
        if (!room.started) return socket.emit('combat-error', { error: 'Game has not started yet.' });
        if (room.combat && room.combat.active) return socket.emit('combat-error', { error: 'Combat already active.' });

        const requestedIds = Array.isArray(payload.enemyIds) ? payload.enemyIds : (payload.enemyId ? [payload.enemyId] : ['goblin_club']);
        const enemyTemplates = requestedIds.map(id => ENEMIES[id]).filter(Boolean);
        const finalEnemies = (enemyTemplates.length ? enemyTemplates : [ENEMIES.goblin_club]).slice(0, 6);

        try {
            const combatants = {};
            const turnEntries = [];

            // players in room (all room members, including offline? include but they will be skipped; require HP>0 to enter combat)
            for (const p of room.players) {
                const { stats } = await loadPlayerCombatStats(p.username);
                if ((Number(stats.hp) || 0) <= 0) {
                    return socket.emit('combat-error', { error: `Player ${p.username} has 0 HP and cannot enter combat.` });
                }
                const id = `p:${p.username}`;
                const dexMod = abilityMod(stats.dex);
                const strMod = abilityMod(stats.str);
                combatants[id] = {
                    id,
                    type: 'player',
                    name: p.username,
                    username: p.username,
                    socketId: p.socketId || null,
                    hp: Number(stats.hp),
                    maxHp: Number(stats.hpMax) || Math.max(1, (Number(stats.con)||10)*5),
                    ac: 10 + dexMod,
                    atkBonus: strMod + proficiencyForLevel(stats.level),
                    damage: '1d8+' + Math.max(0, strMod), // simple baseline; server computes
                    dexMod,
                    initiative: rollD20() + dexMod,
                    alive: true,
                    fled: false,
                };
                turnEntries.push(combatants[id]);
            }

            finalEnemies.forEach((tpl, idx) => {
                const id = `e:${tpl.id}:${idx + 1}`;
                combatants[id] = {
                    id,
                    type: 'enemy',
                    name: finalEnemies.length > 1 ? `${tpl.name} ${idx + 1}` : tpl.name,
                    image: tpl.image,
                    hp: tpl.maxHp,
                    maxHp: tpl.maxHp,
                    ac: tpl.ac,
                    atkBonus: tpl.atkBonus,
                    damage: tpl.damage,
                    dexMod: tpl.dexMod,
                    xpReward: tpl.xpReward,
                    goldReward: tpl.goldReward,
                    initiative: rollD20() + (Number(tpl.dexMod) || 0),
                    alive: true,
                    fled: false,
                };
                turnEntries.push(combatants[id]);
            });

            turnEntries.sort((a, b) => (b.initiative - a.initiative) || ((b.dexMod||0) - (a.dexMod||0)) || (Math.random() - 0.5));
            const turnOrder = turnEntries.map(c => c.id);
            const log = [{ type:'system', text:`Combat started! Enemies: ${finalEnemies.map(e=>e.name).join(', ')}.`, at:Date.now() }];
            turnOrder.forEach(id => { const c = combatants[id]; log.push({ type:'initiative', text:`${c.name} initiative: ${c.initiative}`, at:Date.now() }); });

            room.combat = { active: true, round: 1, turnIndex: 0, turnOrder, combatants, log, turnTimer: null };
            io.to(code).emit('combat-update', { combat: combatPublicState(room), event: 'combat-started' });
            scheduleTurn(code);
            console.log(`Room ${code} combat started by ${socket.data.username}`);
        } catch (err) {
            console.error('start-combat error', err);
            socket.emit('combat-error', { error: 'Failed to start combat.' });
        }
    });

    // --- Combat: action (player identified by socket) ---
    socket.on('combat-action', async (payload = {}) => {
        const code = socket.data.roomCode;
        const room = rooms[code];
        if (!code || !room) return socket.emit('combat-error', { error: 'Room not found.' });
        try {
            await handlePlayerCombatAction(code, socket, payload || {});
        } catch (err) {
            console.error('combat-action error', err);
            socket.emit('combat-error', { error: 'Failed to process combat action.' });
        }
    });

    // --- Intentional leave ---
    socket.on('leave-room', () => {
        const code = socket.data.roomCode;
        const username = socket.data.username;
        if (!code || !rooms[code]) return;

        const room = rooms[code];

        // ===== BUG FIX: if the game has already started, treat a voluntary
        // leave the same as a network disconnect — apply a 30-second grace
        // period so the player can navigate back to the lobby and rejoin.
        // Previously this handler always did a permanent removal, which
        // deleted the session and made it impossible to rejoin a started game.
        if (room.started) {
            const existing = room.players.find(p => p.username === username);
            // Only clear socketId if this leaving socket is still the current one.
            if (existing && existing.socketId === socket.id) {
                existing.socketId = null;
                syncCombatantSockets(room);
                io.to(code).emit('player-list-updated', safeRoomInfo(code));
                console.log(`${username} left started room ${code} - grace period started`);

                setTimeout(() => {
                    const r = rooms[code];
                    if (!r) return;
                    const p = r.players.find(p => p.username === username);
                    if (p && p.socketId === null) {
                        r.players = r.players.filter(p => p.username !== username);
                        if (r.readyPlayers) r.readyPlayers.delete(username);
                        delete sessions[username];
                        if (r.players.length === 0) {
                            delete rooms[code];
                            console.log(`Room ${code} deleted (empty after leave grace period)`);
                        } else {
                            io.to(code).emit('player-list-updated', safeRoomInfo(code));
                            console.log(`${username} permanently removed from room ${code} after leave grace period`);
                        }
                    }
                }, 30000);
            } else {
                console.log(`${username} leave-room ignored for stale socket in started room ${code} (socket ${socket.id}, current ${existing?.socketId || null})`);
            }

            socket.leave(code);
            socket.data.roomCode = null;
            return;
        }
        // ===== END BUG FIX =====

        room.players = room.players.filter(p => p.username !== username);
        if (room.readyPlayers) room.readyPlayers.delete(username);

        delete sessions[username];

        if (room.players.length === 0) {
            delete rooms[code];
            console.log(`Room ${code} deleted (empty)`);
        } else {
            if (room.host === username) {
                room.host = room.players[0].username;
                io.to(code).emit('host-changed', { newHost: room.host });
            }
            io.to(code).emit('player-list-updated', safeRoomInfo(code));
        }

        socket.leave(code);
        socket.data.roomCode = null;
        console.log(`${username} intentionally left room ${code}`);
    });

    // --- Disconnect ---
    socket.on('disconnect', () => {
        const code = socket.data.roomCode;
        const username = socket.data.username;

        if (socket.data.pendingCode && !code) {
            const pendingRoom = rooms[socket.data.pendingCode];
            if (pendingRoom && pendingRoom.pendingRequests[username]) {
                delete pendingRoom.pendingRequests[username];
                console.log(`${username} disconnected while pending in room ${socket.data.pendingCode}`);
            }
            return;
        }

        if (!code || !rooms[code]) return;

        const room = rooms[code];

        if (room.started) {
            const existing = room.players.find(p => p.username === username);
            // Mark as offline only if THIS socket is still the active one.
            // Prevents an old page/socket from nulling a newer rejoined socket.
            if (existing && existing.socketId === socket.id) {
                existing.socketId = null;
                syncCombatantSockets(room);

                // Emit update so clients see the player as offline
                io.to(code).emit('player-list-updated', safeRoomInfo(code));

                setTimeout(() => {
                    const r = rooms[code];
                    if (!r) return;
                    const p = r.players.find(p => p.username === username);
                    if (p && p.socketId === null) {
                        r.players = r.players.filter(p => p.username !== username);
                        if (r.readyPlayers) r.readyPlayers.delete(username);
                        delete sessions[username];
                        if (r.players.length === 0) {
                            delete rooms[code];
                            console.log(`Room ${code} deleted (empty after grace period)`);
                        } else {
                            io.to(code).emit('player-list-updated', safeRoomInfo(code));
                            console.log(`${username} permanently removed from room ${code} after grace period`);
                        }
                    }
                }, 30000);

                console.log(`${username} disconnected from started room ${code} - grace period started`);
            } else {
                // Stale socket (old page after rejoin/navigation): do not touch room state.
                console.log(`${username} stale disconnect ignored in started room ${code} (socket ${socket.id}, current ${existing?.socketId || null})`);
            }
            return;
        }

        room.players = room.players.filter(p => p.socketId !== socket.id);
        if (room.readyPlayers) room.readyPlayers.delete(username);

        if (room.players.length === 0) {
            delete rooms[code];
            console.log(`Room ${code} deleted (empty)`);
        } else if (room.host === username) {
            room.host = room.players[0].username;
            io.to(code).emit('host-changed', { newHost: room.host });
            io.to(code).emit('player-list-updated', safeRoomInfo(code));
        } else {
            io.to(code).emit('player-list-updated', safeRoomInfo(code));
        }
        console.log(`${username} disconnected from room ${code}`);
    });
});

const path = require('path');

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

httpServer.listen(PORT, () => {
    console.log(`⚔  D&D Server running at http://localhost:${PORT}`);
});