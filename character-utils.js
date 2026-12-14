// ============================================================
//  character-utils.js  —  shared across character.html,
//  dashboard.html, and game.html
//  Include with: <script src="character-utils.js"></script>
// ============================================================

// ── Hair-color name normaliser (handles legacy hex saves) ────
const CHAR_UTILS_HEX_TO_NAME = {
  '#000000': 'black', '#1a1a1a': 'black',
  '#8b4513': 'brown',
  '#daa520': 'blonde',
  '#ff0000': 'red',   '#cc2200': 'red',
  '#ffffff': 'white', '#f0ece4': 'white',
  '#0000ff': 'blue',  '#1155cc': 'blue',
  '#008000': 'green', '#2e7d32': 'green',
  '#ff69b4': 'pink',  '#e91e8c': 'pink',
};

function charUtilsNormaliseColor(color) {
  if (!color) return 'black';
  if (color.startsWith('#')) {
    return CHAR_UTILS_HEX_TO_NAME[color.toLowerCase()] || 'black';
  }
  return color;
}

// ── Resolve all sprite paths for a character object ──────────
//
//  Returns:
//    { body, race, hair, outfit }
//  where race and hair may be null (bald / generic race).
//
function getCharacterSpritePaths(char) {
  const sex   = char.sex   || 'male';
  const race  = char.race  || 'human';
  const outfit = char.outfit || 'rogue';
  const hairStyle = char.hairStyle || 'short';
  const hairColor = charUtilsNormaliseColor(char.hairColor);

  const RACE_SPRITES = {
    elf:        'sprites/race/elf.png',
    dwarf:      'sprites/race/dwarf.png',
    tiefling:   'sprites/race/tiefling.png',
    dragonborn: 'sprites/race/dragonborn.png',
    'half-orc': 'sprites/race/half-orc.png',
  };

  const OUTFIT_FILES = {
    rogue:       'sprites/outfit/rogue.png',
    casual:      'sprites/outfit/casual.png',
    leather:     'sprites/outfit/leather.png',
    plate:       'sprites/outfit/plate.png',
    'mage-robes':'sprites/outfit/mage_robes.png',
  };

  return {
    body:   `sprites/body/${sex}.png`,
    race:   RACE_SPRITES[race] || null,
    hair:   hairStyle === 'bald'
              ? null
              : `sprites/hair/${hairStyle}/${hairStyle}_${hairColor}.png`,
    outfit: OUTFIT_FILES[outfit] || `sprites/outfit/${outfit}.png`,
  };
}

// ── Hair-position offsets (two size sets for the two sprite scales) ─
//
//  scale='large'  → character.html preview  (body 280 px tall)
//  scale='small'  → dashboard.html sidebar  (body 210 px tall)
//
const CHAR_UTILS_HAIR_OFFSETS = {
  large: {
    male: {
      short:    { height: '80px',  marginLeft: '-6px', bottom: '240px' },
      mohawk:   { height: '80px', marginLeft: '-3px', bottom: '230px' },
      braided:  { height: '80px',  marginLeft: '0px',  bottom: '225px' },
      ponytail: { height: '100px', marginLeft: '3px',  bottom: '210px' },
      long:     { height: '150px', marginLeft: '-2px',  bottom: '185px' },
    },
    female: {
      short:    { height: '75px',  marginLeft: '-2px', bottom: '240px' },
      mohawk:   { height: '70px', marginLeft: '-3px', bottom: '238px' },
      braided:  { height: '70px',  marginLeft: '2px',  bottom: '230px' },
      ponytail: { height: '100px', marginLeft: '7px',  bottom: '210px' },
      long:     { height: '130px', marginLeft: '0px',  bottom: '197px' },
    },
  },
  small: {
    male: {
      short:    { height: '60px', marginLeft: '-4px', bottom: '175px' },
      mohawk:   { height: '60px', marginLeft: '-2px',  bottom: '170px' },
      braided:  { height: '60px', marginLeft: '0px',  bottom: '162px' },
      ponytail: { height: '70px', marginLeft: '1px',  bottom: '158px' },
      long:     { height: '110px', marginLeft: '-2px', bottom: '135px' },
    },
    female: {
      short:    { height: '55px', marginLeft: '-2px', bottom: '175px' },
      mohawk:   { height: '55px', marginLeft: '-2px',  bottom: '172px' },
      braided:  { height: '55px', marginLeft: '2px',  bottom: '165px' },
      ponytail: { height: '70px', marginLeft: '5px',  bottom: '158px' },
      long:     { height: '90px', marginLeft: '0px', bottom: '148px' },
    },
  },
};

const CHAR_UTILS_HAIR_FALLBACK = {
  large: { height: '110px', marginLeft: '0px', bottom: '210px' },
  small: { height: '42px',  marginLeft: '8px', bottom: '120px' },
};

// ── Load a character from localStorage (fast, synchronous cache) ─
const CHAR_UTILS_KEYS = {
  character: (u) => 'dnd_character_' + u,
  stats:     (u) => 'dnd_stats_' + u,
  inventory: (u) => 'dnd_inventory_' + u,
  equipped:  (u) => 'dnd_equipped_' + u,
  legacyChar:(u) => 'dnd_char_' + u,
};

function charUtilsReadCache(key) {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function charUtilsWriteCache(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}
function charUtilsMigrateLegacyCharacter(username) {
  const canonicalKey = CHAR_UTILS_KEYS.character(username);
  const legacyKey = CHAR_UTILS_KEYS.legacyChar(username);
  if (localStorage.getItem(canonicalKey)) return;
  const legacyRaw = localStorage.getItem(legacyKey);
  if (!legacyRaw) return;
  try {
    const legacy = JSON.parse(legacyRaw);
    if (legacy && typeof legacy === 'object') charUtilsWriteCache(canonicalKey, legacy);
  } catch { /* ignore bad legacy data */ }
}

// Load a character from localStorage cache (sync). Migrates old dnd_char_ key.
function loadCharacter(username) {
  charUtilsMigrateLegacyCharacter(username);
  const c = charUtilsReadCache(CHAR_UTILS_KEYS.character(username));
  if (!c) return null;
  c.hairColor = charUtilsNormaliseColor(c.hairColor);
  return c;
}

function loadStats(username) {
  return charUtilsReadCache(CHAR_UTILS_KEYS.stats(username));
}
function loadInventoryData(username) {
  return charUtilsReadCache(CHAR_UTILS_KEYS.inventory(username));
}
function loadEquippedData(username) {
  return charUtilsReadCache(CHAR_UTILS_KEYS.equipped(username));
}

// Save to localStorage cache AND push to server (server is source of truth).
function saveCharacter(username, charObj) {
  charUtilsWriteCache(CHAR_UTILS_KEYS.character(username), charObj);
  charUtilsSyncToServer(username, { character: charObj });
}
function saveStats(username, statsObj) {
  charUtilsWriteCache(CHAR_UTILS_KEYS.stats(username), statsObj);
  charUtilsSyncToServer(username, { stats: statsObj });
}
function saveInventoryData(username, inventoryObj) {
  charUtilsWriteCache(CHAR_UTILS_KEYS.inventory(username), inventoryObj);
  charUtilsSyncToServer(username, { inventory: inventoryObj });
}
function saveEquippedData(username, equippedObj) {
  charUtilsWriteCache(CHAR_UTILS_KEYS.equipped(username), equippedObj);
  charUtilsSyncToServer(username, { equipped: equippedObj });
}

// Push any combination of character/stats/inventory/equipped to server.
function charUtilsSyncToServer(username, payload) {
  return fetch('/api/playerdata/' + encodeURIComponent(username), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).then(() => true).catch(() => false);
}

// Pull server data into cache; if server missing a field but local cache has it, upload it.
// Server wins when it has data. Local cache is fallback when offline.
async function charUtilsSyncFromServer(username) {
  charUtilsMigrateLegacyCharacter(username);
  const local = {
    character: charUtilsReadCache(CHAR_UTILS_KEYS.character(username)),
    stats:     charUtilsReadCache(CHAR_UTILS_KEYS.stats(username)),
    inventory: charUtilsReadCache(CHAR_UTILS_KEYS.inventory(username)),
    equipped:  charUtilsReadCache(CHAR_UTILS_KEYS.equipped(username)),
  };
  try {
    const res = await fetch('/api/playerdata/' + encodeURIComponent(username));
    if (!res.ok) return local;
    const data = await res.json();
    const upload = {};

    if (data.character) charUtilsWriteCache(CHAR_UTILS_KEYS.character(username), data.character);
    else if (local.character) upload.character = local.character;

    if (data.stats) charUtilsWriteCache(CHAR_UTILS_KEYS.stats(username), data.stats);
    else if (local.stats) upload.stats = local.stats;

    if (data.inventory) charUtilsWriteCache(CHAR_UTILS_KEYS.inventory(username), data.inventory);
    else if (local.inventory) upload.inventory = local.inventory;

    if (data.equipped) charUtilsWriteCache(CHAR_UTILS_KEYS.equipped(username), data.equipped);
    else if (local.equipped) upload.equipped = local.equipped;

    if (Object.keys(upload).length) await charUtilsSyncToServer(username, upload);

    return {
      character: data.character || local.character || null,
      stats:     data.stats     || local.stats     || null,
      inventory: data.inventory || local.inventory || null,
      equipped:  data.equipped  || local.equipped  || null,
    };
  } catch {
    return local;
  }
}

function applyCharacterSprites(char, ids, scale) {
  scale = scale || 'small';
  const paths = getCharacterSpritePaths(char);

  // Body
  const bodyEl = document.getElementById(ids.body);
  if (bodyEl) {
    bodyEl.removeAttribute('data-broken');
    bodyEl.src = paths.body;
  }

  // Race overlay
  const raceEl = document.getElementById(ids.race);
  if (raceEl) {
    if (paths.race) {
      raceEl.removeAttribute('data-broken');
      raceEl.src = paths.race;
      raceEl.style.display = 'block';
    } else {
      raceEl.style.display = 'none';
    }
  }

  // Outfit
  const outfitEl = document.getElementById(ids.outfit);
  if (outfitEl) {
    outfitEl.removeAttribute('data-broken');
    outfitEl.src = paths.outfit;
  }

  // Hair
  const hairEl = document.getElementById(ids.hair);
  if (hairEl) {
    if (!paths.hair) {
      hairEl.style.display = 'none';
    } else {
      hairEl.removeAttribute('data-broken');
      hairEl.src = paths.hair;
      hairEl.style.display = 'block';

      const sex       = char.sex       || 'male';
      const hairStyle = char.hairStyle || 'short';
      const scaleSet  = CHAR_UTILS_HAIR_OFFSETS[scale] || CHAR_UTILS_HAIR_OFFSETS.small;
      const sexSet    = scaleSet[sex] || scaleSet.male;
      const o         = sexSet[hairStyle] || CHAR_UTILS_HAIR_FALLBACK[scale];

      hairEl.style.height     = o.height;
      hairEl.style.left       = '50%';
      hairEl.style.marginLeft = o.marginLeft;
      hairEl.style.bottom     = o.bottom;
    }
  }
}

// ── Capitalise first letter ───────────────────────────────────
function charUtilsCap(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : '';
}